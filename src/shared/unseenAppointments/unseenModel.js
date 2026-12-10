// unseenModel.js
//
// Contador de "citas nuevas sin ver" (como los mensajes sin leer de WhatsApp).
// Funciones puras, sin Firebase ni React: las usan AdminApp y BarberApp.
//
// Una cita cuenta como nueva para un usuario si:
//   - es de hoy en adelante y no está cancelada,
//   - la creó otra persona (isCountable decide según la app),
//   - llegó después de la última vez que ese usuario abrió ese día en la agenda.
// Las marcas se guardan por dispositivo (localStorage), una por día visto.

// Ventana de búsqueda del listener. Cada vez que se abre la app (Admin y cada
// profesional) se leen todas las citas creadas en esta ventana: con 21 días eran
// ~400 lecturas por apertura en un negocio con movimiento. Una cita creada hace
// más de 7 días y nunca vista sigue en la agenda, solo sin la marca de "nueva".
export const LOOKBACK_DAYS = 7;

const pad = (n) => String(n).padStart(2, '0');

/** Fecha local YYYY-MM-DD (no UTC: a las 21:00 en Bolivia ya es "mañana" en UTC). */
export function localDateStr(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function isCancelled(cita) {
  return /cancel/i.test(String(cita?.status || ''));
}

/** Momento en que la cita "llegó" a este usuario: creación o asignación de una Pendiente. */
export function arrivedAt(cita) {
  const a = String(cita?.createdAt || '');
  const b = String(cita?.pendingAssignedAt || '');
  return b > a ? b : a;
}

/** Marcas vacías: lo anterior a `nowIso` no cuenta (no se llena de golpe al estrenar). */
export function emptyMarks(nowIso) {
  return { baseline: nowIso, days: {} };
}

export function parseMarks(raw, nowIso) {
  try {
    const m = JSON.parse(raw);
    if (m && typeof m.baseline === 'string' && m.days && typeof m.days === 'object') return m;
  } catch { /* vacío o dañado */ }
  return emptyMarks(nowIso);
}

/** Inicio de la ventana de búsqueda (ISO): baseline o hace LOOKBACK_DAYS, lo más nuevo. */
export function queryCutoff(marks, now = new Date()) {
  const lookback = new Date(now.getTime() - LOOKBACK_DAYS * 86400000).toISOString();
  return marks.baseline > lookback ? marks.baseline : lookback;
}

/**
 * @returns {{ total: number, byDate: Record<string, number>, ids: string[], items: object[] }}
 */
export function computeUnseen(citas, marks, { today, isCountable }) {
  const items = (citas || []).filter((c) => {
    if (!c || !c.date || c.date < today || isCancelled(c)) return false;
    if (isCountable && !isCountable(c)) return false;
    const llego = arrivedAt(c);
    if (!llego) return false;
    const visto = marks.days?.[c.date] || marks.baseline || '';
    return llego > visto;
  });
  const byDate = {};
  items.forEach((c) => { byDate[c.date] = (byDate[c.date] || 0) + 1; });
  return { total: items.length, byDate, ids: items.map((c) => c.id).filter(Boolean), items };
}

/** Marca días como vistos ahora y olvida los días pasados. */
export function markDatesSeen(marks, dates, nowIso, today) {
  const days = {};
  Object.entries(marks.days || {}).forEach(([d, v]) => { if (d >= today) days[d] = v; });
  (dates || []).forEach((d) => { if (d && d >= today) days[d] = nowIso; });
  return { baseline: marks.baseline, days };
}
