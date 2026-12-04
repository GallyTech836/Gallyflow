// El enlace de cada notificación push debe quedar dentro del `scope` del
// manifest de su app instalada (PWA). Si queda fuera, el celular abre el
// navegador en vez de la app.
//
// Ejecutar:  cd backend && npm test

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createFakeDb, FieldValue } from './helpers/fakeFirestore.js';

mock.module('../config/firebase.js', { namedExports: { db: createFakeDb() } });
mock.module('firebase-admin/firestore', { namedExports: { FieldValue } });

const { APP_URLS } = await import('../services/notificationService.js');

const scopeDe = (archivo) => JSON.parse(readFileSync(new URL(`../../public/${archivo}`, import.meta.url), 'utf8')).scope;

test('admin y barbero: el enlace de la notificación abre la app instalada', () => {
  for (const [rol, manifest] of [['admin', 'manifest-admin.json'], ['barber', 'manifest-barber.json']]) {
    const scope = scopeDe(manifest);
    const path = new URL(APP_URLS[rol]).pathname;
    const base = scope.endsWith('/') ? scope : `${scope}/`;
    assert.ok(path === scope || path.startsWith(base), `${rol}: ${path} fuera del scope ${scope}`);
  }
});

// Las notificaciones salen del service worker de OneSignal, que cubre todo el
// sitio ("/"). Android se las asigna a la app instalada cuyo scope lo incluye;
// si el scope es más chico (ej. "/barber"), aparecen a nombre de Chrome y el
// número no sale en el ícono de la app.
test('admin y barbero cubren todo el sitio para que las notificaciones sean de la app', () => {
  for (const manifest of ['manifest-admin.json', 'manifest-barber.json']) {
    assert.equal(scopeDe(manifest), '/', `${manifest}: scope debe ser "/"`);
  }
});
