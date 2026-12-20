import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { STAFF_APP_URL } from '../config/app.js';
import notificationsRoutes from '../routes/notifications.routes.js';
import superadminRoutes from '../routes/superadmin.routes.js';
import appointmentsRoutes from '../routes/appointments.routes.js';
import assistantRoutes from '../routes/assistant.routes.js';
import whatsappWebhookRoutes from '../routes/whatsappWebhook.routes.js';
import { logger } from '../utils/logger.js';
import financeRoutes from '../routes/finance.routes.js';
import staffRoutes from '../routes/staff.routes.js';
import sessionRoutes from '../routes/session.routes.js';
import whatsappConnectionRoutes from '../routes/whatsappConnection.routes.js';
import negocioResourcesRoutes from '../routes/negocioResources.routes.js';
import cashRoutes from '../routes/cash.routes.js';
import metasRoutes from '../routes/metas.routes.js';
import finanzasRoutes from '../routes/finanzas.routes.js';
import anticiposRoutes from '../routes/anticipos.routes.js';
import serviciosRegistradosRoutes from '../routes/serviciosRegistrados.routes.js';
import subscriptionNoticeRoutes from '../routes/subscriptionNotice.routes.js';
import registroRoutes from '../routes/registro.routes.js';
import metricasRoutes from '../routes/metricas.routes.js';
import { modoAhorroMiddleware } from '../utils/modoAhorro.js';
import mcpRoutes from '../routes/mcp.routes.js';


const app = express();
app.set('trust proxy', 1);

const allowedOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',').map((o) => o.trim()).filter(Boolean);
// Nexus Staff en su propio dominio: siempre permitido.
if (!allowedOrigins.includes(STAFF_APP_URL)) allowedOrigins.push(STAFF_APP_URL);

// Un solo middleware de CORS que decide según la ruta: /api/superadmin
// queda abierto a propósito (el dominio de StackBlitz cambia seguido, y
// esa ruta ya se protege con Firebase Auth + verificación de correo
// dentro del propio endpoint, no depende de CORS para su seguridad real).
// El resto de rutas sigue con la lista blanca estricta de siempre.
app.use(cors((req, callback) => {
  if (req.path.startsWith('/api/superadmin')) {
    return callback(null, { origin: true });
  }
  const origin = req.header('Origin');
  if (!origin || allowedOrigins.includes(origin)) {
    return callback(null, { origin: true });
  }
  logger.warn('[cors] Origen rechazado:', origin);
  return callback(null, { origin: false });
}));

// rawBody: lo necesita el webhook de WhatsApp para validar la firma de Meta.
app.use(express.json({
  verify: (req, res, buf) => { req.rawBody = buf; },
}));

app.use(modoAhorroMiddleware);
app.use('/api/superadmin', superadminRoutes);
app.use('/api', notificationsRoutes);
app.use('/api', appointmentsRoutes);
app.use('/api', assistantRoutes);
app.use('/api', whatsappWebhookRoutes);
app.use('/api', financeRoutes);
app.use('/api', staffRoutes);
app.use('/api', sessionRoutes);
app.use('/api', whatsappConnectionRoutes);
app.use('/api', negocioResourcesRoutes);
app.use('/api', cashRoutes);
app.use('/api', metasRoutes);
app.use('/api', finanzasRoutes);
app.use('/api', anticiposRoutes);
app.use('/api', serviciosRegistradosRoutes);
app.use('/api', subscriptionNoticeRoutes);
app.use('/api', registroRoutes);
app.use('/api', metricasRoutes);
// Conector de Claude (MCP): POST /mcp con cabecera x-api-key.
app.use(mcpRoutes);


app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok', service: 'gallyflow-backend' });
});

// Ruta raíz: identificación rápida del servicio al abrir la URL directo
// desde el navegador (ej. para confirmar que el deploy de Railway está activo).
app.get('/', (req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'GallyFlow API',
    version: '1.0.0',
  });
});

app.use((req, res) => {
  res.status(404).json({ error: 'Ruta no encontrada.' });
});

app.use((err, req, res, next) => {
  logger.error('[app] Error no controlado:', err.message);
  const status = err.status || err.statusCode || 500;
  res.status(status).json({ error: status < 500 ? 'Solicitud inválida.' : 'Error interno.' });
});

export default app;