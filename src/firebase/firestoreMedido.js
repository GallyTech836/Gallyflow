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

// ── Pantallas en tiempo real ────────────────────────────────────────
//
// La llamada de la pantalla NO se toca: se pasa tal cual a Firebase.
// Aparte, el medidor abre su propio oyente de la MISMA consulta con
// includeMetadataChanges. El SDK agrupa los oyentes de una misma consulta en
// una sola conexión con el servidor, así que esto no genera lecturas nuevas;
// solo permite ver cuándo la lista se sincroniza con el servidor.
//
// Qué se cuenta (lo que Firebase cobra):
//  - Al sincronizar con el servidor tras abrir o reconectar: si pasaron más
//    de 30 min desde la última vez (o nunca), la lista completa; si no, solo
//    lo que cambió.
//  - Después, cada documento nuevo o modificado que llegue.
const RESYNC_MS = 30 * 60 * 1000;
const ultimaSync = new Map(); // etiqueta -> ms de la última sync con el servidor

function leerUltimaSync(label) {
  if (ultimaSync.has(label)) return ultimaSync.get(label);
  try {
    const v = Number(localStorage.getItem(`medidor:sync:${label}`));
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch { return 0; }
}
function guardarUltimaSync(label, ms) {
  const previo = ultimaSync.get(label) || 0;
  ultimaSync.set(label, ms);
  // Al disco como mucho una vez por minuto por consulta.
  if (ms - previo < 60 * 1000) return;
  try { localStorage.setItem(`medidor:sync:${label}`, String(ms)); } catch { /* nada */ }
}

// Clave de sincronización: etiqueta + filtros de la consulta, para que dos
// consultas distintas sobre la misma colección no se confundan.
function claveSync(ref, label) {
  try {
    const q = ref?._query;
    if (!q) return label;
    const extra = JSON.stringify([q.filters, q.explicitOrderBy, q.limit, q.startAt, q.endAt]);
    let h = 5381;
    for (let i = 0; i < extra.length; i++) h = ((h << 5) + h + extra.charCodeAt(i)) | 0;
    return `${label}#${(h >>> 0).toString(36)}`;
  } catch { return label; }
}

function crearMedidorVivo(ref) {
  const label = `vivo:${etiqueta(ref)}`;
  const clave = claveSync(ref, label);
  let sincronizado = false; // ¿el último snapshot venía del servidor?
  let pendiente = false;
  return (snap) => {
    try {
      const m = snap?.metadata;
      if (!m) return;
      if (m.fromCache) { sincronizado = false; return; }
      const ahora = Date.now();
      const esLista = typeof snap.docChanges === 'function';
      if (!sincronizado) {
        // Recién sincronizó con el servidor (apertura o reconexión).
        const viejo = ahora - leerUltimaSync(clave) > RESYNC_MS;
        const n = viejo
          ? (esLista ? Math.max(1, snap.size) : 1)
          : (esLista ? snap.docChanges().length : 0);
        sumar(label, n);
      } else if (!m.hasPendingWrites && !pendiente) {
        // Ya en vivo: solo cuenta lo que llegó nuevo o cambiado.
        sumar(label, esLista ? snap.docChanges().length : 1);
      }
      sincronizado = true;
      pendiente = !!m.hasPendingWrites;
      guardarUltimaSync(clave, ahora);
    } catch { /* el medidor nunca interrumpe la app */ }
  };
}

export function onSnapshot(ref, ...args) {
  // 1) La pantalla: exactamente la misma llamada de siempre.
  const unsubApp = fsOnSnapshot(ref, ...args);
  // 2) El medidor: oyente aparte sobre la misma consulta (sin lecturas extra).
  let unsubMedidor = null;
  try {
    if (activo) {
      unsubMedidor = fsOnSnapshot(ref, { includeMetadataChanges: true }, crearMedidorVivo(ref), () => {});
    }
  } catch { unsubMedidor = null; }
  return () => {
    try { unsubMedidor?.(); } catch { /* nada */ }
    return unsubApp();
  };
}
