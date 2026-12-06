// Cola de WhatsApp: el aviso de anticipo del link espera el comprobante antes
// de responder. Ejecutar:  cd backend && npm test

import { test, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeDb, FieldValue } from './helpers/fakeFirestore.js';

mock.module('../config/firebase.js', { namedExports: { db: createFakeDb() } });
mock.module('firebase-admin/firestore', { namedExports: { FieldValue } });

const { armarLote } = await import('../services/whatsapp/inboundQueue.js');
const { esAvisoDeAnticipo, mismoTelefono } = await import('../services/anticipos/avisoLink.js');

const AVISO = 'Hola, soy Julio. Pagué el anticipo de Bs 50 de mi cita del Sábado, 5 de diciembre a las 16:30. Te envío el comprobante.';
const msg = (kind, receivedAt, extra = {}) => ({ id: `${kind}${receivedAt}`, phoneNumberId: 'pn1', kind, receivedAt, ...extra });
const ids = (plan) => plan.mensajes.map((m) => m.id);

describe('aviso de anticipo del link', () => {
  test('reconoce el texto del link', () => {
    assert.ok(esAvisoDeAnticipo(AVISO));
    assert.ok(esAvisoDeAnticipo('Hola. Pague el anticipo de Bs 20 de mi turno. Te envío el comprobante.'));
    assert.ok(!esAvisoDeAnticipo('hola, quiero un corte'));
  });

  test('teléfono escrito a mano vs WhatsApp', () => {
    assert.ok(mismoTelefono('+591 7814 3747', '59178143747'));
    assert.ok(mismoTelefono('78143747', '59178143747'));
    assert.ok(!mismoTelefono('78143748', '59178143747'));
  });

  test('sin foto todavía: espera hasta 60 s desde el aviso', () => {
    const plan = armarLote([msg('text', 1000, { text: AVISO })], 5000, 3500, 2500, 60000);
    assert.equal(plan.tipo, 'esperar');
    assert.equal(plan.ms, 56000);
  });

  test('pasado el tiempo sin foto: procesa el aviso solo', () => {
    const plan = armarLote([msg('text', 1000, { text: AVISO })], 62000, 3500, 2500, 60000);
    assert.equal(plan.tipo, 'lote');
    assert.deepEqual(ids(plan), ['text1000']);
  });

  test('llega la foto: aviso y foto van juntos (tras la ventana de fotos)', () => {
    const pend = [msg('text', 1000, { text: AVISO }), msg('media', 20000)];
    assert.equal(armarLote(pend, 21000, 3500, 2500, 60000).tipo, 'esperar');
    const plan = armarLote(pend, 24000, 3500, 2500, 60000);
    assert.equal(plan.tipo, 'lote');
    assert.deepEqual(ids(plan), ['text1000', 'media20000']);
  });

  test('un texto común no espera el comprobante', () => {
    const plan = armarLote([msg('text', 1000, { text: 'hola' })], 4000, 3500, 2500, 60000);
    assert.equal(plan.tipo, 'lote');
  });

  test('ASSISTANT_RECEIPT_WAIT_MS=0 lo desactiva', () => {
    const plan = armarLote([msg('text', 1000, { text: AVISO })], 4000, 3500, 2500, 0);
    assert.equal(plan.tipo, 'lote');
  });
});
