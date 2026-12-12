// Categorías de servicios (salón de belleza) en el asistente: reservar y
// «Servicios y precios». Firestore en memoria, sin red.
//
// Ejecutar:  cd backend && npm test

import { test, describe, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeDb, FieldValue } from './helpers/fakeFirestore.js';

const db = createFakeDb();

mock.module('../config/firebase.js', { namedExports: { db } });
mock.module('firebase-admin/firestore', { namedExports: { FieldValue } });
mock.module('../services/notificationService.js', {
  namedExports: { sendNotification: async () => ({}), sendDirectNotification: async () => ({}), getRecipients: async () => [] },
});
mock.module('../services/capabilities/capabilityService.js', {
  namedExports: {
    getNegocioAccess: async () => ({ capabilities: { asistenteWhatsapp: { enabled: true } } }),
    checkCapability: async () => ({ allowed: true }),
    DENY_MESSAGES: {},
    invalidateNegocioAccess: () => {},
    incrementUsage: async () => {},
    incrementRejected: async () => {},
    currentPeriod: () => 'test',
    getUsage: async () => ({}),
    requireCapability: () => (req, res, next) => next(),
  },
});

const { assistantEngine } = await import('../services/assistantEngine/engine.js');
const { invalidateBusinessContext } = await import('../services/appointments/businessContext.js');
const info = await import('../services/assistantEngine/infoNegocio.js');

const DIAS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const allDay = DIAS.map((day) => ({ day, status: 'Disponible', start: '00:00', end: '23:59' }));

let seq = 0;
let neg;
let phone;
const N = () => `negocios/${neg}`;

// `servicios`: [{ id, name, price?, duration? }]. Un profesional hace todos.
function seed(servicios, negocio = {}) {
  db._clear();
  neg = `cat${++seq}`;
  phone = `5917300${String(seq).padStart(4, '0')}`;
  invalidateBusinessContext?.(neg);
  db._set(N(), { slug: neg, heroConfig: { businessName: 'Salón Test' }, ...negocio });
  servicios.forEach((s, i) => {
    const { id, ...data } = s;
    db._set(`${N()}/servicios/${id}`, { order: i + 1, ...data });
  });
  db._set(`${N()}/profesionales/ana`, {
    name: 'Ana', active: true, availability: allDay, services: servicios.map((s) => ({ serviceId: s.id })),
  });
}


const CATS = [{ id: 'cortes', name: 'Cortes' }, { id: 'color', name: 'Color' }];
const SALON = { businessType: 'salon', businessSettings: { serviceCategories: CATS } };
const SERVICIOS = [
  { id: 'c1', name: 'Corte dama', price: 70, duration: 45, categoryId: 'cortes' },
  { id: 'c2', name: 'Flequillo', price: 30, duration: 15, categoryId: 'cortes' },
  { id: 't1', name: 'Tinte raíz', price: 120, duration: 90, categoryId: 'color' },
  { id: 't2', name: 'Mechas', price: 250, duration: 180, categoryId: 'color' },
  { id: 'x1', name: 'Lavado', price: 20, duration: 15 },
];
const say = (message) => assistantEngine({ negocioId: neg, phone, message });
const filas = (r) => r.interactive?.action?.sections?.[0]?.rows || [];
const ids = (r) => filas(r).map((x) => x.id.replace(/^[a-z_]+\|(?=info_|svc:|cat:|\d|mas)/, ''));

describe('Reservar en un salón con categorías', () => {
  test('primero las categorías (con «Otros»), después los servicios de la elegida', async () => {
    seed(SERVICIOS, SALON);
    await say('hola');
    const cats = await say('1');
    assert.deepEqual(ids(cats), ['cat:cortes', 'cat:color', 'cat:__otros']);
    assert.equal(cats.interactive.action.button, 'Ver servicios');
    assert.match(cats.interactive.body.text, /Elige una categoría/);
    const color = await say(filas(cats)[1].id);
    assert.deepEqual(ids(color), ['svc:t1', 'svc:t2', 'cat:volver']);
    const elegido = await say(filas(color)[1].id);
    assert.deepEqual(elegido.conversation.selectedServices.map((s) => s.serviceId), ['t2']);
  });

  test('«Ver otras categorías» vuelve a la lista', async () => {
    seed(SERVICIOS, SALON);
    await say('hola');
    await say('1');
    await say('choosing_service|cat:cortes');
    const r = await say('choosing_service|cat:volver');
    assert.deepEqual(ids(r), ['cat:cortes', 'cat:color', 'cat:__otros']);
    assert.equal(r.conversation.serviceCategory, null);
  });

  test('escrito: número de categoría, luego número dentro de ella; y nombre de categoría', async () => {
    seed(SERVICIOS, SALON);
    await say('hola');
    await say('1');
    const color = await say('2');
    assert.deepEqual(ids(color).slice(0, 2), ['svc:t1', 'svc:t2']);
    const r = await say('1');
    assert.deepEqual(r.conversation.selectedServices.map((s) => s.serviceId), ['t1']);

    seed(SERVICIOS, SALON);
    await say('hola');
    await say('1');
    const cortes = await say('cortes');
    assert.deepEqual(ids(cortes).slice(0, 2), ['svc:c1', 'svc:c2']);
  });

  test('un servicio escrito por nombre se encuentra aunque no se haya abierto su categoría', async () => {
    seed(SERVICIOS, SALON);
    await say('hola');
    await say('1');
    const r = await say('mechas');
    assert.deepEqual(r.conversation.selectedServices.map((s) => s.serviceId), ['t2']);
  });

  test('sin categorías o con otro tipo de negocio: la lista de siempre', async () => {
    seed(SERVICIOS, { businessType: 'salon' });
    await say('hola');
    assert.deepEqual(ids(await say('1')).slice(0, 2), ['svc:c1', 'svc:c2']);

    seed(SERVICIOS, { businessType: 'barberia', businessSettings: { serviceCategories: CATS } });
    await say('hola');
    assert.deepEqual(ids(await say('1')).slice(0, 2), ['svc:c1', 'svc:c2']);
  });
});

describe('«Servicios y precios» de un salón', () => {
  test('categorías primero, luego sus servicios con «Ver otras categorías»', async () => {
    seed(SERVICIOS, SALON);
    await say('hola');
    const cats = await say('welcome|info_servicios');
    assert.deepEqual(ids(cats), ['info_cat|cortes|0', 'info_cat|color|0', 'info_cat|__otros|0', 'info_ubicacion', '2']);
    const color = await say(filas(cats)[1].id);
    assert.deepEqual(ids(color), ['info_svc|t1', 'info_svc|t2', 'info_servicios', 'info_ubicacion', '2']);
    const agendar = await say(filas(color)[0].id);
    assert.deepEqual(agendar.conversation.selectedServices.map((s) => s.serviceId), ['t1']);
  });
});
