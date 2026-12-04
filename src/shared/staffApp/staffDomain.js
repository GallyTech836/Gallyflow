// staffDomain.js
//
// Nexus Staff vive en su propio dominio (mismo proyecto de Vercel) para que
// conviva con Nexus Admin en el mismo celular: cada sitio tiene sus propias
// notificaciones, su número en el ícono y sus enlaces.

export const STAFF_APP_URL = 'https://nexusstaff.vercel.app';
export const MAIN_APP_URL = 'https://nexusbo.vercel.app';
const STAFF_HOSTS = ['nexusstaff.vercel.app'];

export const ONESIGNAL_MAIN_APP_ID = 'b9672f3e-256b-4fb9-970d-c016944a94e2';
export const ONESIGNAL_STAFF_APP_ID = 'f159a080-607e-417e-af69-e51a65e287f8';

// En el backend, los dispositivos de la app Staff se guardan con este prefijo.
export const STAFF_DEVICE_PREFIX = 'staff:';

export function isStaffHost() {
  try {
    return STAFF_HOSTS.includes(window.location.hostname);
  } catch {
    return false;
  }
}

/** App ID de OneSignal según el dominio en el que corre la app. */
export function oneSignalAppId() {
  return isStaffHost() ? ONESIGNAL_STAFF_APP_ID : ONESIGNAL_MAIN_APP_ID;
}

/** ID de dispositivo tal como lo guarda el backend. */
export function deviceIdForBackend(oneSignalId) {
  if (!oneSignalId) return oneSignalId;
  return isStaffHost() ? `${STAFF_DEVICE_PREFIX}${oneSignalId}` : oneSignalId;
}

export function isStandalone() {
  try {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  } catch {
    return false;
  }
}
