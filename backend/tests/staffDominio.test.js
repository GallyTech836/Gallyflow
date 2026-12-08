// Nexus Staff en su propio dominio: dispositivos "staff:", envío con la app de
// OneSignal correcta, enlaces y pase de sesión desde la app vieja.
// Ejecutar:  cd backend && npm test

import { test, describe, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeDb, FieldValue } from './helpers/fakeFirestore.js';

const db = createFakeDb();
const sesionesActivas = new Set();
mock.module('../config/firebase.js', { namedExports: { db } });
mock.module('firebase-admin/firestore', { namedExports: { FieldValue } });
mock.module('../services/session/sessionService.js', {
  namedExports: {
    validateSession: async (sid, uid) => (sesionesActivas.has(`${sid}:${uid}`) ? { ok: true } : { ok: false, code: 'SESSION_REVOKED' }),
  },
});

process.env.ONESIGNAL_APP_ID = 'app-principal';
process.env.ONESIGNAL_REST_API_KEY = 'clave-principal';
process.env.ONESIGNAL_STAFF_REST_API_KEY = 'clave-staff';

const { resolveDevice, isStaffDeviceId } = await import('../config/onesignal.js');
const { registerDevice } = await import('../services/deviceRegistrationService.js');
const { createTransferCode, redeemTransferCode, hashCode, TRANSFER_TTL_MS, migrationEnabledFor } = await import('../services/staff/staffTransfer.js');
const { send } = await import('../services/providers/oneSignalProvider.js');


const barbero = () => db.collection('usuarios').doc('p1').set({ rol: 'barber', negocioId: 'neg', username: 'luis', password: 'vieja' });
const ids = async () => (await db.collection('usuarios').doc('p1').get()).data().oneSignalIds;

beforeEach(async () => { db._clear(); sesionesActivas.clear(); await barbero(); });

describe('dispositivos', () => {
  test('resolveDevice elige la app según el prefijo', () => {
    assert.deepEqual(resolveDevice('abc').config.appId, 'app-principal');
    const r = resolveDevice('staff:xyz');
    assert.equal(r.id, 'xyz');
    assert.equal(r.config.appId, 'f159a080-607e-417e-af69-e51a65e287f8');
    assert.equal(r.config.restApiKey, 'clave-staff');
    assert.equal(isStaffDeviceId('staff:1'), true);
    assert.equal(isStaffDeviceId('1'), false);
  });

  test('al pasar a Staff se quitan los dispositivos de la app vieja', async () => {
    await registerDevice({ uid: 'p1', rol: 'barber', negocioId: 'neg', oneSignalId: 'viejo-1' });
    assert.deepEqual(await ids(), ['viejo-1']);
    await registerDevice({ uid: 'p1', rol: 'barber', negocioId: 'neg', oneSignalId: 'staff:nuevo' });
    assert.deepEqual(await ids(), ['staff:nuevo']);
  });

  test('después de pasar, la app vieja no se vuelve a registrar', async () => {
    await registerDevice({ uid: 'p1', rol: 'barber', negocioId: 'neg', oneSignalId: 'staff:nuevo' });
    const r = await registerDevice({ uid: 'p1', rol: 'barber', negocioId: 'neg', oneSignalId: 'viejo-2' });
    assert.deepEqual(r, { registered: false, reason: 'staff' });
    assert.deepEqual(await ids(), ['staff:nuevo']);
  });

  test('un dispositivo usado con otra cuenta se le quita a esa cuenta', async () => {
    await db.collection('negocios').doc('otro').set({ adminUid: 'a2' });
    await db.collection('negocios').doc('neg').set({ adminUid: 'a1' });
    await db.collection('usuarios').doc('a2').set({ rol: 'admin', negocioId: 'otro', oneSignalId: 'cel', oneSignalIds: ['pc', 'cel'] });
    await registerDevice({ uid: 'a1', rol: 'admin', negocioId: 'neg', oneSignalId: 'cel', actor: { verified: true, uid: 'a1' } });
    const a2 = (await db.collection('usuarios').doc('a2').get()).data();
    assert.deepEqual(a2.oneSignalIds, ['pc']);
    assert.equal(a2.oneSignalId, 'pc');
    assert.deepEqual((await db.collection('usuarios').doc('a1').get()).data().oneSignalIds, ['cel']);
  });

  test('el admin no puede registrar un dispositivo staff', async () => {
    await assert.rejects(
      registerDevice({ uid: 'a1', rol: 'admin', negocioId: 'neg', oneSignalId: 'staff:x', actor: { verified: true, uid: 'a1' } }),
      /inválido/,
    );
  });
});

describe('envío', () => {
  test('usa la app y la clave de Staff, sin el prefijo', async () => {
    const llamadas = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (url, opts) => {
      llamadas.push({ url, opts });
      return { ok: true, json: async () => ({ id: 'n1' }) };
    };
    try {
      await send('staff:sub-9', { titulo: 'T', cuerpo: 'C' }, 'https://nexusstaff.vercel.app/');
      await send('sub-1', { titulo: 'T', cuerpo: 'C' }, 'https://nexusbo.vercel.app/admin');
    } finally {
      globalThis.fetch = original;
    }
    const b1 = JSON.parse(llamadas[0].opts.body);
    assert.equal(b1.app_id, 'f159a080-607e-417e-af69-e51a65e287f8');
    assert.deepEqual(b1.include_subscription_ids, ['sub-9']);
    assert.equal(llamadas[0].opts.headers.Authorization, 'Key clave-staff');
    const b2 = JSON.parse(llamadas[1].opts.body);
    assert.equal(b2.app_id, 'app-principal');
    assert.equal(llamadas[1].opts.headers.Authorization, 'Key clave-principal');
  });
});

describe('pase de sesión', () => {
  test('canje una sola vez, con la misma sesión y sin la contraseña', async () => {
    sesionesActivas.add('s1:p1');
    const { code } = await createTransferCode({ uid: 'p1', negocioId: 'neg', sid: 's1' });
    // Se guarda el hash, no el código.
    assert.equal((await db.collection('staffTransfers').doc(code).get()).exists, false);
    assert.equal((await db.collection('staffTransfers').doc(hashCode(code)).get()).exists, true);

    const r = await redeemTransferCode(code);
    assert.equal(r.sid, 's1');
    assert.equal(r.user.id, 'p1');
    assert.equal(r.user.password, undefined);
    assert.equal(await redeemTransferCode(code), null, 'segundo canje');
  });

  test('vencido, inventado o con la sesión cerrada → null', async () => {
    sesionesActivas.add('s1:p1');
    const t0 = Date.now();
    const a = await createTransferCode({ uid: 'p1', negocioId: 'neg', sid: 's1', now: t0 });
    assert.equal(await redeemTransferCode(a.code, t0 + TRANSFER_TTL_MS + 1), null);
    assert.equal(await redeemTransferCode('x'.repeat(32)), null);
    assert.equal(await redeemTransferCode(''), null);
    const b = await createTransferCode({ uid: 'p1', negocioId: 'neg', sid: 's2' });
    assert.equal(await redeemTransferCode(b.code), null);
  });
});

test('aviso de mudanza: nadie, algunos negocios o todos', () => {
  assert.equal(migrationEnabledFor('neg', ''), false);
  assert.equal(migrationEnabledFor('neg', undefined), false);
  assert.equal(migrationEnabledFor('neg', 'all'), true);
  assert.equal(migrationEnabledFor('neg', 'otro, neg'), true);
  assert.equal(migrationEnabledFor('neg', 'otro'), false);
});
