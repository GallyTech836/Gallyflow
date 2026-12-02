// Descarga de fotos/PDF del cliente: link de YCloud o id de media de Meta.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { puedeDescargarMedia, descargarMedia, MediaError } from '../services/media/whatsappMedia.js';
import { GRAPH_URL } from '../services/whatsapp/graph.js';

const archivo = (tipo, bytes = 10) => ({
  ok: true,
  status: 200,
  headers: { get: (h) => (h.toLowerCase() === 'content-type' ? tipo : null) },
  arrayBuffer: async () => new ArrayBuffer(bytes),
  json: async () => ({}),
});

describe('puedeDescargarMedia', () => {
  test('link de YCloud sin credenciales', () => {
    assert.equal(puedeDescargarMedia({ link: 'https://api.ycloud.com/v2/x' }), true);
  });
  test('id de Meta solo con token', () => {
    assert.equal(puedeDescargarMedia({ id: '123' }, { provider: 'meta', token: 't' }), true);
    assert.equal(puedeDescargarMedia({ id: '123' }, { provider: 'meta', token: null }), false);
    assert.equal(puedeDescargarMedia({ id: '123' }, { provider: 'ycloud' }), false);
    assert.equal(puedeDescargarMedia({ id: '123' }), false);
  });
  test('links de otros dominios no', () => {
    assert.equal(puedeDescargarMedia({ link: 'https://evil.example/x' }, { provider: 'meta', token: 't' }), false);
  });
});

describe('descargarMedia', () => {
  test('Meta: pide la url a Graph y la baja con el token', async () => {
    const llamadas = [];
    const fetchImpl = async (url, opts) => {
      llamadas.push({ url, auth: opts.headers.Authorization });
      if (url === `${GRAPH_URL}/MID1`) {
        return { ok: true, status: 200, json: async () => ({ url: 'https://lookaside.fbsbx.com/f', mime_type: 'image/jpeg' }) };
      }
      return archivo('image/jpeg');
    };
    const r = await descargarMedia({ id: 'MID1' }, { provider: 'meta', token: 'tok' }, { fetchImpl });
    assert.equal(r.tipo, 'image/jpeg');
    assert.equal(r.buf.byteLength, 10);
    assert.deepEqual(llamadas.map((l) => l.url), [`${GRAPH_URL}/MID1`, 'https://lookaside.fbsbx.com/f']);
    assert.ok(llamadas.every((l) => l.auth === 'Bearer tok'));
  });

  test('Meta: octet-stream usa el tipo que declaró Graph', async () => {
    const fetchImpl = async (url) => (url.startsWith(GRAPH_URL)
      ? { ok: true, status: 200, json: async () => ({ url: 'https://lookaside.fbsbx.com/f', mime_type: 'application/pdf' }) }
      : archivo('application/octet-stream'));
    const r = await descargarMedia({ id: 'MID2' }, { provider: 'meta', token: 'tok' }, { fetchImpl });
    assert.equal(r.tipo, 'application/pdf');
  });

  test('Meta: Graph rechaza -> MediaError', async () => {
    const fetchImpl = async () => ({ ok: false, status: 401, json: async () => ({ error: {} }) });
    await assert.rejects(descargarMedia({ id: 'X' }, { provider: 'meta', token: 'tok' }, { fetchImpl }), MediaError);
  });

  test('YCloud: baja el link directo', async () => {
    const urls = [];
    const fetchImpl = async (url) => { urls.push(url); return archivo('image/png; charset=binary'); };
    const r = await descargarMedia({ link: 'https://api.ycloud.com/v2/m/1' }, { provider: 'ycloud' }, { fetchImpl });
    assert.equal(r.tipo, 'image/png');
    assert.deepEqual(urls, ['https://api.ycloud.com/v2/m/1']);
  });
});
