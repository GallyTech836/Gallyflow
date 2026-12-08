// Pruebas de las comisiones por venta de productos y de los insumos
// entregados que se descuentan de las comisiones al pagarlas.
// Ejecutar:  cd backend && npm test

import { test, describe, before, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeDb, FieldValue } from './helpers/fakeFirestore.js';
import { createFakeRouter, runRoute } from './helpers/fakeExpress.js';

const db = createFakeDb();
const router = createFakeRouter();
const pasa = (req, res, next) => next();

mock.module('../config/firebase.js', { namedExports: { db } });
mock.module('firebase-admin/firestore', { namedExports: { FieldValue } });
mock.module('express', { namedExports: { Router: () => router } });
mock.module('../middlewares/auth.middleware.js', { namedExports: { identifyRequester: pasa } });
mock.module('../middlewares/session.middleware.js', { namedExports: { requireSession: pasa } });
mock.module('../middlewares/rateLimit.middleware.js', { namedExports: { financePinRateLimit: pasa } });
mock.module('../services/capabilities/capabilityService.js', { namedExports: { requireCapability: () => pasa } });

await import('../routes/cash.routes.js');
const P = await import('../services/cash/productCommissionModel.js');

const ADMIN = { verified: true, rol: 'admin', uid: 'uidA', email: 'dueno@negocio.bo' };
const call = (method, path, body = {}, actor = ADMIN, query = {}) => runRoute(router, method, path, { actor, body, query });
const N = 'negocios/negP';
const pagar = (body) => call('POST', '/cash/commission-payments', { method: 'Transferencia', ...body });

let n = 0;
function venta(data) {
  const id = `v${++n}`;
  db._set(`${N}/ventas/${id}`, {
    date: '2026-03-10', status: 'paid', sellerId: 'p1', sellerName: 'Matías', branchKey: 's1',
    items: [{ productId: 'cera', name: 'Cera', qty: 1, price: 50, subtotal: 50, commission: 5 }],
    total: 50, commissionTotal: 5, commissionPaid: false, ...data,
  });
  return id;
}
function entrega(data) {
  const id = `e${++n}`;
  db._set(`${N}/movimientosInventario/${id}`, {
    type: 'entrega', productId: 'cera', productName: 'Cera', qty: -1, professionalId: 'p1', professionalName: 'Matías',
    date: '2026-03-01', chargeAmount: 20, chargeDeducted: 0, chargePaid: false, chargeDeductions: [], ...data,
  });
  return id;
}
function cita(data) {
  const id = `c${++n}`;
  db._set(`${N}/citas/${id}`, {
    status: 'completed', date: '2026-03-10', time: '10:00', clientName: 'Cliente', branch: 'Central',
    serviceId: 'corte', serviceName: 'Corte', professionalId: 'p1', barberId: 'p1', price: 50, ...data,
  });
  return id;
}

before(() => {
  db._set('negocios/negP', { adminUid: 'uidA', plan: 'profesional', businessSettings: { paymentMethods: ['Efectivo', 'Transferencia'], chargeSupplyDeliveries: true } });
  db._set(`${N}/sucursales/s1`, { name: 'Central' });
  db._set(`${N}/servicios/corte`, { name: 'Corte', price: 50 });
  const svc = [{ serviceId: 'corte', commissionEnabled: true, type: '%', value: 50 }];
  for (const [id, name] of [['p1', 'Matías'], ['p2', 'Sofía'], ['p3', 'Junior'], ['p4', 'Leo']]) {
    db._set(`${N}/profesionales/${id}`, { name, branch: 'Central', services: svc });
    db._set(`usuarios/${id}`, { rol: 'barber', negocioId: 'negP' });
  }
});

describe('modelo puro', () => {
  test('solo cuentan ventas pagadas, del vendedor, en el periodo y sin pagar', () => {
    const r = { barberId: 'p1', startDate: '2026-03-01', endDate: '2026-03-31' };
    const base = { sellerId: 'p1', status: 'paid', commissionTotal: 5, date: '2026-03-05' };
    assert.equal(P.isPayableSale(base, r), true);
    assert.equal(P.isPayableSale({ ...base, status: 'pending' }, r), false);
    assert.equal(P.isPayableSale({ ...base, status: 'void' }, r), false);
    assert.equal(P.isPayableSale({ ...base, sellerId: 'p2' }, r), false);
    assert.equal(P.isPayableSale({ ...base, commissionPaid: true }, r), false);
    assert.equal(P.isPayableSale({ ...base, date: '2026-04-01' }, r), false);
  });

  test('el descuento nunca deja el pago en negativo y lo que falta queda pendiente', () => {
    const charges = [
      { id: 'a', type: 'entrega', chargeAmount: 20, chargeDeducted: 0 },
      { id: 'b', type: 'entrega', chargeAmount: 30, chargeDeducted: 0 },
    ];
    const r = P.planDeductions(charges, 35);
    assert.equal(r.deducted, 35);
    assert.deepEqual(r.items.map((i) => [i.id, i.amount, i.paidOff]), [['a', 20, true], ['b', 15, false]]);
    assert.equal(P.chargeRemaining({ type: 'entrega', chargeAmount: 30, chargeDeducted: 15 }), 15);
    assert.equal(P.chargeRemaining({ type: 'entrega', chargeAmount: 30, chargeWaived: true, chargePaid: true }), 0);
  });
});

describe('pago de comisiones con productos e insumos', () => {
  test('suma servicios y productos, descuenta insumos y marca todo como pagado', async () => {
    const c = cita({ professionalId: 'p1', barberId: 'p1' }); // 25 de comisión
    const v = venta({ commissionTotal: 5 });
    const ventaPendiente = venta({ status: 'pending', commissionTotal: 8 });
    const ventaAjena = venta({ sellerId: 'p2', commissionTotal: 9 });
    const e = entrega({ chargeAmount: 12 });

    const r = await pagar({ barberId: 'p1', startDate: '2026-03-10', endDate: '2026-03-10' });
    assert.equal(r.status, 200);
    assert.equal(r.body.grossAmount, 30);
    assert.equal(r.body.deductedAmount, 12);
    assert.equal(r.body.monto, 18);
    assert.deepEqual(r.body.ventaIds, [v]);
    assert.deepEqual(r.body.citaIds, [c]);

    assert.equal(db._get(`${N}/ventas/${v}`).commissionPaid, true);
    assert.notEqual(db._get(`${N}/ventas/${ventaPendiente}`).commissionPaid, true);
    assert.notEqual(db._get(`${N}/ventas/${ventaAjena}`).commissionPaid, true);
    const mov = db._get(`${N}/movimientosInventario/${e}`);
    assert.equal(mov.chargePaid, true);
    assert.equal(mov.chargeDeducted, 12);
    const pago = db._get(`${N}/commissionPayments/${r.body.paymentId}`);
    assert.equal(pago.amount, 18);
    assert.equal(pago.deductions[0].productName, 'Cera');

    // No se paga dos veces.
    assert.equal((await pagar({ barberId: 'p1', startDate: '2026-03-10', endDate: '2026-03-10' })).status, 409);
  });

  test('si los insumos superan la comisión, se paga 0 y el resto queda para el próximo pago', async () => {
    venta({ sellerId: 'p2', date: '2026-03-12', commissionTotal: 10 });
    const e = entrega({ professionalId: 'p2', date: '2026-03-02', chargeAmount: 25 });
    const r = await pagar({ barberId: 'p2', startDate: '2026-03-12', endDate: '2026-03-12', method: 'Efectivo' });
    assert.equal(r.status, 200);
    assert.equal(r.body.monto, 0);
    assert.equal(r.body.isCash, false); // sin salida de caja por 0
    assert.equal(db._list(`${N}/cajaMovimientos`).filter((m) => m.commissionPaymentId === r.body.paymentId).length, 0);
    const mov = db._get(`${N}/movimientosInventario/${e}`);
    assert.equal(mov.chargeDeducted, 10);
    assert.equal(mov.chargePaid, false);

    venta({ sellerId: 'p2', date: '2026-03-13', commissionTotal: 40 });
    const r2 = await pagar({ barberId: 'p2', startDate: '2026-03-13', endDate: '2026-03-13' });
    assert.equal(r2.body.deductedAmount, 15);
    assert.equal(r2.body.monto, 25);
    assert.equal(db._get(`${N}/movimientosInventario/${e}`).chargePaid, true);
  });

  test('una entrega posterior al periodo no se descuenta todavía', async () => {
    venta({ sellerId: 'p3', date: '2026-03-14', commissionTotal: 10 });
    const e = entrega({ professionalId: 'p3', date: '2026-03-20', chargeAmount: 5 });
    const r = await pagar({ barberId: 'p3', startDate: '2026-03-14', endDate: '2026-03-14' });
    assert.equal(r.body.monto, 10);
    assert.equal(db._get(`${N}/movimientosInventario/${e}`).chargePaid, false);
  });

  test('con el cobro de insumos apagado no se descuenta nada', async () => {
    db._set('negocios/negP', { adminUid: 'uidA', plan: 'profesional', businessSettings: { paymentMethods: ['Efectivo', 'Transferencia'], chargeSupplyDeliveries: false } });
    venta({ sellerId: 'p4', date: '2026-03-15', commissionTotal: 10 });
    const e = entrega({ professionalId: 'p4', date: '2026-03-01', chargeAmount: 5 });
    const r = await pagar({ barberId: 'p4', startDate: '2026-03-15', endDate: '2026-03-15' });
    assert.equal(r.body.monto, 10);
    assert.equal(r.body.deductedAmount, 0);
    assert.equal(db._get(`${N}/movimientosInventario/${e}`).chargePaid, false);
    db._set('negocios/negP', { adminUid: 'uidA', plan: 'profesional', businessSettings: { paymentMethods: ['Efectivo', 'Transferencia'], chargeSupplyDeliveries: true } });
  });
});

describe('lo que ve el profesional', () => {
  const P1 = { verified: true, rol: 'barber', uid: 'p1', negocioId: 'negP' };
  test('ve sus ventas con comisión y los insumos por descontar, no los de otros', async () => {
    venta({ sellerId: 'p1', date: '2026-05-02', commissionTotal: 7 });
    venta({ sellerId: 'p2', date: '2026-05-02', commissionTotal: 9 });
    entrega({ professionalId: 'p1', date: '2026-05-01', chargeAmount: 4 });
    entrega({ professionalId: 'p1', date: '2026-05-01', chargeAmount: 0, chargePaid: true });
    const r = await call('GET', '/staff/product-commissions', {}, P1, { startDate: '2026-05-01', endDate: '2026-05-31' });
    assert.equal(r.status, 200);
    assert.equal(r.body.sales.length, 1);
    assert.equal(r.body.productsPending, 7);
    assert.equal(r.body.pendingDeductions.length, 1);
    assert.equal(r.body.pendingDeductionsTotal, 4);
    // No expone a quién se le vendió ni el historial de entregas.
    assert.equal('clientName' in r.body.sales[0], false);
    assert.equal('daysSincePrevious' in r.body.pendingDeductions[0], false);
  });

  test('periodo inválido', async () => {
    const r = await call('GET', '/staff/product-commissions', {}, P1, { startDate: '2026-05-31', endDate: '2026-05-01' });
    assert.equal(r.status, 400);
  });
});
