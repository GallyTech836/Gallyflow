// URL pública del frontend (sin "/" al final). Se usa para armar links e
// íconos que el backend manda fuera (ej. notificaciones push).
// Sin la variable PUBLIC_APP_URL se usa el dominio de siempre.

const DEFAULT_PUBLIC_APP_URL = 'https://nexusbo.vercel.app';

export const PUBLIC_APP_URL = (process.env.PUBLIC_APP_URL || DEFAULT_PUBLIC_APP_URL)
  .trim()
  .replace(/\/+$/, '');

// Nexus Staff en su propio dominio (mismo proyecto de Vercel).
const DEFAULT_STAFF_APP_URL = 'https://nexusstaff.vercel.app';

export const STAFF_APP_URL = (process.env.STAFF_APP_URL || DEFAULT_STAFF_APP_URL)
  .trim()
  .replace(/\/+$/, '');
