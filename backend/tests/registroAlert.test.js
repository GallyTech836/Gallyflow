// Aviso push a soporte cuando llega una solicitud del formulario público.
// Ejecutar:  cd backend && npm test

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const enviados = [];
mock.module('../services/notificationService.js', {
  namedExports: { sendSupportAlert: async (aviso) => { enviados.push(aviso); return { sent: 1, total: 1 }; } },
});

const { avisarNuevaSolicitud } = await import('../services/registro/registroAlert.js');
const { buildMessage } = await import('../services/notificationTemplates.js');
const esperar = () => new Promise((r) => setTimeout(r, 20));

test('manda el aviso con el nombre del negocio', async () => {
  avisarNuevaSolicitud({ negocio: { name: '  Barbería Los Pinos ' } });
  await esperar();
  assert.deepEqual(enviados.at(-1), { tipo: 'NUEVA_SOLICITUD_REGISTRO', data: { negocio: 'Barbería Los Pinos' } });
});

test('sin datos no rompe', async () => {
  assert.doesNotThrow(() => avisarNuevaSolicitud(undefined));
  await esperar();
  assert.equal(enviados.at(-1).data.negocio, null);
});

test('texto de la notificación', () => {
  const m = buildMessage('NUEVA_SOLICITUD_REGISTRO', { negocio: 'Barbería Los Pinos' });
  assert.equal(m.titulo, '🆕 Nueva solicitud en Nexus');
  assert.match(m.cuerpo, /^Barbería Los Pinos envió su solicitud para acceder a Nexus/);
  assert.match(buildMessage('NUEVA_SOLICITUD_REGISTRO', {}).cuerpo, /^Un negocio envió/);
});
