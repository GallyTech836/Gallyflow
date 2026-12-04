// notificationTray.js
//
// Quita de la bandeja del sistema las notificaciones de reservas ya vistas.
// En Android el launcher cuenta las notificaciones de la app para el punto o
// el número del ícono: al quitarlas, ese contador baja (como en WhatsApp).
//
// El backend manda en cada push de reserva data { nx: 'cita', citaId, date }.
// OneSignal la guarda dentro de notification.data, por eso se busca en el JSON.

async function trayNotifications() {
  if (typeof navigator === 'undefined' || !navigator.serviceWorker?.getRegistrations) return [];
  const regs = await navigator.serviceWorker.getRegistrations();
  const lists = await Promise.all(regs.map((r) => r.getNotifications?.().catch(() => []) || []));
  return lists.flat();
}

const dataText = (n) => { try { return JSON.stringify(n.data || {}); } catch { return ''; } };

/**
 * ids: citas vistas → se quitan sus avisos.
 * all: true → se quitan todos los avisos de reservas (no queda ninguna sin ver).
 */
export async function closeAppointmentNotifications({ ids = [], all = false } = {}) {
  try {
    const list = await trayNotifications();
    list.forEach((n) => {
      const txt = dataText(n);
      if (!txt.includes('"nx":"cita"')) return;
      if (all || ids.some((id) => id && txt.includes(`"citaId":"${id}"`))) n.close();
    });
  } catch { /* navegador sin soporte: no pasa nada */ }
}

/** Número sobre el ícono donde el sistema lo permite (computadora, iPhone). */
export function setIconBadge(count) {
  try {
    if (count > 0) navigator.setAppBadge?.(count)?.catch?.(() => {});
    else navigator.clearAppBadge?.()?.catch?.(() => {});
  } catch { /* sin soporte */ }
}
