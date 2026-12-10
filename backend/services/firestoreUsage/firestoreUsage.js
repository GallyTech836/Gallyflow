// firestoreUsage.js — Lecturas, escrituras y borrados de Firestore del día,
// contra el límite gratis (plan Spark). Para el indicador de Super Admin.
//
// Los números salen de Cloud Monitoring (los mismos que la pestaña Uso de la
// consola de Firebase), no de contar a mano: incluyen todo lo que lee el
// navegador de cada negocio, no solo el backend. Llegan con 3-4 min de atraso.
//
// Requisitos (una sola vez, en Google Cloud del proyecto):
//   - API "Cloud Monitoring" habilitada.
//   - La cuenta de servicio del backend (FIREBASE_CLIENT_EMAIL) con el rol
//     "Visualizador de Monitoring" (roles/monitoring.viewer).
//
// La cuota diaria se reinicia a medianoche hora del Pacífico.

import { getApps } from 'firebase-admin/app';

export const FREE_LIMITS = { reads: 50000, writes: 20000, deletes: 20000 };
const METRICS = {
  reads: 'firestore.googleapis.com/document/read_count',
  writes: 'firestore.googleapis.com/document/write_count',
  deletes: 'firestore.googleapis.com/document/delete_count',
};
const QUOTA_TZ = 'America/Los_Angeles';
const CACHE_MS = 5 * 60 * 1000;

export class UsageError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

/** Offset (ms) de una zona horaria en un instante. */
function tzOffsetMs(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Inicio del día de cuota (medianoche en el Pacífico) que contiene `nowMs`. */
export function quotaDayStart(nowMs = Date.now()) {
  const off = tzOffsetMs(nowMs, QUOTA_TZ);
  const local = new Date(nowMs + off);
  const midnightLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  return midnightLocal - tzOffsetMs(midnightLocal - off, QUOTA_TZ);
}

/** Suma los puntos de una respuesta de timeSeries por hora (inicio del intervalo). */
export function sumSeries(json) {
  const byHour = new Map();
  let total = 0;
  for (const ts of json?.timeSeries || []) {
    for (const p of ts.points || []) {
      const v = Number(p.value?.int64Value ?? p.value?.doubleValue ?? 0) || 0;
      total += v;
      const h = p.interval?.startTime || p.interval?.endTime;
      if (h) byHour.set(h, (byHour.get(h) || 0) + v);
    }
  }
  const hours = [...byHour.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([at, value]) => ({ at, value }));
  return { total, hours };
}

export function levelOf(pct) {
  if (pct >= 90) return 'critico';
  if (pct >= 70) return 'alto';
  return 'normal';
}

async function accessToken() {
  const app = getApps()[0];
  const cred = app?.options?.credential;
  if (!cred?.getAccessToken) throw new UsageError(500, 'El backend no tiene credenciales de Google.', 'NO_CREDENTIAL');
  const t = await cred.getAccessToken();
  return t.access_token;
}

async function querySeries(metric, startMs, endMs, token, fetchImpl) {
  const project = process.env.FIREBASE_PROJECT_ID;
  const qs = new URLSearchParams({
    filter: `metric.type="${metric}"`,
    'interval.startTime': new Date(startMs).toISOString(),
    'interval.endTime': new Date(endMs).toISOString(),
    'aggregation.alignmentPeriod': '3600s',
    'aggregation.perSeriesAligner': 'ALIGN_SUM',
    'aggregation.crossSeriesReducer': 'REDUCE_SUM',
  });
  const res = await fetchImpl(`https://monitoring.googleapis.com/v3/projects/${project}/timeSeries?${qs}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    // El mensaje de Google dice la causa exacta (permiso, API apagada, facturación…).
    const detalle = await res.json().then((j) => j?.error?.message || '').catch(() => '');
    if (res.status === 403 && /billing/i.test(detalle)) {
      throw new UsageError(403, 'Para ver el uso aquí, el proyecto necesita el plan Blaze. Mientras tanto, míralo en la consola de Firebase.', 'BILLING_REQUIRED');
    }
    if (res.status === 403) throw new UsageError(403, `Google rechazó la consulta a Cloud Monitoring${detalle ? `: ${detalle}` : '.'} (Los permisos nuevos pueden tardar unos minutos en aplicarse.)`, 'NO_PERMISSION');
    throw new UsageError(502, `Cloud Monitoring respondió ${res.status}${detalle ? `: ${detalle}` : '.'}`, 'MONITORING_ERROR');
  }
  return sumSeries(await res.json());
}

let cache = null;

/**
 * Uso del día de cuota actual.
 * -> { since, resetsAt, updatedAt, reads|writes|deletes: { total, limit, pct, level, hours } , level }
 */
export async function getFirestoreUsage({ nowMs = Date.now(), fetchImpl = fetch, force = false } = {}) {
  if (!force && cache && nowMs - cache.at < CACHE_MS) return cache.data;
  const start = quotaDayStart(nowMs);
  const token = await accessToken();
  const out = { since: new Date(start).toISOString(), resetsAt: new Date(quotaDayStart(start + 36 * 3600000)).toISOString(), updatedAt: new Date(nowMs).toISOString() };
  const entries = await Promise.all(Object.entries(METRICS).map(async ([k, metric]) => {
    const { total, hours } = await querySeries(metric, start, nowMs, token, fetchImpl);
    const limit = FREE_LIMITS[k];
    const pct = Math.round((total / limit) * 1000) / 10;
    return [k, { total, limit, pct, level: levelOf(pct), hours }];
  }));
  Object.assign(out, Object.fromEntries(entries));
  const peor = Math.max(out.reads.pct, out.writes.pct, out.deletes.pct);
  out.level = levelOf(peor);
  cache = { at: nowMs, data: out };
  return out;
}
