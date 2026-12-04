// staffTransfer.js
//
// Pase de sesión de la app vieja de barberos (nexusbo.vercel.app/barber) a
// Nexus Staff en su propio dominio, sin volver a escribir la contraseña.
//
//   1. La app vieja (con sesión) pide un código: createTransferCode().
//   2. Abre el dominio nuevo con ?t=<código>.
//   3. El dominio nuevo lo canjea una sola vez: redeemTransferCode().
//
// El código vale TRANSFER_TTL_MS y se guarda solo su hash. Se reutiliza la
// MISMA sesión del servidor (sid), así que no cuenta para el límite de 2.

import crypto from 'node:crypto';
import { db } from '../../config/firebase.js';
import { validateSession } from '../session/sessionService.js';

export const TRANSFER_TTL_MS = 10 * 60 * 1000;
const col = () => db.collection('staffTransfers');
export const hashCode = (code) => crypto.createHash('sha256').update(String(code)).digest('hex');

export async function createTransferCode({ uid, negocioId, sid, now = Date.now() }) {
  const code = crypto.randomBytes(24).toString('base64url');
  await col().doc(hashCode(code)).set({
    uid,
    negocioId,
    sid,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + TRANSFER_TTL_MS).toISOString(),
    used: false,
  });
  return { code, expiresInMs: TRANSFER_TTL_MS };
}

/**
 * Canjea el código (una sola vez). Devuelve { uid, negocioId, sid, user } o
 * null si no existe, venció, ya se usó o la sesión ya no está activa.
 */
export async function redeemTransferCode(code, now = Date.now()) {
  if (typeof code !== 'string' || code.length < 20 || code.length > 100) return null;
  const ref = col().doc(hashCode(code));

  const pase = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const d = snap.data();
    if (d.used || Date.parse(d.expiresAt) <= now) return null;
    tx.update(ref, { used: true, usedAt: new Date(now).toISOString() });
    return d;
  });
  if (!pase) return null;

  const ses = await validateSession(pase.sid, pase.uid);
  if (!ses.ok) return null;

  const userSnap = await db.collection('usuarios').doc(pase.uid).get();
  const u = userSnap.exists ? userSnap.data() : null;
  if (!u || u.rol !== 'barber' || u.negocioId !== pase.negocioId) return null;
  const { password: _omitida, ...user } = u;
  return { uid: pase.uid, negocioId: pase.negocioId, sid: pase.sid, user: { id: pase.uid, ...user } };
}

// ¿A qué negocios se les muestra el aviso de mudanza? Variable STAFF_MIGRATION
// en Railway: vacía = a nadie, "all" = a todos, o lista de negocios separada
// por comas (para probar primero con uno).
export function migrationEnabledFor(negocioId, value = process.env.STAFF_MIGRATION) {
  const v = String(value || '').trim();
  if (!v) return false;
  if (v === 'all') return true;
  return v.split(',').map((x) => x.trim()).filter(Boolean).includes(negocioId);
}
