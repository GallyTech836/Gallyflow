import { useEffect, useRef, useState } from 'react';
import { signInWithCustomToken, signOut, onAuthStateChanged } from 'firebase/auth';
import { auth } from '../firebase/config';
import { BASE_URL } from '../shared/notifications/notificationApi';
import { getSessionId, setSessionId } from '../shared/session/sessionStore';
import { endSession } from '../shared/session/sessionApi';
import { unregisterThisDevice } from '../shared/notifications/useNotifications';
import { isStaffHost } from '../shared/staffApp/staffDomain';

// Pase de sesión desde la app vieja (nexusbo.vercel.app/barber): llega como
// ?t=<código> al dominio de Nexus Staff y se canjea una sola vez.
function readTransferCode() {
  if (!isStaffHost()) return null;
  try {
    const code = new URLSearchParams(window.location.search).get('t');
    return code && code.length >= 20 && code.length <= 100 ? code : null;
  } catch {
    return null;
  }
}

function clearTransferCodeFromUrl() {
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete('t');
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  } catch { /* sin history: no importa */ }
}

// Datos del profesional para mostrar la app (no es la prueba de la sesión:
// la sesión real la valida el backend con el token de Firebase + sesión).
const SESSION_KEY = 'gallyflow_barber_session';

function readStoredSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    const user = raw ? JSON.parse(raw) : null;
    // Sesiones de antes de la etapa 3 (sin sesión del servidor): volver a entrar.
    if (user && !getSessionId()) {
      localStorage.removeItem(SESSION_KEY);
      return null;
    }
    return user;
  } catch {
    return null;
  }
}

function persistSession(user) {
  try {
    if (user) {
      const { password, ...safeUser } = user;
      localStorage.setItem(SESSION_KEY, JSON.stringify(safeUser));
    } else {
      localStorage.removeItem(SESSION_KEY);
    }
  } catch (err) {
    console.error('No se pudo guardar la sesión del barbero:', err);
  }
}

export function useBarberAuth() {
  // Datos guardados del profesional (localStorage) y usuario de Firebase.
  // Al recargar, Firebase tarda un momento en restaurar su sesión: hasta
  // entonces `fbUser` es undefined y la app espera (restoring) en vez de
  // llamar al backend sin token (eso devolvía 401 y cerraba la sesión).
  const [storedUser, setStoredUser] = useState(() => readStoredSession());
  const [fbUser, setFbUser] = useState(undefined); // undefined = restaurando
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  // Si ya hay 2 sesiones abiertas: lista para elegir cuál cerrar.
  const [sessionLimit, setSessionLimit] = useState(null);
  const pendiente = useRef(null); // { username, password } solo mientras elige
  // Canjeando el pase de la app vieja: se espera en vez de mostrar el login.
  const [transferring, setTransferring] = useState(() => !!readTransferCode());

  useEffect(() => {
    const code = readTransferCode();
    if (!code) return undefined;
    clearTransferCodeFromUrl();
    let vivo = true;
    (async () => {
      try {
        const res = await fetch(BASE_URL + '/auth/staff/transfer/redeem', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code }),
        });
        const data = await res.json().catch(() => ({}));
        if (!vivo) return;
        if (!res.ok || !data.token) {
          setError(data.error || 'No se pudo entrar automáticamente. Inicia sesión.');
          return;
        }
        setSessionId(data.sid);
        const cred = await signInWithCustomToken(auth, data.token);
        if (!vivo) return;
        setFbUser(cred.user);
        setStoredUser(data.user);
        persistSession(data.user);
      } catch (err) {
        console.error('Error al canjear el pase de sesión:', err);
        if (vivo) setError('No se pudo entrar automáticamente. Inicia sesión.');
      } finally {
        if (vivo) setTransferring(false);
      }
    })();
    return () => { vivo = false; };
  }, []);

  useEffect(() => {
    let vivo = true;
    const unsub = onAuthStateChanged(auth, async (u) => {
      if (!u) { if (vivo) setFbUser(null); return; }
      try {
        // Solo cuenta si es un token de profesional (no el login del admin
        // abierto en el mismo navegador).
        const r = await u.getIdTokenResult();
        if (vivo) setFbUser(r.claims?.rol === 'barber' ? u : null);
      } catch {
        // Sin conexión no se puede leer el token: no cerrar la sesión por eso
        // (el backend la valida igual en cuanto haya conexión).
        if (vivo) setFbUser(u);
      }
    });
    return () => { vivo = false; unsub(); };
  }, []);

  // Había datos guardados pero Firebase ya no tiene la sesión del profesional:
  // limpiar y pedir que vuelva a entrar.
  useEffect(() => {
    if (fbUser === null && storedUser && !loading && !transferring) {
      setStoredUser(null);
      persistSession(null);
      setSessionId(null);
      setError('Tu sesión se cerró. Ingresa de nuevo.');
    }
  }, [fbUser, storedUser, loading, transferring]);

  const restoring = transferring || (!!storedUser && fbUser === undefined);
  const barberUser = storedUser && fbUser ? storedUser : null;

  // El backend valida usuario + contraseña (hash), abre la sesión del
  // servidor y devuelve un token de Firebase.
  async function loginBarber(username, password, replaceSid) {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(BASE_URL + '/auth/staff/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password, ...(replaceSid ? { replaceSid } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data.code === 'SESSION_LIMIT') {
        pendiente.current = { username, password };
        setSessionLimit(data.sessions || []);
        setLoading(false);
        return;
      }
      if (!res.ok || !data.token) {
        setError(res.status === 429 ? (data.error || 'Demasiados intentos. Espera unos minutos.') : 'Usuario o contraseña incorrectos.');
        setLoading(false);
        return;
      }
      pendiente.current = null;
      setSessionLimit(null);
      setSessionId(data.sid);
      const cred = await signInWithCustomToken(auth, data.token);
      setFbUser(cred.user);
      setStoredUser(data.user);
      persistSession(data.user);
    } catch (err) {
      console.error('Error al autenticar barber:', err);
      setError('No se pudo iniciar sesión. Revisa tu conexión.');
    }
    setLoading(false);
  }

  // Cerrar una de las 2 sesiones abiertas y entrar.
  async function chooseSessionToClose(sid) {
    if (!pendiente.current) return;
    const { username, password } = pendiente.current;
    await loginBarber(username, password, sid);
  }

  function cancelSessionLimit() {
    pendiente.current = null;
    setSessionLimit(null);
  }

  // message: texto opcional para mostrar en el login (ej. sesión cerrada).
  async function logoutBarber(message) {
    const uid = auth.currentUser?.uid;
    setStoredUser(null);
    persistSession(null);
    setError(typeof message === 'string' ? message : '');
    await unregisterThisDevice(uid);
    await endSession();
    signOut(auth).catch(() => {});
  }

  return {
    barberUser, restoring, error, loading, loginBarber, logoutBarber,
    sessionLimit, chooseSessionToClose, cancelSessionLimit,
  };
}
