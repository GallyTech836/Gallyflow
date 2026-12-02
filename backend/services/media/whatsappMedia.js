// whatsappMedia.js — Descarga de la foto/PDF que el cliente manda por WhatsApp.
//
//   YCloud (coexistencia): el webhook trae `media.link` (https://api.ycloud.com/...)
//     que se baja con YCLOUD_API_KEY.
//   Meta Cloud API (número directo): el webhook solo trae `media.id`. Se pide
//     GET /{media-id} con el token del número -> { url, mime_type } y esa url
//     (temporal, ~5 min) se baja con el mismo token.
//
// `auth` = mediaAuthFor(cuenta) (whatsappProvider.js): { provider, token? }.
// El token solo vive en memoria durante el procesamiento del mensaje.

import { GRAPH_URL } from '../whatsapp/graph.js';

export class MediaError extends Error {}

const esLinkYCloud = (link) => typeof link === 'string' && /^https:\/\/api\.ycloud\.com\//.test(link);

/** ¿Se puede descargar este archivo con las credenciales disponibles? */
export function puedeDescargarMedia(media, auth = null) {
  if (!media) return false;
  if (esLinkYCloud(media.link)) return true;
  return Boolean(media.id && auth?.provider === 'meta' && auth.token);
}

/**
 * Descarga el archivo. -> { buf: ArrayBuffer, tipo: 'image/jpeg' | ... }.
 * Lanza MediaError. `signal` opcional para el timeout de quien llama.
 */
export async function descargarMedia(media, auth = null, { fetchImpl = fetch, signal } = {}) {
  if (!puedeDescargarMedia(media, auth)) throw new MediaError('Archivo no descargable');

  let url;
  let headers;
  let tipoDeclarado = media.mimeType || '';
  if (esLinkYCloud(media.link)) {
    url = media.link;
    const apiKey = process.env.YCLOUD_API_KEY;
    headers = apiKey ? { 'X-API-Key': apiKey } : {};
  } else {
    headers = { Authorization: `Bearer ${auth.token}` };
    const info = await fetchImpl(`${GRAPH_URL}/${encodeURIComponent(media.id)}`, { headers, signal });
    const data = await info.json().catch(() => ({}));
    if (!info.ok || typeof data?.url !== 'string') throw new MediaError(`Meta media ${info.status}`);
    url = data.url;
    tipoDeclarado = data.mime_type || tipoDeclarado;
    // Sin User-Agent el CDN de Meta a veces responde una página de error.
    headers = { ...headers, 'User-Agent': 'Nexus/1.0' };
  }

  const res = await fetchImpl(url, { headers, signal });
  if (!res.ok) throw new MediaError(`Descarga ${res.status}`);
  let tipo = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  // Si el servidor no dice el tipo real, vale el que declaró el proveedor.
  if (!tipo || tipo === 'application/octet-stream') tipo = String(tipoDeclarado).split(';')[0].trim().toLowerCase();
  const buf = await res.arrayBuffer();
  return { buf, tipo };
}
