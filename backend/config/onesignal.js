// Dos apps de OneSignal:
//  - principal (nexusbo.vercel.app): Admin y la app vieja de barberos.
//  - staff (nexusstaff.vercel.app): Nexus Staff en su propio dominio, para
//    que conviva con Nexus Admin en el mismo celular (cada sitio tiene sus
//    propias notificaciones, su número en el ícono y sus enlaces).
// Los dispositivos de la app staff se guardan con el prefijo "staff:".

const appId = process.env.ONESIGNAL_APP_ID;
const restApiKey = process.env.ONESIGNAL_REST_API_KEY;

if (!appId || !restApiKey) {
  console.warn(
    '[onesignal] ONESIGNAL_APP_ID / ONESIGNAL_REST_API_KEY no están configuradas todavía.'
  );
}

export const oneSignalConfig = {
  appId,
  restApiKey,
  apiUrl: 'https://api.onesignal.com/notifications',
};

// El App ID no es secreto (va en el frontend); la REST key sí.
export const oneSignalStaffConfig = {
  appId: process.env.ONESIGNAL_STAFF_APP_ID || 'f159a080-607e-417e-af69-e51a65e287f8',
  restApiKey: process.env.ONESIGNAL_STAFF_REST_API_KEY,
  apiUrl: 'https://api.onesignal.com/notifications',
};

export const STAFF_DEVICE_PREFIX = 'staff:';

export function isStaffDeviceId(id) {
  return typeof id === 'string' && id.startsWith(STAFF_DEVICE_PREFIX);
}

/** { config, id } para enviar a un dispositivo guardado (con o sin prefijo). */
export function resolveDevice(id) {
  if (isStaffDeviceId(id)) {
    return { config: oneSignalStaffConfig, id: id.slice(STAFF_DEVICE_PREFIX.length) };
  }
  return { config: oneSignalConfig, id };
}
