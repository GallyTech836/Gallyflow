// movCache.js — Movimientos de la caja abierta guardados en memoria.
//
// El Dashboard pide el estado de la caja cada vez que se abre, y eso leía
// TODOS los movimientos de la sesión (una caja abierta muchos días acumula
// miles). Ahora se leen una vez y se guardan hasta 10 min. Todo lo que escribe
// movimientos pasa por este backend (caja y Finanzas) y borra lo guardado del
// negocio antes y después de escribir, así que lo guardado nunca queda viejo.

const TTL_MS = 10 * 60 * 1000;
const cache = new Map();
const gen = new Map(); // sube con cada escritura: una lectura empezada antes no guarda datos viejos

export function movGen(negocioId) { return gen.get(negocioId) || 0; }

export function getSessionMovs(negocioId, sessionId) {
  const hit = cache.get(`${negocioId}|${sessionId}`);
  return hit && Date.now() - hit.at < TTL_MS ? hit.docs : null;
}

export function setSessionMovs(negocioId, sessionId, docs, genAlLeer) {
  if (genAlLeer !== movGen(negocioId)) return; // hubo una escritura mientras se leía
  cache.set(`${negocioId}|${sessionId}`, { at: Date.now(), docs });
  if (cache.size > 300) cache.delete(cache.keys().next().value);
}

export function clearMovCache(negocioId) {
  gen.set(negocioId, movGen(negocioId) + 1);
  for (const k of cache.keys()) if (k.startsWith(`${negocioId}|`)) cache.delete(k);
}

/** Envuelve una función que escribe movimientos: borra lo guardado antes y después. */
export function limpiaMovs(fn) {
  return async (negocioId, ...rest) => {
    clearMovCache(negocioId);
    try { return await fn(negocioId, ...rest); } finally { clearMovCache(negocioId); }
  };
}
