// Metas y bonos: avance, bono ganado (y quitado si se anula una cita), cobro
// del profesional con el bono incluido y pago del bono desde el Admin.
// Ejecutar:  cd backend && npm test

import { test, describe, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeDb, FieldValue } from './helpers/fakeFirestore.js';
import { createFakeRouter, runRoute } from './helpers/fakeExpress.js';

const db = createFakeDb();
const router = createFakeRouter();
const pasa = (req, res, next) => next();
const avisos = [];

mock.module('../config/firebase.js', { namedExports: { db } });
mock.module('firebase-admin/firestore', { namedExports: { FieldValue } });
mock.module('express', { namedExports: { Router: () => router } });
mock.module('../middlewares/auth.middleware.js', { namedExports: { identifyRequester: pasa } });
mock.module('../middlewares/session.middleware.js', { namedExports: { requireSession: pasa } });
mock.module('../middlewares/rateLimit.middleware.js', { namedExports: { financePinRateLimit: pasa } });
mock.module('../services/capabilities/capabilityService.js', { namedExports: { requireCapability: () => pasa } });
mock.module('../services/notificationService.js', {
  namedExports: { sendNotification: async (n) => { avisos.push(n); return {}; }, sendSupportAlert: async () => ({}) },
});

await import('../routes/cash.routes.js');
await import('../routes/metas.routes.js');
const M = await import('../services/metas/metaModel.js');
const { olvidarMetas } = await import('../services/metas/metaService.js');

const N = 'negocios/negM';
const ADMIN = { verified: true, rol: 'admin', uid: 'uidA', email: 'dueno@negocio.bo' };
const BARBER = (uid) => ({ verified: true, rol: 'barber', uid, negocioId: 'negM' });
const call = (method, path, { body = {}, actor = ADMIN, query = {} } = {}) => runRoute(router, method, path, { actor, body, query });
const hoy = M.todayIn();

let n = 0;
function cita(data = {}) {
  const id = `c${++n}`;
  db._set(`${N}/citas/${id}`, {
    status: 'completed', date: hoy, time: '10:00', clientName: 'Cliente', branch: 'Central',
    services: [{ serviceId: 'corte', serviceName: 'Corte', price: 50 }], price: 50,
    professionalId: 'p1', barberId: 'p1', ...data,
  });
  return id;
}
const meta = (proId, m) => db._set(`${N}/profesionales/${proId}`, { ...db._get(`${N}/profesionales/${proId}`), meta: m });

before(() => {
  db._set(N, { adminUid: 'uidA', businessSettings: { paymentMethods: ['Efectivo', 'Transferencia'] } });
  db._set(`${N}/sucursales/s1`, { name: 'Central' });
  db._set(`${N}/servicios/corte`, { name: 'Corte', price: 50 });
  db._set(`${N}/servicios/barba`, { name: 'Barba', price: 30 });
  const svc = [{ serviceId: 'corte', commissionEnabled: true, type: '%', value: 50 }, { serviceId: 'barba', commissionEnabled: true, type: '%', value: 50 }];
  for (const [id, name] of [['p1', 'Matías'], ['p2', 'Sofía']]) {
    db._set(`${N}/profesionales/${id}`, { name, branch: 'Central', services: svc });
    db._set(`usuarios/${id}`, { rol: 'barber', negocioId: 'negM' });
  }
});
beforeEach(() => { avisos.length = 0; olvidarMetas('negM'); });

describe('modelo', () => {
  test('periodos: mes y semana de lunes a domingo', () => {
    assert.deepEqual(M.periodFor('mes', '2026-12-17'), { key: 'mes-2026-12', start: '2026-12-01', end: '2026-12-31', label: 'diciembre', daysLeft: 14 });
    const s = M.periodFor('semana', '2026-12-17');
    assert.equal(s.start, '2026-12-14');
    assert.equal(s.end, '2026-12-20');
    assert.equal(s.key, 'semana-2026-12-14');
    assert.equal(M.periodFor('mes', '2026-02-10').end, '2026-02-28');
  });

  test('duración: fin de la meta y vigencia', () => {
    assert.equal(M.untilFor('mes', 1, '2026-12-21'), '2026-12-31');
    assert.equal(M.untilFor('mes', 2, '2026-12-21'), '2027-01-31');
    assert.equal(M.untilFor('mes', 3, '2026-12-21'), '2027-02-28');
    assert.equal(M.untilFor('semana', 1, '2026-12-21'), '2026-12-27');
    assert.equal(M.untilFor('semana', 2, '2026-12-21'), '2027-01-03');
    const m = M.normalizeMeta({ target: 10, durationPeriods: 2, untilDate: '2027-01-31' });
    assert.equal(m.durationPeriods, 2);
    assert.equal(M.metaVigente(m, '2027-01-31'), true);
    assert.equal(M.metaVigente(m, '2027-02-01'), false);
    assert.equal(M.metaVigente(M.normalizeMeta({ target: 10 }), '2099-01-01'), true);
    assert.equal(M.fechaCortaMeta('2027-01-31'), '31 ene');
    const conBono = M.normalizeMeta({ type: 'clientes', target: 10, bonus: 5, durationPeriods: 2, untilDate: '2027-01-31' });
    assert.equal(M.describeMeta(conBono, M.periodFor('mes', '2026-12-21')).nueva.cuerpo, 'Atiende 10 clientes cada mes hasta el 31 ene y gana un bono de Bs 5.');
  });

  test('normaliza la configuración', () => {
    assert.equal(M.normalizeMeta(null), null);
    assert.equal(M.normalizeMeta({ enabled: false, target: 10 }), null);
    assert.equal(M.normalizeMeta({ target: 0 }), null);
    assert.deepEqual(M.normalizeMeta({ target: '200', bonus: '100' }), { enabled: true, type: 'servicios', period: 'mes', target: 200, bonus: 100, serviceIds: [], durationPeriods: null, untilDate: null });
  });

  test('cuenta cada servicio de citas finalizadas del profesional; monto y filtro de servicios', () => {
    const p = M.periodFor('mes', '2026-12-17');
    const citas = [
      { status: 'completed', date: '2026-12-02', professionalId: 'p1', price: 70, services: [{ serviceId: 'corte', price: 50 }, { serviceId: 'barba', price: 30 }] },
      { status: 'completed', date: '2026-12-03', barberId: 'p1', serviceId: 'corte', price: 50 },
      { status: 'cancelled', date: '2026-12-03', professionalId: 'p1', serviceId: 'corte', price: 50 },
      { status: 'completed', date: '2026-12-03', professionalId: 'p2', serviceId: 'corte', price: 50 },
      { status: 'completed', date: '2026-11-30', professionalId: 'p1', serviceId: 'corte', price: 50 },
    ];
    const s = M.computeProgress(citas, M.normalizeMeta({ target: 4 }), 'p1', p);
    assert.equal(s.count, 3);
    assert.equal(s.value, 3);
    assert.equal(s.pct, 75);
    assert.equal(s.met, false);
    const m = M.computeProgress(citas, M.normalizeMeta({ type: 'monto', target: 120 }), 'p1', p);
    assert.equal(m.amount, 120); // 70 cobrado (con promo) + 50
    assert.equal(m.met, true);
    const clientes = M.computeProgress(citas, M.normalizeMeta({ type: 'clientes', target: 2 }), 'p1', p);
    assert.equal(clientes.value, 2); // "Corte + Barba" cuenta 1
    assert.equal(clientes.met, true);
    assert.equal(M.formatMetaValue({ type: 'clientes' }, 2), '2 clientes');
    const clientesBarba = M.computeProgress(citas, M.normalizeMeta({ type: 'clientes', target: 5, serviceIds: ['barba'] }), 'p1', p);
    assert.equal(clientesBarba.value, 1);
    const soloCortes = M.computeProgress(citas, M.normalizeMeta({ target: 2, serviceIds: ['corte'] }), 'p1', p);
    assert.equal(soloCortes.count, 2);
    assert.equal(soloCortes.met, true);
  });
});

describe('avisos de meta', () => {
  test('textos: nueva (con y sin bono, solo algunos servicios, semanal) y cambio', () => {
    const mes = M.periodFor('mes', '2026-12-21');
    const sem = M.periodFor('semana', '2026-12-21');
    const t = (raw, p = mes, nombres = []) => M.describeMeta(M.normalizeMeta(raw), p, nombres);
    assert.deepEqual(t({ type: 'clientes', target: 250, bonus: 100 }).nueva,
      { titulo: '🎯 Nueva meta de diciembre', cuerpo: 'Atiende 250 clientes este mes y gana un bono de Bs 100.' });
    assert.equal(t({ type: 'servicios', target: 250, bonus: 100 }).nueva.cuerpo, 'Realiza 250 servicios este mes y gana un bono de Bs 100.');
    assert.equal(t({ type: 'servicios', target: 100, bonus: 100, serviceIds: ['corte'] }, mes, ['Corte']).nueva.cuerpo,
      'Realiza 100 servicios de Corte este mes y gana un bono de Bs 100.');
    assert.equal(t({ type: 'monto', target: 5000, bonus: 100 }).nueva.cuerpo, 'Factura Bs 5.000 este mes y gana un bono de Bs 100.');
    assert.equal(t({ type: 'clientes', target: 40, bonus: 50, period: 'semana' }, sem).nueva.cuerpo, 'Atiende 40 clientes esta semana y gana un bono de Bs 50.');
    assert.equal(t({ type: 'clientes', target: 40, bonus: 50, period: 'semana' }, sem).nueva.titulo, '🎯 Nueva meta para la semana del 21 dic');
    assert.equal(t({ type: 'clientes', target: 250 }).nueva.cuerpo, 'Tu meta de diciembre: atender 250 clientes.');
    assert.deepEqual(t({ type: 'clientes', target: 200, bonus: 120 }).cambio,
      { titulo: '🎯 Tu meta cambió', cuerpo: 'Ahora: atiende 200 clientes este mes · bono Bs 120.' });
  });

  test('plantillas de push', async () => {
    const { buildMessage } = await import('../services/notificationTemplates.js');
    assert.deepEqual(buildMessage('META_CUMPLIDA_PRO', { periodLabel: 'diciembre', amount: 100 }),
      { titulo: '🎉 ¡Cumpliste tu meta de diciembre!', cuerpo: 'Tienes Bs 100 de bono por cobrar.' });
    assert.equal(buildMessage('META_CUMPLIDA', { professionalName: 'Matías', periodLabel: 'diciembre', amount: 100 }).cuerpo,
      'Matías cumplió la meta de diciembre: bono de Bs 100.');
    assert.equal(buildMessage('META_NUEVA', { titulo: 'T', cuerpo: 'C' }).cuerpo, 'C');
  });

  test('POST /metas/avisos: solo al profesional, con la meta guardada; sin meta no avisa', async () => {
    meta('p2', { enabled: true, type: 'servicios', period: 'mes', target: 10, bonus: 20, serviceIds: ['corte'] });
    const r = await call('POST', '/metas/avisos', { body: { changes: [{ professionalId: 'p2', kind: 'nueva' }, { professionalId: 'nadie', kind: 'nueva' }, { professionalId: 'p2', kind: 'otro' }] } });
    assert.equal(r.status, 200);
    assert.equal(r.body.sent, 1);
    assert.equal(avisos.length, 1);
    assert.equal(avisos[0].tipo, 'META_NUEVA');
    assert.equal(avisos[0].targetProfessionalId, 'p2');
    assert.equal(avisos[0].onlyTargetProfessional, true);
    assert.match(avisos[0].data.cuerpo, /Realiza 10 servicios de Corte este mes y gana un bono de Bs 20\./);
    meta('p2', { enabled: false });
  });
});

describe('profesional', () => {
  test('sin meta: no hay avance', async () => {
    const r = await call('GET', '/staff/meta', { actor: BARBER('p2') });
    assert.equal(r.status, 200);
    assert.equal(r.body.meta, null);
    assert.equal(r.body.pendingBonusesTotal, 0);
  });

  test('meta con duración vencida: no cuenta', async () => {
    meta('p2', { enabled: true, type: 'clientes', period: 'mes', target: 1, bonus: 5, durationPeriods: 1, untilDate: '2020-01-31' });
    const r = await call('GET', '/staff/meta', { actor: BARBER('p2') });
    assert.equal(r.body.meta, null);
    const e = await call('GET', '/metas/equipo', { query: { fresh: '1' } });
    assert.equal(e.body.items.some((i) => i.professionalId === 'p2'), false);
    meta('p2', { enabled: false });
  });

  test('avance, bono al llegar (un solo aviso) y bono quitado si se anula una cita', async () => {
    meta('p1', { enabled: true, type: 'servicios', period: 'mes', target: 3, bonus: 40 });
    cita(); cita();
    let r = await call('GET', '/staff/meta', { actor: BARBER('p1') });
    assert.equal(r.body.progress.value, 2);
    assert.equal(r.body.progress.met, false);
    assert.equal(r.body.bonus, null);

    const tercera = cita();
    olvidarMetas('negM');
    r = await call('GET', '/staff/meta', { actor: BARBER('p1') });
    assert.equal(r.body.progress.met, true);
    assert.equal(r.body.bonus.amount, 40);
    assert.equal(r.body.pendingBonusesTotal, 40);
    // Dos avisos: al profesional (su texto) y a los admins.
    assert.equal(avisos.length, 2);
    const alPro = avisos.find((a) => a.tipo === 'META_CUMPLIDA_PRO');
    assert.equal(alPro.targetProfessionalId, 'p1');
    assert.equal(alPro.onlyTargetProfessional, true);
    assert.equal(alPro.openTab, 'comisiones');
    assert.deepEqual(avisos.find((a) => a.tipo === 'META_CUMPLIDA').targetProfessionalIds, []);

    olvidarMetas('negM');
    await call('GET', '/staff/meta', { actor: BARBER('p1') });
    assert.equal(avisos.length, 2); // no se repite

    db._set(`${N}/citas/${tercera}`, { ...db._get(`${N}/citas/${tercera}`), status: 'cancelled' });
    olvidarMetas('negM');
    r = await call('GET', '/staff/meta', { actor: BARBER('p1') });
    assert.equal(r.body.progress.met, false);
    assert.equal(r.body.bonus, null);
    assert.equal(db._list(`${N}/bonosMeta`).length, 0);
    cita(); // vuelve a llegar
  });

  test('«Cobrar todo» incluye el bono y lo marca pagado', async () => {
    olvidarMetas('negM');
    const antes = await call('GET', '/staff/meta', { actor: BARBER('p1') });
    assert.equal(antes.body.pendingBonusesTotal, 40);
    const r = await call('POST', '/staff/commission-payments', { actor: BARBER('p1'), body: { startDate: hoy, endDate: hoy, method: 'Transferencia' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.bonusAmount, 40);
    assert.equal(r.body.servicesAmount, 75); // 3 cortes al 50%
    assert.equal(r.body.monto, 115);
    const despues = await call('GET', '/staff/meta', { actor: BARBER('p1') });
    assert.equal(despues.body.bonus.paid, true);
    assert.equal(despues.body.pendingBonusesTotal, 0);
    // Pagado: aunque se anule una cita, el bono queda.
    const [c] = db._list(`${N}/citas`).filter((x) => x.status === 'completed' && x.professionalId === 'p1');
    db._set(`${N}/citas/${c.id}`, { ...c, status: 'cancelled' });
    olvidarMetas('negM');
    const r2 = await call('GET', '/staff/meta', { actor: BARBER('p1') });
    assert.equal(r2.body.bonus.paid, true);
  });
});

describe('admin', () => {
  test('avance del equipo y pago de un bono (una sola vez, en efectivo sale de la caja)', async () => {
    meta('p2', { enabled: true, type: 'monto', period: 'semana', target: 100, bonus: 25 });
    cita({ professionalId: 'p2', barberId: 'p2' });
    cita({ professionalId: 'p2', barberId: 'p2' });
    const r = await call('GET', '/metas/equipo', { query: { fresh: '1' } });
    assert.equal(r.status, 200);
    const sofia = r.body.items.find((i) => i.professionalId === 'p2');
    assert.equal(sofia.progress.value, 100);
    assert.equal(sofia.progress.met, true);
    assert.equal(sofia.progressText, 'Bs 100 de Bs 100');
    const pend = r.body.pendingBonuses.find((b) => b.professionalId === 'p2');
    assert.equal(pend.amount, 25);

    const pago = await call('POST', `/metas/bonos/${pend.id}/pay`, { body: { method: 'Efectivo' } });
    assert.equal(pago.status, 200);
    assert.equal(pago.body.monto, 25);
    assert.equal(pago.body.isCash, true);
    const movs = db._list(`${N}/cajaMovimientos`);
    assert.ok(movs.some((m) => m.amount === 25 && /Bono meta Sofía/.test(m.reason)));
    const pagos = db._list(`${N}/commissionPayments`).filter((p) => p.kind === 'bono');
    assert.equal(pagos.length, 1);

    const otra = await call('POST', `/metas/bonos/${pend.id}/pay`, { body: { method: 'Efectivo' } });
    assert.equal(otra.status, 409);

    const r2 = await call('GET', '/metas/equipo', { query: { fresh: '1' } });
    assert.equal(r2.body.pendingBonuses.some((b) => b.professionalId === 'p2'), false);
  });
});
