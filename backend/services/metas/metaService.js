// metaService.js — Avance de metas y bonos ganados.
//
// Lecturas (para no gastar de más):
//   - Profesional: solo sus citas del periodo (professionalId + date, el mismo
//     índice que ya usa su agenda). Si falta el índice, cae a status + date.
//   - Admin (todo el equipo): UNA consulta de citas finalizadas del periodo
//     (status + date, índice que ya usa Finanzas) para todos los profesionales.
//   - Las respuestas se guardan 2 min en memoria. La app solo pregunta al abrir
//     la pestaña Comisiones.
//
// Bono: cuando el avance llega a la meta se crea bonosMeta/{proId}__{periodKey}
// con el monto del bono de ese momento y se avisa por push. Si después se
// anula una cita y el avance baja, el bono no pagado se borra. Uno pagado queda.

import { db } from '../../config/firebase.js';
import { logger } from '../../utils/logger.js';
import { sendNotification } from '../notificationService.js';
import { leerCache, guardarCache, olvidarMetas } from './metaCache.js';
import { normalizeMeta, periodFor, computeProgress, todayIn, formatMetaValue, describeMeta, metaVigente } from './metaModel.js';

const TZ = process.env.APP_TIMEZONE || 'America/La_Paz';

const negRef = (id) => db.collection('negocios').doc(id);
const bonosCol = (id) => negRef(id).collection('bonosMeta');
export const bonoDocId = (proId, periodKey) => `${proId}__${periodKey}`;

export { olvidarMetas };

export class MetaError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

// ───────────── Citas ─────────────
const docs = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

async function citasDelProfesional(negocioId, proId, start, end) {
  const col = negRef(negocioId).collection('citas');
  try {
    return docs(await col.where('professionalId', '==', proId).where('date', '>=', start).where('date', '<=', end).get());
  } catch (err) {
    logger.warn(`[metas] Sin índice citas(professionalId, date) en ${negocioId}; se usa status + date.`, err.message);
    return citasFinalizadas(negocioId, start, end);
  }
}

async function citasFinalizadas(negocioId, start, end) {
  return docs(await negRef(negocioId).collection('citas')
    .where('status', '==', 'completed').where('date', '>=', start).where('date', '<=', end).get());
}

// ───────────── Bono ─────────────
const bonoView = (id, b) => ({
  id,
  professionalId: b.professionalId,
  professionalName: b.professionalName || '',
  periodKey: b.periodKey,
  periodLabel: b.periodLabel || '',
  periodStart: b.periodStart,
  periodEnd: b.periodEnd,
  reachedDate: b.reachedDate,
  amount: Number(b.amount) || 0,
  paid: b.paid === true,
  paidAt: b.paidAt || null,
});

/**
 * Crea o quita el bono del periodo según el avance.
 * `existente`: el doc ya leído (undefined = leerlo aquí).
 */
async function sincronizarBono(negocioId, pro, meta, period, progress, existente) {
  const ref = bonosCol(negocioId).doc(bonoDocId(pro.id, period.key));
  const snap = existente === undefined ? await ref.get() : existente;
  const actual = snap?.exists ? snap.data() : null;

  if (progress.met && meta.bonus > 0) {
    if (actual) return bonoView(ref.id, actual);
    const hoy = todayIn(TZ);
    const nuevo = {
      professionalId: pro.id,
      professionalName: pro.name || '',
      periodKey: period.key,
      periodLabel: period.label,
      periodStart: period.start,
      periodEnd: period.end,
      type: meta.type,
      target: meta.target,
      valueAtReach: progress.value,
      amount: meta.bonus,
      // Fecha en que se ganó (dentro del periodo): con ella entra en el cobro.
      reachedDate: hoy < period.end ? (hoy > period.start ? hoy : period.start) : period.end,
      reachedAt: new Date().toISOString(),
      paid: false,
    };
    try {
      await ref.create(nuevo);
    } catch (err) {
      // Otra pantalla lo creó al mismo tiempo: se usa ese.
      const otro = await ref.get();
      if (otro.exists) return bonoView(ref.id, otro.data());
      throw err;
    }
    const datos = { professionalName: pro.name || '', periodLabel: period.label, amount: meta.bonus };
    // Al profesional, su texto; a los admins, el de siempre.
    sendNotification({ tipo: 'META_CUMPLIDA_PRO', negocioId, data: datos, targetProfessionalId: pro.id, onlyTargetProfessional: true, openTab: 'comisiones' })
      .catch((err) => logger.warn('[metas] aviso de meta cumplida (profesional) falló:', err.message));
    sendNotification({ tipo: 'META_CUMPLIDA', negocioId, data: datos, targetProfessionalIds: [] })
      .catch((err) => logger.warn('[metas] aviso de meta cumplida (admin) falló:', err.message));
    return bonoView(ref.id, nuevo);
  }

  // Ya no llega a la meta (se anuló una cita) o el bono es 0: se quita si no se pagó.
  if (actual && actual.paid !== true) {
    await ref.delete().catch(() => {});
    return null;
  }
  return actual ? bonoView(ref.id, actual) : null;
}

const pendientes = (bonos) => bonos.filter((b) => !b.paid).sort((a, b) => String(a.reachedDate).localeCompare(String(b.reachedDate)));
const totalDe = (bonos) => Math.round(bonos.reduce((t, b) => t + b.amount, 0) * 100) / 100;

// ───────────── Profesional ─────────────

/**
 * Lo que ve el profesional en Comisiones.
 * -> { meta, period, progress, bonus, pendingBonuses, pendingBonusesTotal }
 *    meta null = sin meta activa (igual puede tener bonos sin cobrar).
 */
export async function getStaffMeta(negocioId, pro, { now = new Date() } = {}) {
  const hoy = todayIn(TZ, now);
  // Una meta con duración que ya terminó no cuenta (los bonos sin cobrar sí).
  const guardada = normalizeMeta(pro?.meta);
  const meta = metaVigente(guardada, hoy) ? guardada : null;
  const period = meta ? periodFor(meta.period, hoy) : null;
  const cacheKey = `${negocioId}|pro|${pro.id}|${period?.key || '-'}|${JSON.stringify(meta)}`;
  const enCache = leerCache(cacheKey);
  if (enCache) return enCache;

  const [bonosSnap, citas] = await Promise.all([
    bonosCol(negocioId).where('professionalId', '==', pro.id).get(),
    meta ? citasDelProfesional(negocioId, pro.id, period.start, period.end) : Promise.resolve([]),
  ]);
  const bonos = bonosSnap.docs.map((d) => bonoView(d.id, d.data()));

  let progress = null;
  let bonus = null;
  if (meta) {
    progress = computeProgress(citas, meta, pro.id, period);
    const existente = bonosSnap.docs.find((d) => d.id === bonoDocId(pro.id, period.key));
    bonus = await sincronizarBono(negocioId, pro, meta, period, progress, existente || { exists: false });
    const sinEste = bonos.filter((b) => b.id !== bonoDocId(pro.id, period.key));
    bonos.length = 0;
    bonos.push(...sinEste, ...(bonus ? [bonus] : []));
  }
  const porCobrar = pendientes(bonos);
  const data = { meta, period, progress, bonus, pendingBonuses: porCobrar, pendingBonusesTotal: totalDe(porCobrar) };
  guardarCache(cacheKey, data);
  return data;
}

// ───────────── Admin ─────────────

/**
 * Avance de todo el equipo + bonos por pagar.
 * -> { items: [{ professionalId, name, branch, meta, period, progress, bonus }], pendingBonuses, pendingBonusesTotal }
 */
export async function getTeamMetas(negocioId, { fresh = false, now = new Date() } = {}) {
  const cacheKey = `${negocioId}|equipo`;
  if (!fresh) {
    const enCache = leerCache(cacheKey);
    if (enCache) return enCache;
  }
  const hoy = todayIn(TZ, now);
  const [prosSnap, pendSnap] = await Promise.all([
    negRef(negocioId).collection('profesionales').get(),
    bonosCol(negocioId).where('paid', '==', false).get(),
  ]);
  const conMeta = prosSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((p) => p.active !== false)
    .map((p) => ({ pro: p, meta: normalizeMeta(p.meta) }))
    .filter((x) => x.meta)
    .filter((x) => metaVigente(x.meta, hoy))
    .map((x) => ({ ...x, period: periodFor(x.meta.period, hoy) }));

  let citas = [];
  if (conMeta.length) {
    const desde = conMeta.reduce((m, x) => (x.period.start < m ? x.period.start : m), conMeta[0].period.start);
    const hasta = conMeta.reduce((m, x) => (x.period.end > m ? x.period.end : m), conMeta[0].period.end);
    citas = await citasFinalizadas(negocioId, desde, hasta);
  }

  const pendientesPorId = new Map(pendSnap.docs.map((d) => [d.id, d]));
  const items = [];
  for (const { pro, meta, period } of conMeta) {
    const progress = computeProgress(citas, meta, pro.id, period);
    const id = bonoDocId(pro.id, period.key);
    // Solo se leyeron los no pagados: si no está, puede no existir o estar pagado.
    const existente = pendientesPorId.get(id);
    const bonus = existente
      ? await sincronizarBono(negocioId, pro, meta, period, progress, existente)
      : progress.met && meta.bonus > 0 ? await sincronizarBono(negocioId, pro, meta, period, progress) : null;
    if (bonus && !bonus.paid) pendientesPorId.set(id, { id, exists: true, data: () => ({ ...bonus }) });
    else pendientesPorId.delete(id);
    items.push({
      professionalId: pro.id,
      name: pro.name || '',
      branch: pro.branch || '',
      meta,
      period,
      progress,
      progressText: `${formatMetaValue(meta, progress.value)} de ${formatMetaValue(meta, meta.target)}`,
      bonus,
    });
  }
  items.sort((a, b) => b.progress.pct - a.progress.pct || a.name.localeCompare(b.name));
  const porPagar = pendientes([...pendientesPorId.values()].map((d) => bonoView(d.id, d.data())));
  const data = { items, pendingBonuses: porPagar, pendingBonusesTotal: totalDe(porPagar) };
  guardarCache(cacheKey, data);
  return data;
}

// ───────────── Avisos al poner o cambiar una meta ─────────────

/**
 * El Admin guardó metas: avisa a cada profesional (solo a él).
 * changes: [{ professionalId, kind: 'nueva' | 'cambio' }]
 * Lee la meta guardada (no la que manda el navegador) para armar el texto.
 */
export async function avisarMetas(negocioId, changes = []) {
  const lista = (Array.isArray(changes) ? changes : [])
    .filter((c) => c && typeof c.professionalId === 'string' && c.professionalId && ['nueva', 'cambio'].includes(c.kind))
    .slice(0, 100);
  if (!lista.length) return { sent: 0 };
  const hoy = todayIn(TZ);
  const nombres = new Map();
  async function nombreServicio(id) {
    if (!nombres.has(id)) {
      const s = await negRef(negocioId).collection('servicios').doc(id).get().catch(() => null);
      nombres.set(id, s?.exists ? s.data().name || '' : '');
    }
    return nombres.get(id);
  }
  let sent = 0;
  for (const { professionalId, kind } of lista) {
    const snap = await negRef(negocioId).collection('profesionales').doc(professionalId).get();
    const meta = snap.exists ? normalizeMeta(snap.data().meta) : null;
    if (!meta || !metaVigente(meta, hoy) || snap.data().active === false) continue;
    const period = periodFor(meta.period, hoy);
    const servicios = (await Promise.all(meta.serviceIds.slice(0, 5).map(nombreServicio))).filter(Boolean);
    const texto = describeMeta(meta, period, servicios)[kind];
    await sendNotification({
      tipo: kind === 'nueva' ? 'META_NUEVA' : 'META_CAMBIO',
      negocioId,
      data: texto,
      targetProfessionalId: professionalId,
      onlyTargetProfessional: true,
      openTab: 'comisiones',
    }).then(() => { sent += 1; }).catch((err) => logger.warn('[metas] aviso de meta falló:', err.message));
  }
  return { sent };
}
