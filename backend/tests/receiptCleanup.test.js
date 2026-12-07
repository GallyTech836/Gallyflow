// Comprobantes de anticipo: se borran de Cloudinary 30 días después de la cita.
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

const R = await import('../services/media/receiptCleanup.js');
const S = await import('../services/anticipos/anticipoService.js');

const N = 'negocios/neg';
const URL1 = 'https://res.cloudinary.com/yr91yhlf/image/upload/v1733500000/abc123.jpg';
const DIA = 24 * 3600 * 1000;

function seed() {
  db._clear();
  db._set(N, { slug: 'neg', businessSettings: { anticipos: { enabled: true, mode: 'fixed', value: 50, minutes: 5, verifyMinutes: 120, method: 'QR', qrImage: 'https://x/qr.png' } } });
  db._set(`${N}/citas/c1`, {
    date: new Date(Date.now() + DIA).toISOString().slice(0, 10), time: '10:00', status: 'pending', clientPhone: '59170000000',
    deposit: { amount: 50, method: 'QR', status: 'awaiting', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600e3).toISOString() },
  });
}

function fakeCloudinary(calls) {
  return async (url, opts) => { calls.push({ url, body: String(opts.body) }); return { ok: true, json: async () => ({ result: 'ok' }) }; };
}

describe('receiptCleanup', () => {
  beforeEach(() => {
    seed();
    process.env.CLOUDINARY_API_KEY = 'k';
    process.env.CLOUDINARY_API_SECRET = 's';
  });

  test('public_id desde el enlace', () => {
    assert.deepEqual(R.publicIdFromUrl(URL1), { publicId: 'abc123', resourceType: 'image' });
    assert.deepEqual(R.publicIdFromUrl('https://res.cloudinary.com/x/raw/upload/v1/f/doc.pdf'), { publicId: 'f/doc.pdf', resourceType: 'raw' });
    assert.equal(R.publicIdFromUrl('https://otro.com/a.jpg'), null);
  });

  test('30 días después de la cita (o de hoy si la cita ya pasó)', () => {
    const now = Date.parse('2026-12-06T12:00:00Z');
    assert.equal(R.deleteAfterFor('2026-12-10', now), '2027-01-09T23:59:59.000Z');
    assert.equal(R.deleteAfterFor('2026-11-01', now), '2027-01-05T12:00:00.000Z');
  });

  test('reportPaid con comprobante lo programa para borrarse', async () => {
    await S.reportPaid('neg', 'c1', { receipt: { url: URL1, type: 'image', publicId: 'abc123', resourceType: 'image' } });
    const [e] = db._list('receiptCleanup');
    assert.equal(e.publicId, 'abc123');
    assert.equal(e.citaId, 'c1');
  });

  test('el barrido borra solo los vencidos y lo marca en la cita', async () => {
    await S.reportPaid('neg', 'c1', { receipt: { url: URL1, type: 'image', publicId: 'abc123', resourceType: 'image' } });
    db._set('_meta/receiptCleanup', { backfillDone: true });
    const calls = [];
    assert.equal(await R.sweepReceipts({ nowMs: Date.now(), fetchImpl: fakeCloudinary(calls) }), 0);
    assert.equal(calls.length, 0);
    const borrados = await R.sweepReceipts({ nowMs: Date.now() + 40 * DIA, fetchImpl: fakeCloudinary(calls) });
    assert.equal(borrados, 1);
    assert.match(calls[0].url, /\/image\/destroy$/);
    assert.match(calls[0].body, /public_id=abc123/);
    assert.match(calls[0].body, /signature=/);
    const d = db._get(`${N}/citas/c1`).deposit;
    assert.equal(d.receiptUrl, undefined);
    assert.ok(d.receiptDeletedAt);
    assert.equal(db._list('receiptCleanup').length, 0);
  });

  test('comprobantes anteriores al cambio se registran una sola vez', async () => {
    const cita = db._get(`${N}/citas/c1`);
    db._set(`${N}/citas/c1`, { ...cita, deposit: { ...cita.deposit, receiptUrl: URL1, receiptAt: new Date().toISOString() } });
    assert.equal(await R.backfillOnce(), 1);
    assert.equal(db._list('receiptCleanup')[0].publicId, 'abc123');
    assert.equal(await R.backfillOnce(), 0);
  });

  test('sin credenciales no borra nada', async () => {
    delete process.env.CLOUDINARY_API_KEY;
    await S.reportPaid('neg', 'c1', { receipt: { url: URL1, type: 'image', publicId: 'abc123' } });
    const calls = [];
    assert.equal(await R.sweepReceipts({ nowMs: Date.now() + 40 * DIA, fetchImpl: fakeCloudinary(calls) }), 0);
    assert.equal(calls.length, 0);
    assert.equal(db._list('receiptCleanup').length, 1);
  });
});
