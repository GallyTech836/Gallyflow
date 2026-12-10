// modoAhorro.js — Modo ahorro de emergencia (cuota diaria de Firestore).
//
// Se activa poniendo MODO_AHORRO=true en las variables de Railway (reinicia
// solo) y se apaga borrándola o poniéndola en false. Mientras está activo:
//   - Agenda, reservas (link público y WhatsApp), asistente y caja (registrar
//     cobros, salidas, abrir/cerrar) siguen funcionando.
//   - Se pausan las pantallas que más leen y no son urgentes: Finanzas,
//     Analítica financiera y el resumen de la caja en el Dashboard.
//   - No arrancan los recordatorios push a profesionales ni las limpiezas
//     automáticas (comprobantes viejos, negocios a borrar).
//   - Los horarios ocupados del link y del asistente se guardan más tiempo.

export const modoAhorro = () => String(process.env.MODO_AHORRO || '').toLowerCase() === 'true';

// GET que se pausan (lecturas pesadas, no urgentes).
const PAUSADAS = /^\/api\/(finanzas\/|finance\/(summary|overview)|cash\/(current|sessions))/;

export function modoAhorroMiddleware(req, res, next) {
  if (!modoAhorro() || req.method !== 'GET' || !PAUSADAS.test(req.path)) return next();
  return res.status(503).json({
    error: 'Modo ahorro activo: esta sección vuelve en unas horas.',
    code: 'MODO_AHORRO',
  });
}
