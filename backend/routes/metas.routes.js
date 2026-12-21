// metas.routes.js — Metas y bonos (capacidad `metasBonos`).
//
//   GET  /api/staff/meta              el profesional: su meta, avance y bonos por cobrar
//   GET  /api/metas/equipo?fresh=1    el admin: avance de todo el equipo y bonos por pagar
//   POST /api/metas/bonos/:id/pay     el admin paga un bono ({ method, branchId? })
//   POST /api/metas/avisos            avisa a los profesionales su meta nueva o cambiada
//
// La configuración de la meta vive en profesionales/{id}.meta (la guarda el
// Admin). El negocio y el profesional salen siempre del token.

import { Router } from 'express';
import { identifyRequester } from '../middlewares/auth.middleware.js';
import { requireSession } from '../middlewares/session.middleware.js';
import { requireNegocioAdmin } from '../middlewares/negocioAdmin.middleware.js';
import { requireStaffMember } from '../middlewares/staffMember.middleware.js';
import { requireCapability } from '../services/capabilities/capabilityService.js';
import { getStaffMeta, getTeamMetas, olvidarMetas, avisarMetas, MetaError } from '../services/metas/metaService.js';
import { registerBonusPayment, CashError } from '../services/cash/cashService.js';
import { logger } from '../utils/logger.js';

const router = Router();
const admin = [identifyRequester, requireSession, requireNegocioAdmin];

function handle(fn) {
  return async (req, res) => {
    try {
      res.status(200).json(await fn(req));
    } catch (err) {
      if (err instanceof MetaError || err instanceof CashError) return res.status(err.status).json({ error: err.message, code: err.code });
      logger.error('[metas]', req.method, req.path, err.message);
      res.status(500).json({ error: 'Error interno.' });
    }
  };
}

function requireCommissionsPermission(req, res, next) {
  if (req.professional?.permissions?.viewCommissions === false) {
    return res.status(403).json({ error: 'No tienes permiso para ver comisiones.', code: 'NO_PERMISSION' });
  }
  next();
}

router.get('/staff/meta', identifyRequester, requireSession, requireStaffMember, requireCommissionsPermission,
  requireCapability('metasBonos'), handle((req) => getStaffMeta(req.negocioId, req.professional)));

router.get('/metas/equipo', ...admin, requireCapability('metasBonos'),
  handle((req) => getTeamMetas(req.negocioId, { fresh: req.query?.fresh === '1' })));

// Después de guardar metas: aviso a cada profesional ({ changes: [{ professionalId, kind }] }).
router.post('/metas/avisos', ...admin, requireCapability('metasBonos'),
  handle((req) => avisarMetas(req.negocioId, req.body?.changes)));

router.post('/metas/bonos/:id/pay', ...admin, requireCapability('comisiones'), handle(async (req) => {
  const r = await registerBonusPayment(req.negocioId, {
    bonoId: req.params.id,
    method: req.body?.method,
    branchId: req.body?.branchId || null,
    actor: req.actor,
  });
  olvidarMetas(req.negocioId);
  return r;
}));

export default router;
