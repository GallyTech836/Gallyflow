import app from './app.js';
import { logger } from '../utils/logger.js';
import { startReminderScheduler } from '../services/reminders/reminderScheduler.js';
import { startAnticipoSweeper } from '../services/anticipos/anticipoService.js';
import { startReceiptCleanup } from '../services/media/receiptCleanup.js';
import { maybeRunLegacyPasswordMigration } from '../services/staff/legacyPasswordMigration.js';
import { startInboxSweeper } from '../services/whatsapp/inboundQueue.js';
import { startDeletionSweeper } from '../services/negocios/deleteNegocio.js';
import { modoAhorro } from '../utils/modoAhorro.js';
import { startMedidorLecturas } from '../utils/medidorLecturas.js';

// Antes que todo lo demás, para contar también lo que lee el arranque.
startMedidorLecturas();

const PORT = process.env.PORT || 3000;

// Un error async sin manejar se registra en vez de tumbar el servidor.
process.on('unhandledRejection', (err) => {
  logger.error('[server] Promesa sin manejar:', err?.message || err);
});

app.listen(PORT, () => {
  logger.info(`GallyFlow backend escuchando en el puerto ${PORT}`);
  const ahorro = modoAhorro();
  if (ahorro) logger.warn('[server] MODO AHORRO activo: sin recordatorios ni limpiezas; Finanzas y resumen de caja pausados.');
  if (!ahorro) startReminderScheduler();
  // Anticipos por QR: cancela y avisa apenas vence el tiempo para pagar.
  startAnticipoSweeper();
  if (!ahorro) startReceiptCleanup();
  // Solo si existe MIGRATE_LEGACY_PASSWORDS en Railway (dry / apply).
  maybeRunLegacyPasswordMigration();
  // Cola de WhatsApp: retoma mensajes pendientes (reinicio, otra instancia).
  startInboxSweeper();
  // Negocios con borrado programado desde Super Admin: revisa cada hora.
  if (!ahorro) startDeletionSweeper();
});