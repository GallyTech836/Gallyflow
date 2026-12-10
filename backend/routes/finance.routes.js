import { Router } from 'express';
import { identifyRequester } from '../middlewares/auth.middleware.js';
import { financePinRateLimit } from '../middlewares/rateLimit.middleware.js';
import { logger } from '../utils/logger.js';
import { requireSession } from '../middlewares/session.middleware.js';
import { hashPin, verifyPin } from '../services/finance/pin.js';
import { getPinHash, setPinHash } from '../services/finance/pinStore.js';
import { createSessionToken } from '../services/finance/financeSession.js';
import { requireAuth, requireFinanceSession } from '../middlewares/financeAuth.middleware.js';
import { requireCapability } from '../services/capabilities/capabilityService.js';
import { getFinanceSummary, getFinanceOverview, getComisionesPorProfesional, getDetalleComisionesBarbero } from '../services/finance/financeData.js';
import { CashError, registerCommissionPayment } from '../services/cash/cashService.js';
import { movGen } from '../services/cash/movCache.js';

const router = Router();

router.use('/finance', identifyRequester, requireSession);

// Capacidades (validadas en servidor): la sección Analítica usa también
// el detalle/pago de comisiones, por eso esas rutas aceptan cualquiera de
// las dos capacidades.
const requireAnaliticas = requireCapability('analiticas');
const requireComisiones = requireCapability('comisiones', 'analiticas');

// Analítica pide el resumen cada vez que se abre o cambia de período, y cada
// pedido recorre todas las citas completadas del rango. Se guarda la respuesta
// 2 min. La guardada deja de valer antes si:
//  - se paga una comisión (todo pago pasa por limpiaMovs y sube movGen), o
//  - cambian las citas completadas que ve el Admin: el front manda `v`, una
//    firma de esas citas, y forma parte de la clave.
const MEMO_MS = 2 * 60 * 1000;
const memo = new Map();
async function memoizado(req, fn) {
  const k = `${req.negocioId}|${req.path}|${JSON.stringify(req.query || {})}`;
  const gen = movGen(req.negocioId);
  const hit = memo.get(k);
  if (hit && hit.gen === gen && Date.now() - hit.at < MEMO_MS) return hit.data;
  const data = await fn();
  if (gen === movGen(req.negocioId)) {
    memo.set(k, { at: Date.now(), gen, data });
    if (memo.size > 500) memo.delete(memo.keys().next().value);
  }
  return data;
}

// set-pin y verify-pin no exigen 'analiticas': el mismo PIN desbloquea
// otros módulos (Barberos, Servicios...) en planes sin Analítica. Los datos
// financieros siguen pidiendo la capacidad en sus propias rutas.
router.post('/finance/set-pin', requireAuth, async (req, res) => {
  const { pin } = req.body || {};
  if (!pin || String(pin).length < 4) {
    return res.status(400).json({ error: 'El PIN debe tener al menos 4 dígitos.' });
  }
  try {
    // Solo se puede CREAR el PIN. Si ya existe, no se cambia desde aquí
    // (si no, cualquiera con la sesión abierta podría reemplazarlo):
    // se restablece desde Super Admin.
    if (await getPinHash(req.negocioId)) {
      return res.status(409).json({ code: 'PIN_EXISTS', error: 'Ya hay un PIN. Para cambiarlo, pide a soporte de Nexus que lo restablezca.' });
    }
    await setPinHash(req.negocioId, await hashPin(pin));
    return res.status(200).json({ ok: true });
  } catch (err) {
    logger.error('[finance] set-pin:', err.message);
    return res.status(500).json({ error: 'Error interno.' });
  }
});

router.post('/finance/verify-pin', requireAuth, financePinRateLimit, async (req, res) => {
  try {
    const { pin } = req.body || {};
    const financePinHash = await getPinHash(req.negocioId);
    if (!financePinHash) return res.status(409).json({ error: 'Todavía no configuraste un PIN financiero.' });
    const valido = await verifyPin(pin, financePinHash);
    if (!valido) return res.status(401).json({ error: 'PIN incorrecto.' });
    const sessionToken = createSessionToken(req.negocioId);
    return res.status(200).json({ sessionToken, expiresInMinutes: 15 });
  } catch (err) {
    logger.error('[finance] verify-pin:', err.message);
    return res.status(503).json({ error: 'No se pudo verificar el PIN. Intenta más tarde.' });
  }
});

router.get('/finance/summary', requireAuth, requireAnaliticas, requireFinanceSession, async (req, res) => {
  try {
    const { startDate, endDate, branch } = req.query;
    const data = await memoizado(req, () => getFinanceSummary(req.negocioId, { startDate, endDate, branch }));
    res.status(200).json(data);
  } catch (err) {
    logger.error('[finance]', err.message); res.status(500).json({ error: 'Error interno.' });
  }
});

router.get('/finance/overview', requireAuth, requireAnaliticas, requireFinanceSession, async (req, res) => {
  try {
    const { startDate, endDate, branch } = req.query;
    const data = await memoizado(req, () => getFinanceOverview(req.negocioId, { startDate, endDate, branch }));
    res.status(200).json(data);
  } catch (err) {
    logger.error('[finance]', err.message); res.status(500).json({ error: 'Error interno.' });
  }
});

router.get('/finance/commissions', requireAuth, requireComisiones, requireFinanceSession, async (req, res) => {
  try {
    const { startDate, endDate, branch } = req.query;
    const data = await memoizado(req, () => getComisionesPorProfesional(req.negocioId, { startDate, endDate, branch }));
    res.status(200).json(data);
  } catch (err) {
    logger.error('[finance]', err.message); res.status(500).json({ error: 'Error interno.' });
  }
});

router.get('/finance/commissions/:barberId', requireAuth, requireComisiones, requireFinanceSession, async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const data = await memoizado(req, () => getDetalleComisionesBarbero(req.negocioId, req.params.barberId, { startDate, endDate }));
    res.status(200).json(data);
  } catch (err) {
    logger.error('[finance]', err.message); res.status(500).json({ error: 'Error interno.' });
  }
});

// Mismo pago que /cash/commission-payments (transacción, método de pago y
// salida de caja si es efectivo). Se mantiene esta ruta para Analítica.
router.post('/finance/commissions/:barberId/pay', requireAuth, requireComisiones, requireFinanceSession, async (req, res) => {
  if (req.actor?.rol === 'barber') return res.status(401).json({ error: 'No autenticado.' });
  try {
    const { startDate, endDate, method, branchId } = req.body || {};
    const data = await registerCommissionPayment(req.negocioId, {
      barberId: req.params.barberId, startDate, endDate, method, branchId, actor: req.actor,
    });
    res.status(200).json(data);
  } catch (err) {
    if (err instanceof CashError) return res.status(err.status).json({ error: err.message, code: err.code });
    logger.error('[finance]', err.message); res.status(500).json({ error: 'Error interno.' });
  }
});

export default router;