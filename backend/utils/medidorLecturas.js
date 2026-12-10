// medidorLecturas.js — Cuenta las lecturas de Firestore que hace ESTE backend
// (por colección y negocio) y cada 5 min escribe el top en los logs:
//   [lecturas] 5 min: 1234 | citas@negocioX 800, cajaMovimientos@negocioY 300, ...
// Sirve para saber si el consumo viene del servidor o de las apps (estas
// leen directo de Firestore y no pasan por aquí). No lee nada extra.
// Se apaga con MEDIDOR_LECTURAS=false.

// Import de espacio de nombres: si alguna clase no existiera, no rompe la carga del módulo.
import * as fsAdmin from 'firebase-admin/firestore';
const { Query, DocumentReference, Transaction } = fsAdmin;
import { logger } from './logger.js';

const EVERY_MS = 5 * 60 * 1000;
let counts = new Map();
let total = 0;

function add(label, n) {
  if (!n) return;
  total += n;
  counts.set(label, (counts.get(label) || 0) + n);
}

function labelOfQuery(q) {
  const o = q?._queryOptions || {};
  const col = o.collectionId || '?';
  const seg = o.parentPath?.segments || [];
  const neg = seg[0] === 'negocios' ? seg[1] : (seg.length ? seg.join('/') : '');
  return `${o.allDescendants ? 'grupo:' : ''}${col}${neg ? `@${neg}` : ''}`;
}

function labelOfDoc(ref) {
  const seg = String(ref?.path || '').split('/');
  if (seg[0] === 'negocios' && seg.length >= 4) return `${seg[2]}(doc)@${seg[1]}`;
  if (seg[0] === 'negocios') return `negocio(doc)@${seg[1]}`;
  return `${seg[0] || '?'}(doc)`;
}

function sizeOf(snap) {
  if (!snap) return 0;
  if (typeof snap.size === 'number') return Math.max(1, snap.size); // consulta vacía: 1 lectura
  return 1;
}

export function startMedidorLecturas() {
  if (String(process.env.MEDIDOR_LECTURAS || '').toLowerCase() === 'false') return;
  // Nunca debe tumbar el servidor: si algo de esto falla, se sigue sin medir.
  try {
    instalar();
  } catch (err) {
    logger.warn('[lecturas] No se pudo activar el medidor:', err.message);
  }
}

function instalar() {
  if (!Query?.prototype?.get || !DocumentReference?.prototype?.get) throw new Error('firebase-admin sin Query/DocumentReference');

  const qGet = Query.prototype.get;
  Query.prototype.get = async function medido(...args) {
    const snap = await qGet.apply(this, args);
    add(labelOfQuery(this), sizeOf(snap));
    return snap;
  };

  const dGet = DocumentReference.prototype.get;
  DocumentReference.prototype.get = async function medido(...args) {
    const snap = await dGet.apply(this, args);
    add(labelOfDoc(this), 1);
    return snap;
  };

  const tGet = Transaction?.prototype?.get;
  if (tGet) Transaction.prototype.get = async function medido(refOrQuery, ...rest) {
    const snap = await tGet.call(this, refOrQuery, ...rest);
    if (refOrQuery instanceof DocumentReference) add(`tx:${labelOfDoc(refOrQuery)}`, 1);
    else if (refOrQuery instanceof Query) add(`tx:${labelOfQuery(refOrQuery)}`, sizeOf(snap));
    return snap;
  };

  const qSnap = Query.prototype.onSnapshot;
  Query.prototype.onSnapshot = function medido(onNext, ...rest) {
    const label = `escucha:${labelOfQuery(this)}`;
    return qSnap.call(this, (snap) => {
      try { add(label, snap.docChanges().length); } catch { /* nada */ }
      onNext(snap);
    }, ...rest);
  };

  setInterval(() => {
    if (!total) { logger.info('[lecturas] 5 min: 0'); return; }
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => `${k} ${v}`).join(', ');
    logger.info(`[lecturas] 5 min: ${total} | ${top}`);
    counts = new Map();
    total = 0;
  }, EVERY_MS).unref?.();
  logger.info('[lecturas] Medidor de lecturas del backend activo (top cada 5 min).');
}
