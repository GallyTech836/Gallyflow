// mcp.routes.js
//
// Conector personalizado de Claude (servidor MCP remoto).
//
//   POST /mcp   (JSON-RPC 2.0)   cabecera  x-api-key: <NEXUS_MCP_KEY>
//
// Solo crea solicitudes de registro PENDIENTES (las mismas del formulario
// público). No aprueba ni crea negocios. Si NEXUS_MCP_KEY no está definida
// en Railway, el conector queda apagado.

import crypto from 'node:crypto';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { logger } from '../utils/logger.js';
import { createMcpServer } from '../services/mcp/mcpServer.js';
import { saveSolicitud, RegistroError } from '../services/registro/registroService.js';
import { avisarNuevaSolicitud } from '../services/registro/registroAlert.js';
import { sanitizeRegistro, DAY_NAMES, DURATIONS, DURATION_MIN, DURATION_MAX, LIMITS, DEFAULT_PAYMENT_METHODS } from '../services/registro/registroModel.js';
import { BUSINESS_TYPES } from '../services/businessProfiles/businessProfileModel.js';

const router = Router();

const mcpRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Demasiadas solicitudes. Intenta en unos minutos.' } },
});

const sha = (v) => crypto.createHash('sha256').update(String(v)).digest();

/** Compara la clave en tiempo constante. */
export function claveValida(recibida, esperada) {
  if (!esperada || !recibida) return false;
  return crypto.timingSafeEqual(sha(recibida), sha(esperada));
}

function requireMcpKey(req, res, next) {
  const esperada = process.env.NEXUS_MCP_KEY;
  if (!esperada || esperada.length < 32) {
    return res.status(503).json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Conector desactivado.' } });
  }
  if (!claveValida(req.get('x-api-key'), esperada)) {
    logger.warn('[mcp] Clave inválida.');
    return res.status(401).json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'No autorizado.' } });
  }
  return next();
}

const server = createMcpServer({
  sanitizeRegistro,
  // Igual que el formulario: guarda y avisa por push a soporte.
  saveSolicitud: async (data, meta) => {
    const result = await saveSolicitud(data, meta);
    avisarNuevaSolicitud(data);
    return result;
  },
  RegistroError,
  logger,
  opciones: {
    tiposDeNegocio: BUSINESS_TYPES.filter((t) => t.key !== 'restaurante'),
    dias: DAY_NAMES,
    duracionesMinutos: { sugeridas: DURATIONS, minimo: DURATION_MIN, maximo: DURATION_MAX },
    metodosPagoPorDefecto: DEFAULT_PAYMENT_METHODS,
    limites: LIMITS,
    notas: [
      'Logo, portada y fotos solo aceptan URLs de res.cloudinary.com; sin eso se dejan vacías.',
      'branch del profesional = nombre exacto de una sucursal.',
      'services[].serviceId del profesional = tempId de un servicio.',
      'Comisión por defecto: 40 %, desactivada.',
    ],
  },
});

router.post('/mcp', mcpRateLimit, requireMcpKey, async (req, res) => {
  try {
    const out = await server.handleBody(req.body);
    if (!out) return res.sendStatus(202);
    return res.status(200).json(out);
  } catch (err) {
    logger.error('[mcp] Error no controlado:', err.message);
    return res.status(500).json({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Error interno.' } });
  }
});

// Sin stream SSE ni sesiones: el cliente usa solo POST.
router.get('/mcp', (req, res) => res.set('Allow', 'POST').status(405).json({ error: 'Usa POST.' }));
router.delete('/mcp', (req, res) => res.set('Allow', 'POST').status(405).json({ error: 'Sin sesiones.' }));

export default router;
