// Entregas de insumos (cuánto le dura a cada profesional) y comisión por venta
// de productos. Ejecutar: npm test

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as m from '../src/admin/inventory/inventoryModel.js';
import * as back from '../backend/services/cash/productCommissionModel.js';

describe('duración de las entregas', () => {
  test('primera entrega: sin muestra todavía', () => {
    const { stats, previous } = m.nextDeliveryStats(null, { date: '2026-12-01', qty: 1 });
    assert.equal(previous, null);
    assert.deepEqual(stats, { lastDate: '2026-12-01', lastQty: 1, deliveries: 1, samples: 0, sumDaysPerUnit: 0 });
    assert.equal(m.avgDaysPerUnit(stats), null);
  });

  test('la segunda entrega mide los días de la anterior, repartidos por unidad', () => {
    const a = m.nextDeliveryStats(null, { date: '2026-12-01', qty: 2 }).stats;
    const { stats, previous } = m.nextDeliveryStats(a, { date: '2026-12-21', qty: 1 });
    assert.deepEqual(previous, { date: '2026-12-01', qty: 2, days: 20 });
    assert.equal(m.avgDaysPerUnit(stats), 10); // 20 días / 2 unidades
    const c = m.nextDeliveryStats(stats, { date: '2026-12-27', qty: 1 }).stats;
    assert.equal(m.avgDaysPerUnit(c), 8); // (10 + 6) / 2
  });

  test('una entrega con fecha anterior a la última no rompe el promedio', () => {
    const a = m.nextDeliveryStats(null, { date: '2026-12-10', qty: 1 }).stats;
    const { stats, previous } = m.nextDeliveryStats(a, { date: '2026-12-05', qty: 1 });
    assert.equal(previous.days, null);
    assert.equal(stats.lastDate, '2026-12-10');
    assert.equal(stats.samples, 0);
    assert.equal(stats.deliveries, 2);
  });

  test('monto sugerido: costo × cantidad, o precio si no hay costo', () => {
    assert.equal(m.suggestedCharge({ cost: 12.5, price: 30 }, 2), 25);
    assert.equal(m.suggestedCharge({ cost: null, price: 30 }, 1), 30);
  });
});

describe('comisión por venta de productos', () => {
  const cera = {
    id: 'cera',
    commission: { enabled: true, type: '%', value: 10, overrides: { p2: { type: 'Bs', value: 3 }, p3: { type: '%', value: 0 } } },
  };

  test('regla general, excepción por profesional y 0 para no cobrar', () => {
    assert.equal(m.lineCommission(cera, 'p1', { price: 50, qty: 2 }), 10); // 10% de 100
    assert.equal(m.lineCommission(cera, 'p2', { price: 50, qty: 2 }), 6); // 3 Bs × 2
    assert.equal(m.lineCommission(cera, 'p3', { price: 50, qty: 2 }), 0);
    assert.equal(m.lineCommission(cera, null, { price: 50, qty: 2 }), 0);
    assert.equal(m.lineCommission({ commission: { ...cera.commission, enabled: false } }, 'p1', { price: 50, qty: 2 }), 0);
  });

  test('la venta guarda la comisión de cada línea y el total', () => {
    const rows = [{ productId: 'cera', qty: 1, price: 50 }, { productId: 'cera', qty: 1, price: 50 }];
    const byId = { cera: { ...cera, name: 'Cera', price: 50 } };
    const { items, total, commissionTotal } = m.buildSaleItems(rows, byId, 'p1');
    assert.equal(items.length, 1);
    assert.equal(items[0].commission, 10);
    assert.equal(total, 100);
    assert.equal(commissionTotal, 10);
    assert.equal('commission' in m.buildSaleItems(rows, byId).items[0], false);
  });

  test('cleanCommission descarta excepciones vacías y limita el %', () => {
    const c = m.cleanCommission({ enabled: true, type: '%', value: 150, overrides: { p1: { type: 'Bs', value: '' }, p2: { type: 'Bs', value: '4' } } });
    assert.equal(c.value, 100);
    assert.deepEqual(c.overrides, { p2: { type: 'Bs', value: 4 } });
  });
});

describe('frontend y backend calculan igual lo pendiente de una entrega', () => {
  test('chargeRemaining', () => {
    for (const mov of [
      { type: 'entrega', chargeAmount: 20, chargeDeducted: 5 },
      { type: 'entrega', chargeAmount: 20, chargeDeducted: 20, chargePaid: true },
      { type: 'entrega', chargeAmount: 0, chargePaid: true },
      { type: 'salida', chargeAmount: 20 },
    ]) {
      assert.equal(m.chargeRemaining(mov), back.chargeRemaining(mov));
    }
  });
});
