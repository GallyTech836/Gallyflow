// saldosStore.js — Borrar los saldos guardados de Finanzas cuando cambia algo
// de antes del corte (ver finanzasService.currentBalances). Archivo aparte para
// que caja y Finanzas lo usen sin importarse entre sí.

import { db } from '../../config/firebase.js';

const TZ = process.env.APP_TIMEZONE || 'America/La_Paz';

/** Inicio (ms) del mes anterior al actual en la zona del negocio: el corte de los saldos guardados. */
export function saldosCorteMs(nowMs = Date.now()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit' })
    .formatToParts(new Date(nowMs)).map((x) => [x.type, x.value]));
  const y = Number(p.year);
  const m = Number(p.month) - 1; // mes anterior (0-11 del actual, menos 1)
  const prev = new Date(Date.UTC(y, m - 1, 1, 12));
  // Medianoche local del día 1 del mes anterior.
  const local = Date.UTC(prev.getUTCFullYear(), prev.getUTCMonth(), 1);
  const off = (() => {
    const q = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      .formatToParts(new Date(local)).map((x) => [x.type, x.value]));
    return Date.UTC(+q.year, +q.month - 1, +q.day, +q.hour % 24, +q.minute) - local;
  })();
  return local - off;
}

/** Si `at` (ISO, ms o Timestamp) es de antes del corte, borra los saldos guardados. */
export async function dropSaldosSiAntesDelCorte(negocioId, at) {
  const ms = typeof at === 'number' ? at : (typeof at === 'string' ? Date.parse(at) : (at?.toMillis?.() ?? (at?.seconds ? at.seconds * 1000 : NaN)));
  if (!Number.isFinite(ms) || ms >= saldosCorteMs()) return false;
  const snap = await db.collection('negocios').doc(negocioId).collection('finanzasSaldos').get();
  await Promise.all(snap.docs.map((d) => d.ref.delete().catch(() => {})));
  return true;
}
