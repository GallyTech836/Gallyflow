// Pruebas del conector de Claude (POST /mcp): clave, protocolo MCP y
// creación de solicitudes de registro pendientes.
// Ejecutar:  cd backend && npm test

import { test, describe, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeDb, FieldValue } from './helpers/fakeFirestore.js';
import { createFakeRouter, runRoute } from './helpers/fakeExpress.js';

const db = createFakeDb();
const router = createFakeRouter();
const pasa = (req, res, next) => next();

mock.module('../config/firebase.js', { namedExports: { db } });
mock.module('firebase-admin/firestore', { namedExports: { FieldValue } });
mock.module('firebase-admin/auth', { namedExports: { getAuth: () => ({}) } });
mock.module('express', { namedExports: { Router: () => router } });
mock.module('express-rate-limit', { defaultExport: () => pasa });
const avisos = [];
mock.module('../services/notificationService.js', {
  namedExports: { sendSupportAlert: async (a) => { avisos.push(a); return { sent: 1, total: 1 }; } },
});

const KEY = 'k'.repeat(40);
process.env.NEXUS_MCP_KEY = KEY;
const { claveValida } = await import('../routes/mcp.routes.js');

const DIAS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const data = (over = {}) => ({
  negocio: { name: 'Barbería Prueba', businessType: 'barberia', ownerName: 'Ana Prueba', phone: '70000000', city: 'Santa Cruz', ownerEmail: 'dueno@ejemplo.com' },
  businessSettings: { schedule: DIAS.map((day, i) => ({ day, status: i < 6 ? 'Disponible' : 'Cerrado', start: '09:00', end: '19:00' })), minAdvanceMinutes: 30 },
  sucursales: [{ tempId: 'b1', name: 'Central', address: 'Av. Siempre Viva 1' }],
  servicios: [{ tempId: 't1', name: 'Corte', price: 40, duration: 30, availableDays: DIAS }],
  profesionales: [{ tempId: 'p1', firstName: 'Luis', lastName: 'Pérez', branch: 'Central', services: [{ serviceId: 't1' }] }],
  ...over,
});

let n = 0;
const rpc = (method, params, key = KEY) => runRoute(router, 'POST', '/mcp', {
  body: { jsonrpc: '2.0', id: ++n, method, params }, headers: { 'x-api-key': key },
});
const llamar = (name, args) => rpc('tools/call', { name, arguments: args });
const solicitudes = () => db._all ? db._all('solicitudesRegistro') : null;

beforeEach(() => db._clear());

describe('clave', () => {
  test('sin clave o con clave incorrecta → 401', async () => {
    assert.equal((await rpc('tools/list', {}, '')).status, 401);
    assert.equal((await rpc('tools/list', {}, 'x'.repeat(40))).status, 401);
  });
  test('sin NEXUS_MCP_KEY en el servidor → 503', async () => {
    delete process.env.NEXUS_MCP_KEY;
    assert.equal((await rpc('tools/list', {})).status, 503);
    process.env.NEXUS_MCP_KEY = KEY;
  });
  test('claveValida', () => {
    assert.equal(claveValida(KEY, KEY), true);
    assert.equal(claveValida('', KEY), false);
    assert.equal(claveValida(KEY, ''), false);
  });
});

describe('protocolo', () => {
  test('initialize responde la versión pedida y la capacidad de herramientas', async () => {
    const r = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.result.protocolVersion, '2025-06-18');
    assert.ok(r.body.result.capabilities.tools);
  });
  test('versión desconocida → la más nueva soportada', async () => {
    const r = await rpc('initialize', { protocolVersion: '1999-01-01' });
    assert.equal(r.body.result.protocolVersion, '2025-11-25');
  });
  test('notificación → 202', async () => {
    const r = await runRoute(router, 'POST', '/mcp', { body: { jsonrpc: '2.0', method: 'notifications/initialized' }, headers: { 'x-api-key': KEY } });
    assert.equal(r.status, 202);
  });
  test('tools/list tiene las 3 herramientas', async () => {
    const r = await rpc('tools/list', {});
    assert.deepEqual(r.body.result.tools.map((t) => t.name), ['opciones_registro', 'validar_solicitud_registro', 'crear_solicitud_registro']);
  });
  test('método o herramienta desconocidos → error JSON-RPC', async () => {
    assert.equal((await rpc('resources/list', {})).body.error.code, -32601);
    assert.equal((await llamar('borrar_todo', {})).body.error.code, -32602);
  });
});

describe('herramientas', () => {
  test('opciones_registro no ofrece restaurante', async () => {
    const r = await llamar('opciones_registro', {});
    const op = JSON.parse(r.body.result.content[0].text);
    assert.ok(op.tiposDeNegocio.some((t) => t.key === 'barberia'));
    assert.ok(!op.tiposDeNegocio.some((t) => t.key === 'restaurante'));
  });
  test('validar no escribe nada y devuelve el resumen', async () => {
    const r = await llamar('validar_solicitud_registro', { data: data() });
    assert.equal(r.body.result.isError, undefined);
    assert.match(r.body.result.content[0].text, /Barbería Prueba/);
    assert.match(r.body.result.content[0].text, /Luis Pérez · Central · Corte/);
    assert.equal(db._get?.('solicitudesRegistro') ?? undefined, undefined);
  });
  test('validar con errores → isError con la lista', async () => {
    const r = await llamar('validar_solicitud_registro', { data: data({ servicios: [] }) });
    assert.equal(r.body.result.isError, true);
    assert.match(r.body.result.content[0].text, /al menos un servicio/);
  });
  test('crear guarda una solicitud pendiente marcada como del conector', async () => {
    const r = await llamar('crear_solicitud_registro', { data: data() });
    assert.equal(r.body.result.isError, undefined, r.body.result.content[0].text);
    const id = r.body.result.content[0].text.match(/ID (\S+)\)/)[1];
    const doc = (await db.collection('solicitudesRegistro').doc(id).get()).data();
    assert.equal(doc.status, 'pendiente');
    assert.equal(doc.negocioId, null);
    assert.equal(doc.origin.userAgent, 'Claude (conector MCP)');
    assert.equal(doc.data.negocio.name, 'Barbería Prueba');
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(avisos.at(-1), { tipo: 'NUEVA_SOLICITUD_REGISTRO', data: { negocio: 'Barbería Prueba' }, open: { page: 'solicitudes' } });
  });
  test('crear con datos inválidos no guarda nada ni avisa', async () => {
    const antes = avisos.length;
    const r = await llamar('crear_solicitud_registro', { data: data({ negocio: { name: 'X' } }) });
    assert.equal(r.body.result.isError, true);
    const snap = await db.collection('solicitudesRegistro').get();
    assert.equal(snap.docs.length, 0);
    assert.equal(avisos.length, antes);
  });
});
