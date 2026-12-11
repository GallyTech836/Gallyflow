// firestoreMedido.js — Medidor de lecturas de Firestore en las apps.
//
// vite.config.js hace que todo `import ... from 'firebase/firestore'` llegue
// aquí. Este módulo reexporta TODO el SDK sin cambios, salvo cinco funciones
// de lectura (onSnapshot, getDocs, getDoc, getCountFromServer,
// getAggregateFromServer) que hacen exactamente lo mismo y además cuentan
// cuántos documentos llegaron DEL SERVIDOR (lo que Firebase cobra; lo que sale
// de la caché del celular no se cuenta).
//
// Cada 5 min (y al ocultar la app) se manda el resumen al backend, que lo
// escribe en los logs de Railway como `[lecturas-app]`. Solo se envían
// conteos por app/negocio/colección: ningún dato de clientes.
//
// Seguridad: todo lo del medidor va dentro de try/catch; si algo falla, la
// lectura sigue normal y solo se pierde la cuenta. Si el backend responde 410
// (MEDIDOR_LECTURAS_APP=false en Railway), la app deja de enviar.

export * from '@firebase/firestore';
import {
  onSnapshot as fsOnSnapshot,
  getDocs as fsGetDocs,
  getDoc as fsGetDoc,
  getCountFromServer as fsGetCountFromServer,
  getAggregateFromServer as fsGetAggregateFromServer,
} from '@firebase/firestore';
import { isStaffHost } from '../shared/staffApp/staffDomain';
import { isAppRoute, parsePublicBookingPath } from '../shared/booking/publicRoutes';

const ENDPOINT = 'https://gallyflow-production.up.railway.app/api/metricas/lecturas-app';
const EVERY_MS = 5 * 60 * 1000;
const MAX_ETIQUETAS = 60;

let activo = true;
let counts = new Map();
let total = 0;

function appActual() {
  try {
    const path = window.location.pathname;
    if (isStaffHost() || isAppRoute(path, 'barber')) return 'staff';
    if (parsePublicBookingPath(path)) return 'link';
    return 'admin';
  } catch {
    return 'app';
  }
}

// "negocios/X/citas" -> "citas@X" ; "negocios/X/citas/ID" -> "citas(doc)@X"
function etiqueta(refOrQuery) {
  try {
    if (refOrQuery?.type === 'document') {
      const seg = String(refOrQuery.path || '').split('/');
      if (seg[0] === 'negocios' && seg.length >= 4) return `${seg[2]}(doc)@${seg[1]}`;
      if (seg[0] === 'negocios') return `negocio(doc)@${seg[1]}`;
      return `${seg[0] || '?'}(doc)`;
    }
    const q = refOrQuery?._query;
    if (q?.collectionGroup) return `grupo:${q.collectionGroup}`;
    const seg = String(q?.path?.canonicalString?.() || refOrQuery?.path || '').split('/').filter(Boolean);
    const col = seg[seg.length - 1] || '?';
    return seg[0] === 'negocios' && seg.length >= 3 ? `${col}@${seg[1]}` : col;
  } catch {
    return '?';
  }
}

function sumar(label, n) {
  try {
    if (!activo || !n) return;
    const key = `${appActual()}:${label}`;
    if (!counts.has(key) && counts.size >= MAX_ETIQUETAS) return;
    counts.set(key, (counts.get(key) || 0) + n);
    total += n;
  } catch { /* el medidor nunca interrumpe la app */ }
}

function enviar() {
  try {
    if (!activo || !total) return;
    const body = JSON.stringify({ total, items: Object.fromEntries(counts) });
    counts = new Map();
    total = 0;
    // text/plain: pedido simple (sin preflight de CORS). keepalive: sale aunque se cierre la pestaña.
    fetch(ENDPOINT, { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'text/plain' } })
      .then((r) => { if (r.status === 410) activo = false; })
      .catch(() => {});
  } catch { /* nada */ }
}

try {
  if (typeof window !== 'undefined') {
    setInterval(enviar, EVERY_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') enviar();
    });
  }
} catch { /* nada */ }

// ── Lecturas medidas ────────────────────────────────────────────────

export async function getDoc(ref) {
  const snap = await fsGetDoc(ref);
  try { if (!snap.metadata.fromCache) sumar(etiqueta(ref), 1); } catch { /* nada */ }
  return snap;
}

export async function getDocs(q) {
  const snap = await fsGetDocs(q);
  // Consulta vacía también se cobra 1 lectura.
  try { if (!snap.metadata.fromCache) sumar(etiqueta(q), Math.max(1, snap.size)); } catch { /* nada */ }
  return snap;
}

// Conteos y sumas: Firebase cobra 1 lectura por cada 1.000 documentos.
// Acá no sabemos cuántos documentos recorrió, así que se cuenta lo mínimo
// (1) para que al menos aparezca quién los usa.
export async function getCountFromServer(q) {
  const snap = await fsGetCountFromServer(q);
  try { sumar(`conteo:${etiqueta(q)}`, Math.max(1, Math.ceil((snap.data().count || 0) / 1000))); } catch { /* nada */ }
  return snap;
}

export async function getAggregateFromServer(q, spec) {
  const snap = await fsGetAggregateFromServer(q, spec);
  try { sumar(`conteo:${etiqueta(q)}`, 1); } catch { /* nada */ }
  return snap;
}

// onSnapshot acepta (ref, observer), (ref, opciones, observer),
// (ref, onNext, onError?, onComplete?) o (ref, opciones, onNext, ...).
// Se envuelve solo el "onNext" y se cuenta lo que llegó del servidor:
// documentos nuevos o cambiados (los que no cambiaron no se cobran).
export function onSnapshot(ref, ...args) {
  let label;
  const medir = (snap) => {
    try {
      const m = snap?.metadata;
      if (!m || m.fromCache || m.hasPendingWrites) return;
      label = label || etiqueta(ref);
      if (typeof snap.docChanges === 'function') sumar(`vivo:${label}`, snap.docChanges().length);
      else sumar(`vivo:${label}`, 1);
    } catch { /* nada */ }
  };
  try {
    const i = args.findIndex((a) => typeof a === 'function' || (a && typeof a.next === 'function'));
    if (i >= 0) {
      const a = args[i];
      if (typeof a === 'function') {
        args[i] = (snap) => { medir(snap); return a(snap); };
      } else {
        args[i] = { ...a, next: (snap) => { medir(snap); return a.next(snap); } };
        if (a.error) args[i].error = a.error.bind(a);
        if (a.complete) args[i].complete = a.complete.bind(a);
      }
    }
  } catch { /* si algo falla, se llama sin medir */ }
  return fsOnSnapshot(ref, ...args);
}
