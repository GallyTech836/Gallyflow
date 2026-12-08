// services/deviceRegistrationService.js
//
// Responsabilidad única: guardar el oneSignalId de un usuario (admin o
// barber) en Firestore, en usuarios/{uid}.

import { db } from '../config/firebase.js';
import { logger } from '../utils/logger.js';
import { isStaffDeviceId } from '../config/onesignal.js';

/**
 * @param {object} params
 * @param {string} params.uid
 * @param {'admin'|'barber'} params.rol
 * @param {string} params.negocioId
 * @param {string} params.oneSignalId
 */

// Varios dispositivos por usuario (celular, tablet, PC...). Se guardan los
// últimos MAX_DEVICES; el más nuevo va al final. `oneSignalId` (uno solo) se
// sigue guardando con el último, por compatibilidad.
export const MAX_DEVICES = 5;

export function getDeviceIds(user) {
  const list = Array.isArray(user?.oneSignalIds) ? user.oneSignalIds : [];
  const ids = list.filter((id) => typeof id === 'string' && id);
  if (typeof user?.oneSignalId === 'string' && user.oneSignalId && !ids.includes(user.oneSignalId)) {
    ids.push(user.oneSignalId);
  }
  return ids;
}

export function mergeDeviceIds(user, newId) {
  const ids = getDeviceIds(user).filter((id) => id !== newId);
  ids.push(newId);
  return ids.slice(-MAX_DEVICES);
}

// Quita un dispositivo de la lista. Si era el `oneSignalId` principal, pasa
// a serlo el más nuevo que quede (o null si no queda ninguno).
export function removeDeviceId(user, removedId) {
  const ids = getDeviceIds(user).filter((id) => id !== removedId);
  return { oneSignalIds: ids, oneSignalId: ids.length ? ids[ids.length - 1] : null };
}

// Un navegador tiene un solo oneSignalId para todo el dominio. Si antes se
// usó con otra cuenta (otro negocio u otro profesional), ese usuario lo sigue
// teniendo y le llegarían sus avisos a este dispositivo. Al registrarlo para
// `uid`, se quita de cualquier otro usuario. Si falla, no bloquea el registro.
export async function releaseDeviceFromOthers(oneSignalId, uid) {
  try {
    const usuarios = db.collection('usuarios');
    const [porLista, porPrincipal] = await Promise.all([
      usuarios.where('oneSignalIds', 'array-contains', oneSignalId).get(),
      usuarios.where('oneSignalId', '==', oneSignalId).get(),
    ]);
    const otros = new Map();
    for (const d of [...porLista.docs, ...porPrincipal.docs]) {
      if (d.id !== uid) otros.set(d.id, d);
    }
    await Promise.all([...otros.values()].map((d) => d.ref.update(removeDeviceId(d.data(), oneSignalId))));
    if (otros.size) {
      logger.info('[deviceRegistrationService] Dispositivo quitado de ' + otros.size + ' cuenta(s) anterior(es)');
    }
  } catch (err) {
    logger.warn('[deviceRegistrationService] No se pudo liberar el dispositivo de otras cuentas: ' + err.message);
  }
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

// Admin: exige token de Firebase del propio admin y que sea el adminUid del negocio.
// Barber: solo actualiza el oneSignalId de un barber que ya existe en ese negocio;
// nunca cambia rol ni negocioId.
export async function registerDevice({ uid, rol, negocioId, oneSignalId, actor }) {
  if (typeof uid !== 'string' || typeof negocioId !== 'string' || typeof oneSignalId !== 'string' || oneSignalId.length > 100) {
    throw httpError(400, 'Datos inválidos.');
  }
  const ref = db.collection('usuarios').doc(uid);

  if (rol === 'admin') {
    if (isStaffDeviceId(oneSignalId)) throw httpError(400, 'Dispositivo inválido.');
    if (!actor?.verified || actor.uid !== uid) throw httpError(401, 'No autenticado.');
    const negocio = await db.collection('negocios').doc(negocioId).get();
    if (!negocio.exists || negocio.data().adminUid !== uid) throw httpError(403, 'No autorizado.');
    const prev = await ref.get();
    const oneSignalIds = mergeDeviceIds(prev.exists ? prev.data() : null, oneSignalId);
    await ref.set({ rol: 'admin', negocioId, oneSignalId, oneSignalIds }, { merge: true });
  } else if (rol === 'barber') {
    const snap = await ref.get();
    const u = snap.exists ? snap.data() : null;
    if (!u || u.rol !== 'barber' || u.negocioId !== negocioId) throw httpError(403, 'No autorizado.');
    const ids = getDeviceIds(u);
    if (isStaffDeviceId(oneSignalId)) {
      // Pasó a Nexus Staff (dominio propio): la app vieja deja de recibir
      // avisos, para que no lleguen dos por cada reserva.
      const soloStaff = ids.filter(isStaffDeviceId);
      const oneSignalIds = mergeDeviceIds({ oneSignalIds: soloStaff }, oneSignalId);
      await ref.update({ oneSignalId, oneSignalIds });
    } else if (ids.some(isStaffDeviceId)) {
      // Ya usa Nexus Staff: la app vieja no se vuelve a registrar.
      logger.info('[deviceRegistrationService] App vieja de barbero ignorada: ya usa Nexus Staff (negocio=' + negocioId + ')');
      return { registered: false, reason: 'staff' };
    } else {
      await ref.update({ oneSignalId, oneSignalIds: mergeDeviceIds(u, oneSignalId) });
    }
  } else {
    throw httpError(400, 'Rol inválido.');
  }

  await releaseDeviceFromOthers(oneSignalId, uid);
  logger.info('[deviceRegistrationService] Dispositivo registrado (' + rol + ', negocio=' + negocioId + ')');
  return { registered: true };
}

// Al cerrar sesión: el navegador deja de ser dispositivo de ese usuario.
// Solo el propio usuario (token verificado con su uid) puede quitarse un
// dispositivo. Si el dispositivo no estaba en su lista, no hace nada.
export async function unregisterDevice({ uid, oneSignalId, actor }) {
  if (typeof uid !== 'string' || !uid || typeof oneSignalId !== 'string' || !oneSignalId || oneSignalId.length > 100) {
    throw httpError(400, 'Datos inválidos.');
  }
  if (!actor?.verified || actor.uid !== uid) throw httpError(401, 'No autenticado.');

  const ref = db.collection('usuarios').doc(uid);
  const snap = await ref.get();
  const user = snap.exists ? snap.data() : null;
  if (!user || !getDeviceIds(user).includes(oneSignalId)) {
    logger.info('[deviceRegistrationService] Cierre de sesión: el dispositivo no estaba registrado (' + (user?.rol || '?') + ', negocio=' + (user?.negocioId || '?') + ')');
    return { unregistered: false };
  }

  await ref.update(removeDeviceId(user, oneSignalId));
  logger.info('[deviceRegistrationService] Dispositivo quitado (' + (user.rol || '?') + ', negocio=' + (user.negocioId || '?') + ')');
  return { unregistered: true };
}
