// Duración de servicios. Las opciones rápidas son solo sugerencias: se acepta
// cualquier valor entero entre MIN y MAX minutos (ej. 10, 35, 210, 240).
// Los servicios que ya existen conservan la duración que tienen guardada.
export const DURATION_MIN = 5;
export const DURATION_MAX = 480;
export const DURATION_PRESETS = [15, 30, 45, 60, 75, 90, 120, 150, 180, 210, 240];

export function isValidDuration(v) {
  const n = Number(v);
  return Number.isInteger(n) && n >= DURATION_MIN && n <= DURATION_MAX;
}

export function formatDuration(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 60) return `${n} min`;
  const h = Math.floor(n / 60);
  const m = n % 60;
  const hs = h === 1 ? '1 hora' : `${h} horas`;
  return m ? `${h}h ${m}min` : hs;
}
