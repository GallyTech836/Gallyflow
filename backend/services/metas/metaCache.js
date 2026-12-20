// metaCache.js — Caché en memoria del avance de metas (2 min).
// Aparte del servicio para que la caja pueda limpiarla sin cargar nada más.

const CACHE_MS = 2 * 60 * 1000;
const cache = new Map();

export function leerCache(key) {
  const hit = cache.get(key);
  return hit && Date.now() - hit.at < CACHE_MS ? hit.data : null;
}

export function guardarCache(key, data) {
  cache.set(key, { at: Date.now(), data });
  if (cache.size > 1000) cache.delete(cache.keys().next().value);
}

/** Se llama al pagar un bono o cobrar comisiones: lo siguiente se recalcula. */
export function olvidarMetas(negocioId) {
  for (const k of cache.keys()) if (k.startsWith(`${negocioId}|`)) cache.delete(k);
}
