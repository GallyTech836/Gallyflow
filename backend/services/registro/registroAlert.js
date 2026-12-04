// registroAlert.js
//
// Push a soporte de Nexus (admins de SUPPORT_ALERT_NEGOCIO_ID, igual que el
// aviso de WhatsApp desconectado) cuando llega una solicitud del formulario
// público. Nunca bloquea ni hace fallar el registro.

import { logger } from '../../utils/logger.js';

export function avisarNuevaSolicitud(rawData) {
  const nombre = typeof rawData?.negocio?.name === 'string' ? rawData.negocio.name.trim().slice(0, 120) : '';
  // Import diferido: el formulario no depende de OneSignal para guardar.
  import('../notificationService.js')
    .then(({ sendSupportAlert }) => sendSupportAlert({ tipo: 'NUEVA_SOLICITUD_REGISTRO', data: { negocio: nombre || null }, open: { page: 'solicitudes' } }))
    .catch((err) => logger.warn('[registro] No se pudo enviar el aviso de nueva solicitud:', err.message));
}
