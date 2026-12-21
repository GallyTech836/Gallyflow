// metaModel.js — Metas y bonos de los profesionales (lógica pura, sin Firestore).
//
// ⚠️ Copia IDÉNTICA en backend/services/metas/metaModel.js y src/shared/metas/metaModel.js:
// si cambia uno, copiar al otro.
//
// Configuración: negocios/{id}/profesionales/{proId}.meta
//   { enabled, type: 'clientes'|'servicios'|'monto', period: 'mes'|'semana', target, bonus, serviceIds[] }
//   type 'clientes':  cuenta clientes atendidos: cada cita finalizada suma 1
//                     (una cita "Corte + Barba" suma 1).
//   type 'servicios': cuenta cada servicio de las citas finalizadas
//                     (una cita "Corte + Barba" suma 2).
//   type 'monto':     suma lo cobrado (Bs) en esas citas.
//   serviceIds vacío = todos los servicios cuentan. Con 'clientes', una cita
//   cuenta si tiene al menos uno de esos servicios.
//   durationPeriods: cuántos meses/semanas dura (null = siempre).
//   untilDate: último día en que vale (YYYY-MM-DD); después la meta deja de
//              contar sola. Los bonos ganados y sin cobrar se siguen pudiendo cobrar.
//
// Cuentan las citas con status 'completed' del profesional (incluye los
// servicios registrados de Nexus Control). Canceladas y anuladas no cuentan.
//
// Bono ganado: negocios/{id}/bonosMeta/{proId}__{periodKey} (solo backend).

export const META_TYPES = ['clientes', 'servicios', 'monto'];
export const META_PERIODS = ['mes', 'semana'];
export const TZ_DEFAULT = 'America/La_Paz';

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const pad = (n) => String(n).padStart(2, '0');
const isoUTC = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const fromIso = (iso) => new Date(`${iso}T12:00:00Z`);

/** Configuración limpia, o null si no hay meta activa. */
export function normalizeMeta(raw) {
  if (!raw || typeof raw !== 'object' || raw.enabled === false) return null;
  const type = META_TYPES.includes(raw.type) ? raw.type : 'servicios';
  const period = raw.period === 'semana' ? 'semana' : 'mes';
  let target = Number(raw.target);
  if (!Number.isFinite(target) || target <= 0) return null;
  target = type === 'monto' ? round2(target) : Math.max(1, Math.round(target));
  const bonus = Math.max(0, round2(raw.bonus));
  const serviceIds = Array.isArray(raw.serviceIds)
    ? [...new Set(raw.serviceIds.map(String).filter(Boolean))].slice(0, 200)
    : [];
  const n = Math.round(Number(raw.durationPeriods));
  const durationPeriods = Number.isFinite(n) && n >= 1 && n <= 24 ? n : null;
  const untilDate = durationPeriods && /^\d{4}-\d{2}-\d{2}$/.test(String(raw.untilDate || '')) ? String(raw.untilDate) : null;
  return { enabled: true, type, period, target, bonus, serviceIds, durationPeriods, untilDate };
}

/** Último día de una meta que dura `n` periodos contando el actual. */
export function untilFor(period, n, fechaIso) {
  const actual = periodFor(period, fechaIso);
  if (period === 'semana') {
    const d = fromIso(actual.end);
    d.setUTCDate(d.getUTCDate() + 7 * (n - 1));
    return isoUTC(d);
  }
  const d = fromIso(actual.start);
  d.setUTCMonth(d.getUTCMonth() + (n - 1));
  return periodFor('mes', isoUTC(d)).end;
}

/** ¿La meta sigue vigente ese día? (sin fecha de fin = siempre) */
export function metaVigente(meta, fechaIso) {
  return !!meta && (!meta.untilDate || fechaIso <= meta.untilDate);
}

/** "31 ene" */
export function fechaCortaMeta(iso) {
  if (!iso) return '';
  const d = fromIso(iso);
  return `${d.getUTCDate()} ${MESES_CORTOS[d.getUTCMonth()]}`;
}

/** Fecha de hoy (YYYY-MM-DD) en la zona horaria del negocio. */
export function todayIn(tz = TZ_DEFAULT, now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/**
 * Periodo que contiene `fechaIso`.
 * -> { key, start, end, label, daysLeft }
 *   mes:    'mes-2026-12', 1 al último día, "diciembre"
 *   semana: 'semana-2026-12-14', lunes a domingo, "semana del 14 dic"
 * daysLeft: días que quedan después de `fechaIso` (0 = último día).
 */
export function periodFor(period, fechaIso) {
  const d = fromIso(fechaIso);
  let start;
  let end;
  let key;
  let label;
  if (period === 'semana') {
    const lunes = new Date(d);
    lunes.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    const domingo = new Date(lunes);
    domingo.setUTCDate(lunes.getUTCDate() + 6);
    start = isoUTC(lunes);
    end = isoUTC(domingo);
    key = `semana-${start}`;
    label = `semana del ${lunes.getUTCDate()} ${MESES_CORTOS[lunes.getUTCMonth()]}`;
  } else {
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth();
    start = `${y}-${pad(m + 1)}-01`;
    end = `${y}-${pad(m + 1)}-${pad(new Date(Date.UTC(y, m + 1, 0)).getUTCDate())}`;
    key = `mes-${y}-${pad(m + 1)}`;
    label = MESES[m];
  }
  const daysLeft = Math.max(0, Math.round((fromIso(end) - d) / 86400000));
  return { key, start, end, label, daysLeft };
}

/** Servicios de una cita (formato nuevo `services[]` o campos sueltos antiguos). */
function serviciosDeCita(cita) {
  if (Array.isArray(cita?.services) && cita.services.length > 0) return cita.services;
  if (cita?.serviceId) return [{ serviceId: cita.serviceId, price: Number(cita.price || 0) }];
  return [];
}

const esDelProfesional = (c, proId) => c.professionalId === proId || c.barberId === proId || c.barber === proId;

/**
 * Avance de la meta con las citas del periodo.
 * -> { clients, count, amount, value, target, pct, met, remaining }
 *    clients: citas (clientes atendidos) · count: servicios · amount: Bs
 */
export function computeProgress(citas, meta, proId, period) {
  const filtro = meta.serviceIds?.length ? new Set(meta.serviceIds.map(String)) : null;
  let clients = 0;
  let count = 0;
  let amount = 0;
  for (const c of citas || []) {
    if (!c || c.status !== 'completed' || !esDelProfesional(c, proId)) continue;
    if (period && (c.date < period.start || c.date > period.end)) continue;
    const todos = serviciosDeCita(c);
    const cuentan = filtro ? todos.filter((s) => filtro.has(String(s.serviceId))) : todos;
    if (cuentan.length === 0) continue;
    clients += 1;
    count += cuentan.length;
    // Sin filtro: lo cobrado en la cita (con promociones). Con filtro: el precio de esos servicios.
    const precioCita = Number(c.price);
    amount += !filtro && Number.isFinite(precioCita) && precioCita > 0
      ? precioCita
      : cuentan.reduce((t, s) => t + (Number(s.price) || 0), 0);
  }
  amount = round2(amount);
  const value = meta.type === 'monto' ? amount : meta.type === 'clientes' ? clients : count;
  const met = value >= meta.target;
  const pct = Math.min(100, Math.floor((value / meta.target) * 100));
  const remaining = met ? 0 : round2(meta.target - value);
  return { clients, count, amount, value, target: meta.target, pct, met, remaining };
}

/**
 * Texto de la meta para el aviso al profesional.
 * -> { nueva: { titulo, cuerpo }, cambio: { titulo, cuerpo } }
 *   "Atiende 250 clientes este mes y gana un bono de Bs 100."
 * serviceNames: nombres de los servicios que cuentan (si es «Solo algunos»).
 */
export function describeMeta(meta, period, serviceNames = []) {
  const bs = (n) => `Bs ${Number(n || 0).toLocaleString('es-BO', { maximumFractionDigits: 2 })}`;
  const solo = serviceNames.length ? serviceNames.join(' o ') : '';
  const cuanto = meta.type === 'monto' ? bs(meta.target) : formatMetaValue(meta, meta.target);
  const de = solo ? (meta.type === 'clientes' ? ` con ${solo}` : meta.type === 'servicios' ? ` de ${solo}` : ` en ${solo}`) : '';
  const verbo = { clientes: ['Atiende', 'atender'], servicios: ['Realiza', 'realizar'], monto: ['Factura', 'facturar'] }[meta.type];
  const cuando = meta.durationPeriods > 1 && meta.untilDate
    ? `${meta.period === 'semana' ? 'cada semana' : 'cada mes'} hasta el ${fechaCortaMeta(meta.untilDate)}`
    : meta.period === 'semana' ? 'esta semana' : 'este mes';
  const objetivo = `${cuanto}${de}`;
  const titulo = meta.period === 'semana' ? `🎯 Nueva meta para la ${period.label}` : `🎯 Nueva meta de ${period.label}`;
  const nueva = meta.bonus > 0
    ? { titulo, cuerpo: `${verbo[0]} ${objetivo} ${cuando} y gana un bono de ${bs(meta.bonus)}.` }
    : { titulo, cuerpo: `Tu meta de ${period.label}: ${verbo[1]} ${objetivo}.` };
  const cambio = {
    titulo: '🎯 Tu meta cambió',
    cuerpo: `Ahora: ${verbo[0].toLowerCase()} ${objetivo} ${cuando}${meta.bonus > 0 ? ` · bono ${bs(meta.bonus)}` : ''}.`,
  };
  return { nueva, cambio };
}

/** "58 servicios" / "39 clientes" / "Bs 1.200" */
export function formatMetaValue(meta, n) {
  if (meta?.type === 'monto') return `Bs ${Number(n || 0).toLocaleString('es-BO', { maximumFractionDigits: 2 })}`;
  const v = Number(n || 0);
  if (meta?.type === 'clientes') return `${v} ${v === 1 ? 'cliente' : 'clientes'}`;
  return `${v} ${v === 1 ? 'servicio' : 'servicios'}`;
}
