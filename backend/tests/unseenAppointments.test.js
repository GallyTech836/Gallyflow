// Contador de reservas nuevas sin ver (src/shared/unseenAppointments/unseenModel.js)
// y datos de la cita en el push (para quitar el aviso de la bandeja).
// Ejecutar:  cd backend && npm test

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeUnseen, markDatesSeen, parseMarks, queryCutoff, arrivedAt, localDateStr, emptyMarks,
} from '../../src/shared/unseenAppointments/unseenModel.js';

const T0 = '2026-12-04T10:00:00.000Z';
const hoy = '2026-12-04';
const cita = (over) => ({ id: 'c1', date: '2026-12-05', status: 'confirmed', createdAt: '2026-12-04T12:00:00.000Z', bookedBy: 'client', professionalId: 'p1', ...over });
const adminCuenta = (c) => c.bookedBy !== 'admin';

describe('modelo', () => {
  test('cuenta la reserva nueva de otro, no la propia ni la vieja', () => {
    const marks = emptyMarks(T0);
    const r = computeUnseen([
      cita({ id: 'a' }),
      cita({ id: 'b', bookedBy: 'admin' }),
      cita({ id: 'c', createdAt: '2026-12-03T00:00:00.000Z' }),
    ], marks, { today: hoy, isCountable: adminCuenta });
    assert.equal(r.total, 1);
    assert.deepEqual(r.ids, ['a']);
    assert.deepEqual(r.byDate, { '2026-12-05': 1 });
  });

  test('canceladas y días pasados no cuentan', () => {
    const r = computeUnseen([
      cita({ id: 'a', status: 'cancelled' }),
      cita({ id: 'b', status: 'Cancelada' }),
      cita({ id: 'c', date: '2026-12-03' }),
    ], emptyMarks(T0), { today: hoy });
    assert.equal(r.total, 0);
  });

  test('ver el día baja el contador solo de ese día', () => {
    const citas = [cita({ id: 'a' }), cita({ id: 'b', date: '2026-12-07' })];
    let marks = emptyMarks(T0);
    marks = markDatesSeen(marks, ['2026-12-05'], '2026-12-04T13:00:00.000Z', hoy);
    const r = computeUnseen(citas, marks, { today: hoy });
    assert.deepEqual(r.ids, ['b']);
    // Llega otra para el día ya visto: vuelve a contar.
    const r2 = computeUnseen([...citas, cita({ id: 'd', createdAt: '2026-12-04T14:00:00.000Z' })], marks, { today: hoy });
    assert.deepEqual(r2.ids.sort(), ['b', 'd']);
  });

  test('Pendiente asignada después cuenta desde la asignación', () => {
    const c = cita({ createdAt: '2026-12-04T11:00:00.000Z', pendingAssignedAt: '2026-12-04T15:00:00.000Z' });
    assert.equal(arrivedAt(c), '2026-12-04T15:00:00.000Z');
    const marks = markDatesSeen(emptyMarks(T0), ['2026-12-05'], '2026-12-04T13:00:00.000Z', hoy);
    assert.equal(computeUnseen([c], marks, { today: hoy }).total, 1);
  });

  test('marcas: olvida días pasados y tolera datos dañados', () => {
    const m = markDatesSeen({ baseline: T0, days: { '2026-12-01': T0, '2026-12-06': T0 } }, ['2026-12-02'], T0, hoy);
    assert.deepEqual(Object.keys(m.days), ['2026-12-06']);
    assert.deepEqual(parseMarks('{roto', T0), emptyMarks(T0));
    assert.deepEqual(parseMarks(null, T0), emptyMarks(T0));
  });

  test('ventana de búsqueda: baseline o 21 días atrás', () => {
    const now = new Date('2026-12-04T10:00:00.000Z');
    assert.equal(queryCutoff(emptyMarks('2026-12-01T00:00:00.000Z'), now), '2026-12-01T00:00:00.000Z');
    assert.equal(queryCutoff(emptyMarks('2026-01-01T00:00:00.000Z'), now), '2026-11-13T10:00:00.000Z');
  });

  test('fecha local, no UTC', () => {
    assert.equal(localDateStr(new Date(2026, 11, 4, 23, 30)), '2026-12-04');
  });
});
