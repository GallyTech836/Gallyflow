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
  assert.deepEqual(enviados.at(-1), { tipo: 'NUEVA_SOLICITUD_REGISTRO', data: { negocio: 'Barbería Los Pinos' }, open: { page: 'solicitudes' } });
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

test('el push abre Super Admin en la sección indicada', async () => {
  // Módulo real (no el mock de arriba): se carga con otro query para evitar el mock.
  const { createFakeDb, FieldValue } = await import('./helpers/fakeFirestore.js');
  mock.module('../config/firebase.js', { namedExports: { db: createFakeDb() } });
  mock.module('firebase-admin/firestore', { namedExports: { FieldValue } });
  const { supportAlertUrl, APP_URLS } = await import('../services/notificationService.js?real');
  delete process.env.SUPERADMIN_APP_URL;
  assert.equal(supportAlertUrl({ page: 'solicitudes' }), APP_URLS.admin);
  process.env.SUPERADMIN_APP_URL = 'https://control.ejemplo.app/';
  assert.equal(supportAlertUrl({ page: 'solicitudes' }), 'https://control.ejemplo.app/?page=solicitudes');
  assert.equal(supportAlertUrl({ page: 'negocios', negocio: 'suprahairstudio' }), 'https://control.ejemplo.app/?page=negocios&negocio=suprahairstudio');
  assert.equal(supportAlertUrl(), 'https://control.ejemplo.app/');
  delete process.env.SUPERADMIN_APP_URL;
});

test('los avisos de citas llevan el ID para quitarlos de la bandeja', async () => {
  const { citaPushData } = await import('../services/notificationService.js?real');
  assert.deepEqual(citaPushData('RESERVA_CREADA_CLIENTE', { citaId: 'abc', date: '2026-12-05', clientName: 'Ana' }),
    { nx: 'cita', tipo: 'RESERVA_CREADA_CLIENTE', citaId: 'abc', date: '2026-12-05' });
  assert.deepEqual(citaPushData('RESERVA_PENDIENTE', {}), { nx: 'cita', tipo: 'RESERVA_PENDIENTE' });
  assert.equal(citaPushData('NUEVA_SOLICITUD_REGISTRO', { citaId: 'x' }), null);
});
