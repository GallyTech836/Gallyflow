import { Router } from 'express';
import { db } from '../config/firebase.js';
import { identifyRequester } from '../middlewares/auth.middleware.js';
import { requireSession } from '../middlewares/session.middleware.js';
import { createSession, revokeAllSessions } from '../services/session/sessionService.js';
import { staffLoginIpRateLimit, staffLoginUserRateLimit, staffAdminRateLimit, sessionRateLimit as sessionRateLimitLite } from '../middlewares/rateLimit.middleware.js';
import { logger } from '../utils/logger.js';
import { createTransferCode, redeemTransferCode, migrationEnabledFor } from '../services/staff/staffTransfer.js';
import { isStaffDeviceId } from '../config/onesignal.js';
import { getDeviceIds } from '../services/deviceRegistrationService.js';
import {
  verifyStaffLogin, issueStaffToken, setStaffPassword, isUsernameAvailable, suggestUsername,
} from '../services/staff/staffCredentials.js';

const router = Router();
const texto = (v) => (typeof v === 'string' ? v : '');

// POST /api/auth/staff/login  { username, password }
// Público. Nunca devuelve ni registra la contraseña.
router.post('/auth/staff/login', staffLoginIpRateLimit, staffLoginUserRateLimit, async (req, res) => {
  const username = texto(req.body?.username).trim();
  const password = texto(req.body?.password);
  if (!username || !password || username.length > 80 || password.length > 200) {
    return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
  }
  try {
    const result = await verifyStaffLogin(username, password);
    if (!result) return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
    const negocioId = result.data.negocioId;
    if (!negocioId) return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
    // Límite de 2 sesiones: si ya hay 2, el profesional elige cuál cerrar
    // y vuelve a llamar con replaceSid.
    const replaceSid = texto(req.body?.replaceSid) || null;
    const ses = await createSession({
      uid: result.uid, rol: 'barber', negocioId, userAgent: req.get('user-agent'), replaceSid, exempt: false,
    });
    if (ses.limit) {
      return res.status(409).json({ code: 'SESSION_LIMIT', error: 'Ya tienes 2 sesiones abiertas.', sessions: ses.sessions });
    }
    const token = await issueStaffToken(result.uid, negocioId, ses.sid);
    return res.status(200).json({ token, sid: ses.sid, user: { id: result.uid, ...result.data } });
  } catch (err) {
    logger.error('[staff] login:', err.message);
    return res.status(500).json({ error: 'No se pudo iniciar sesión.' });
  }
});

// --- Paso a Nexus Staff en su propio dominio ---

function requireBarberSession(req, res, next) {
  if (!req.actor?.verified || req.actor.rol !== 'barber' || !req.session?.id) {
    return res.status(401).json({ error: 'No autenticado.' });
  }
  return next();
}

// POST /api/auth/staff/transfer  (app vieja, con sesión de profesional)
// Código de un solo uso para entrar en el dominio nuevo sin contraseña.
router.post('/auth/staff/transfer', staffAdminRateLimit, identifyRequester, requireSession, requireBarberSession, async (req, res) => {
  try {
    const { code, expiresInMs } = await createTransferCode({
      uid: req.actor.uid, negocioId: req.actor.negocioId, sid: req.session.id,
    });
    return res.status(200).json({ code, expiresInMs });
  } catch (err) {
    logger.error('[staff] transfer:', err.message);
    return res.status(500).json({ error: 'No se pudo preparar el cambio de app.' });
  }
});

// POST /api/auth/staff/transfer/redeem  { code }  (dominio nuevo, sin sesión)
router.post('/auth/staff/transfer/redeem', staffLoginIpRateLimit, async (req, res) => {
  try {
    const pase = await redeemTransferCode(texto(req.body?.code));
    if (!pase) return res.status(401).json({ error: 'El enlace venció o ya se usó. Inicia sesión.' });
    const token = await issueStaffToken(pase.uid, pase.negocioId, pase.sid);
    logger.info('[staff] Sesión pasada a Nexus Staff (negocio=' + pase.negocioId + ')');
    return res.status(200).json({ token, sid: pase.sid, user: pase.user });
  } catch (err) {
    logger.error('[staff] transfer/redeem:', err.message);
    return res.status(500).json({ error: 'No se pudo iniciar sesión.' });
  }
});

// GET /api/auth/staff/migration  → { show, migrated }
router.get('/auth/staff/migration', sessionRateLimitLite, identifyRequester, requireSession, requireBarberSession, async (req, res) => {
  try {
    const show = migrationEnabledFor(req.actor.negocioId);
    const snap = await db.collection('usuarios').doc(req.actor.uid).get();
    const migrated = snap.exists && getDeviceIds(snap.data()).some(isStaffDeviceId);
    return res.status(200).json({ show, migrated });
  } catch (err) {
    logger.error('[staff] migration:', err.message);
    return res.status(500).json({ error: 'Error interno.' });
  }
});

// POST /api/staff/me/avatar  { url }  (profesional con sesión)
// El profesional cambia su propia foto. Solo se aceptan URLs de la cuenta
// de Cloudinary de Nexus (la imagen la sube el navegador con uploadImage).
const AVATAR_URL_PREFIX = 'https://res.cloudinary.com/yr91yhlf/';
router.post('/staff/me/avatar', staffAdminRateLimit, identifyRequester, requireSession, requireBarberSession, async (req, res) => {
  try {
    const url = texto(req.body?.url).trim();
    if (!url.startsWith(AVATAR_URL_PREFIX) || url.length > 500) {
      return res.status(400).json({ error: 'Imagen no válida.' });
    }
    const { uid, negocioId } = req.actor;
    if (!negocioId) return res.status(403).json({ error: 'No autorizado.' });
    const ref = db.collection('negocios').doc(negocioId).collection('profesionales').doc(uid);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: 'Profesional no encontrado.' });
    await ref.update({ avatar: url });
    return res.status(200).json({ ok: true });
  } catch (err) {
    logger.error('[staff] avatar:', err.message);
    return res.status(500).json({ error: 'No se pudo guardar la foto.' });
  }
});

// --- Rutas del administrador del negocio ---
async function requireNegocioAdmin(req, res, next) {
  if (!req.actor?.verified || req.actor.rol !== 'admin') return res.status(401).json({ error: 'No autenticado.' });
  try {
    const snap = await db.collection('negocios').where('adminUid', '==', req.actor.uid).limit(2).get();
    if (snap.size !== 1) return res.status(403).json({ error: 'No autorizado.' });
    req.negocioId = snap.docs[0].id;
    next();
  } catch (err) {
    logger.error('[staff] requireNegocioAdmin:', err.message);
    res.status(500).json({ error: 'Error interno.' });
  }
}

// GET /api/staff/username-available?username=juan.perez&exclude=<id>
router.get('/staff/username-available', identifyRequester, requireSession, requireNegocioAdmin, staffAdminRateLimit, async (req, res) => {
  const username = texto(req.query.username).trim();
  const exclude = texto(req.query.exclude);
  if (!username || username.length > 80) return res.status(400).json({ error: 'Usuario inválido.' });
  try {
    const available = await isUsernameAvailable(username, exclude);
    const suggestion = available ? username : await suggestUsername(username, exclude);
    return res.status(200).json({ available, suggestion });
  } catch (err) {
    logger.error('[staff] username-available:', err.message);
    return res.status(500).json({ error: 'Error interno.' });
  }
});

// POST /api/staff/:profesionalId/password  { password }
// El admin asigna una contraseña nueva. Nunca se puede leer la actual.
router.post('/staff/:profesionalId/password', identifyRequester, requireSession, requireNegocioAdmin, staffAdminRateLimit, async (req, res) => {
  const { profesionalId } = req.params;
  const password = texto(req.body?.password);
  if (password.length < 4 || password.length > 100) {
    return res.status(400).json({ error: 'La contraseña debe tener entre 4 y 100 caracteres.' });
  }
  try {
    const [proSnap, userSnap] = await Promise.all([
      db.collection('negocios').doc(req.negocioId).collection('profesionales').doc(profesionalId).get(),
      db.collection('usuarios').doc(profesionalId).get(),
    ]);
    const u = userSnap.exists ? userSnap.data() : null;
    if (!proSnap.exists || !u || u.rol !== 'barber' || u.negocioId !== req.negocioId) {
      return res.status(404).json({ error: 'Profesional no encontrado.' });
    }
    await setStaffPassword(profesionalId, password, 'admin');
    // Contraseña nueva: se cierran las sesiones abiertas de ese profesional.
    await revokeAllSessions(profesionalId, 'password-reset');
    logger.info('[staff] Contraseña asignada por el admin (negocio=' + req.negocioId + ')');
    return res.status(200).json({ ok: true });
  } catch (err) {
    logger.error('[staff] set password:', err.message);
    return res.status(500).json({ error: 'Error interno.' });
  }
});

// POST /api/staff/:profesionalId/revoke-sessions
// El admin cierra todas las sesiones de un profesional (ej. antes de eliminarlo).
router.post('/staff/:profesionalId/revoke-sessions', identifyRequester, requireSession, requireNegocioAdmin, staffAdminRateLimit, async (req, res) => {
  const { profesionalId } = req.params;
  try {
    const userSnap = await db.collection('usuarios').doc(profesionalId).get();
    const u = userSnap.exists ? userSnap.data() : null;
    if (!u || u.rol !== 'barber' || u.negocioId !== req.negocioId) {
      return res.status(404).json({ error: 'Profesional no encontrado.' });
    }
    const cerradas = await revokeAllSessions(profesionalId, 'admin');
    return res.status(200).json({ ok: true, cerradas });
  } catch (err) {
    logger.error('[staff] revoke-sessions:', err.message);
    return res.status(500).json({ error: 'Error interno.' });
  }
});

export default router;
