// Categorías de servicios en el registro (solo salón): formulario, conector y aprobación.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeRegistro, buildServiceCategories, buildBusinessSettings, buildServicioDoc, categoriasDeServicios,
} from '../services/registro/registroModel.js';
import { resumenSolicitud } from '../services/mcp/mcpServer.js';

const DIAS = ['Lunes', 'Martes'];
const base = (businessType, servicios) => ({
  negocio: { name: 'Salón X', businessType, ownerName: 'Ana', phone: '70000000', city: 'Santa Cruz', ownerEmail: 'a@b.com' },
  businessSettings: {},
  sucursales: [{ tempId: 'b1', name: 'Centro', address: 'Calle 1' }],
  servicios,
  profesionales: [{ tempId: 'p1', firstName: 'Ana', lastName: '', branch: 'Centro', services: [{ serviceId: 's1' }] }],
});
const svc = (tempId, name, categoria, extra = {}) => ({ tempId, name, price: 50, duration: 30, availableDays: DIAS, categoria, ...extra });

test('salón: guarda categorías en orden, une mayúsculas y «Otros» = sin categoría', () => {
  const { data, errors } = sanitizeRegistro(base('salon', [
    svc('s1', 'Lavado', ' Cabello '), svc('s2', 'Corte', 'Cortes'), svc('s3', 'Hidratación', 'cabello'),
    svc('s4', 'Henna', 'Otros'), svc('s5', 'Sin cat', ''),
  ]));
  assert.deepEqual(errors, []);
  assert.deepEqual(data.servicios.map((s) => s.categoria), ['Cabello', 'Cortes', 'Cabello', '', '']);
  assert.deepEqual(categoriasDeServicios(data.servicios), ['Cabello', 'Cortes']);

  let n = 0; const rnd = () => (++n) / 1000;
  const cats = buildServiceCategories(data, rnd);
  assert.deepEqual(cats.map((c) => c.name), ['Cabello', 'Cortes']);
  assert.equal(new Set(cats.map((c) => c.id)).size, 2);
  assert.deepEqual(buildBusinessSettings(data, cats).serviceCategories, cats);
  assert.equal(buildServicioDoc(data.servicios[2], 1, cats).categoryId, cats[0].id);
  assert.equal(buildServicioDoc(data.servicios[1], 1, cats).categoryId, cats[1].id);
  assert.equal('categoryId' in buildServicioDoc(data.servicios[4], 1, cats), false);
  assert.equal(buildServicioDoc(data.servicios[0], 1, cats).category, 'Tratamiento');

  const r = resumenSolicitud(data);
  assert.match(r, /  Cabello:\n    - Lavado/);
  assert.match(r, /Otros \(sin categoría\):/);
});

test('otros tipos: la categoría se descarta y no hay serviceCategories', () => {
  const { data, errors } = sanitizeRegistro(base('barberia', [svc('s1', 'Corte', 'Cortes')]));
  assert.deepEqual(errors, []);
  assert.equal(data.servicios[0].categoria, '');
  const cats = buildServiceCategories(data);
  assert.deepEqual(cats, []);
  assert.equal('serviceCategories' in buildBusinessSettings(data, cats), false);
  assert.equal('categoryId' in buildServicioDoc(data.servicios[0], 1, cats), false);
});

test('más de 20 categorías: error', () => {
  const servicios = Array.from({ length: 21 }, (_, i) => svc(`s${i + 1}`, `S${i}`, `Cat ${i}`));
  const { errors } = sanitizeRegistro(base('salon', servicios));
  assert.ok(errors.some((e) => /20 categorías/.test(e)));
});
