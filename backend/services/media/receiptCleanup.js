// receiptCleanup.js — Borra de Cloudinary los comprobantes de anticipo 30 días
// después de la fecha de la cita (se conservan ese tiempo por si hay un
// reclamo o una devolución).
//
//   receiptCleanup/{id} = { negocioId, citaId, url, publicId, resourceType, deleteAfter }
//     Lo crea reportPaid() al guardar cada comprobante (solo backend).
//   Un barrido cada 6 h borra los vencidos, quita deposit.receiptUrl de la
//   cita y deja deposit.receiptDeletedAt.
//
// Borrar en Cloudinary necesita CLOUDINARY_API_KEY y CLOUDINARY_API_SECRET
// (la subida usa un preset sin firma, que no permite borrar). Sin ellas el
// barrido no hace nada y los comprobantes siguen ahí.

import crypto from 'crypto';
import { db } from '../../config/firebase.js';
import { logger } from '../../utils/logger.js';

export const RETENTION_DAYS = 30;
const SWEEP_MS = 6 * 60 * 60 * 1000;
const POR_PASADA = 100;
const CLOUD_NAME = () => process.env.CLOUDINARY_CLOUD_NAME || 'yr91yhlf';

const colRef = () => db.collection('receiptCleanup');
const metaRef = () => db.collection('_meta').doc('receiptCleanup');

/** Fecha de borrado: 30 días después de la cita (o de hoy, si la cita ya pasó o no tiene fecha). */
export function deleteAfterFor(citaDate, nowMs = Date.now()) {
  const dia = /^\d{4}-\d{2}-\d{2}$/.test(citaDate || '') ? Date.parse(`${citaDate}T23:59:59Z`) : NaN;
  const base = Number.isFinite(dia) ? Math.max(dia, nowMs) : nowMs;
  return new Date(base + RETENTION_DAYS * 24 * 3600 * 1000).toISOString();
}

/**
 * public_id y tipo a partir del enlace de Cloudinary (comprobantes subidos
 * antes de guardar el public_id):
 *   https://res.cloudinary.com/<cloud>/image/upload/v123/abc.jpg -> { publicId: 'abc', resourceType: 'image' }
 * En 'raw' la extensión es parte del public_id.
 */
export function publicIdFromUrl(url) {
  const m = String(url || '').match(/^https:\/\/res\.cloudinary\.com\/[^/]+\/(image|video|raw)\/upload\/(?:v\d+\/)?(.+)$/);
  if (!m) return null;
  const [, resourceType, resto] = m;
  const publicId = resourceType === 'raw' ? resto : resto.replace(/\.[a-z0-9]+$/i, '');
  return publicId ? { publicId, resourceType } : null;
}

const idDoc = (negocioId, citaId, url) =>
  `${negocioId}_${citaId}_${crypto.createHash('sha1').update(String(url)).digest('hex').slice(0, 12)}`;

/** Datos del registro de limpieza (para escribirlo dentro de una transacción). */
export function cleanupEntry({ negocioId, citaId, citaDate, receipt, nowMs = Date.now() }) {
  if (!receipt?.url) return null;
  const desdeUrl = publicIdFromUrl(receipt.url);
  return {
    ref: colRef().doc(idDoc(negocioId, citaId, receipt.url)),
    data: {
      negocioId,
      citaId,
      url: receipt.url,
      publicId: receipt.publicId || desdeUrl?.publicId || null,
      resourceType: receipt.resourceType || desdeUrl?.resourceType || 'image',
      deleteAfter: deleteAfterFor(citaDate, nowMs),
    },
  };
}

function credenciales() {
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  return apiKey && apiSecret ? { apiKey, apiSecret } : null;
}

/** Borra un archivo en Cloudinary. true si quedó borrado (o ya no existía). */
export async function destroyInCloudinary({ publicId, resourceType = 'image' }, { fetchImpl = fetch, cred = credenciales() } = {}) {
  if (!publicId || !cred) return false;
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto.createHash('sha1').update(`public_id=${publicId}&timestamp=${timestamp}${cred.apiSecret}`).digest('hex');
  const form = new URLSearchParams({ public_id: publicId, timestamp: String(timestamp), api_key: cred.apiKey, signature });
  const res = await fetchImpl(`https://api.cloudinary.com/v1_1/${CLOUD_NAME()}/${resourceType}/destroy`, { method: 'POST', body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`cloudinary ${res.status} ${data?.error?.message || ''}`.trim());
  return data.result === 'ok' || data.result === 'not found';
}

/**
 * Una vez: registra los comprobantes que ya estaban subidos antes de este
 * cambio (citas con deposit.receiptUrl de cada negocio).
 */
export async function backfillOnce(nowMs = Date.now()) {
  const meta = await metaRef().get();
  if (meta.exists && meta.data()?.backfillDone) return 0;
  const negocios = await db.collection('negocios').get();
  let n = 0;
  for (const neg of negocios.docs) {
    const citas = await neg.ref.collection('citas').where('deposit.receiptAt', '>', '').get();
    for (const c of citas.docs) {
      const cita = c.data();
      const url = cita.deposit?.receiptUrl;
      if (!url) continue;
      const entrada = cleanupEntry({ negocioId: neg.id, citaId: c.id, citaDate: cita.date, receipt: { url }, nowMs });
      if (!entrada) continue;
      await entrada.ref.set(entrada.data, { merge: true });
      n += 1;
    }
  }
  await metaRef().set({ backfillDone: true, backfillAt: new Date(nowMs).toISOString(), backfillCount: n }, { merge: true });
  if (n) logger.info(`[receiptCleanup] ${n} comprobante(s) anteriores programados para borrarse.`);
  return n;
}

let avisoSinCredenciales = false;

/** Una pasada: borra los comprobantes vencidos. Devuelve cuántos borró. */
export async function sweepReceipts({ nowMs = Date.now(), fetchImpl = fetch } = {}) {
  const cred = credenciales();
  if (!cred) {
    if (!avisoSinCredenciales) {
      logger.warn('[receiptCleanup] Faltan CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET: los comprobantes no se borran.');
      avisoSinCredenciales = true;
    }
    return 0;
  }
  await backfillOnce(nowMs).catch((err) => logger.warn('[receiptCleanup] backfill:', err.message));
  const snap = await colRef().where('deleteAfter', '<=', new Date(nowMs).toISOString()).limit(POR_PASADA).get();
  let borrados = 0;
  for (const doc of snap.docs) {
    const e = doc.data();
    try {
      const ok = e.publicId ? await destroyInCloudinary(e, { fetchImpl, cred }) : true; // sin public_id no hay nada que borrar
      if (!ok) continue;
      await marcarEnCita(e, nowMs);
      await doc.ref.delete();
      borrados += 1;
    } catch (err) {
      logger.warn(`[receiptCleanup] No se pudo borrar ${e.publicId || e.url}:`, err.message);
    }
  }
  if (borrados) logger.info(`[receiptCleanup] ${borrados} comprobante(s) borrados de Cloudinary.`);
  return borrados;
}

// Quita el enlace de la cita (solo si sigue siendo ese comprobante).
async function marcarEnCita({ negocioId, citaId, url }, nowMs) {
  const ref = db.collection('negocios').doc(negocioId).collection('citas').doc(citaId);
  const snap = await ref.get();
  if (!snap.exists) return;
  const d = snap.data().deposit;
  if (!d || d.receiptUrl !== url) return;
  const { receiptUrl, ...resto } = d;
  await ref.update({ deposit: { ...resto, receiptDeletedAt: new Date(nowMs).toISOString() } });
}

let timer = null;
export function startReceiptCleanup(everyMs = SWEEP_MS) {
  if (timer) return;
  const correr = () => sweepReceipts().catch((err) => logger.error('[receiptCleanup] Barrido falló:', err.message));
  setTimeout(correr, 60 * 1000).unref?.();
  timer = setInterval(correr, everyMs);
  timer.unref?.();
}
