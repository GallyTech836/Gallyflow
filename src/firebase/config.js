import { initializeApp } from 'firebase/app';
import { getFirestore, initializeFirestore, persistentLocalCache, persistentMultipleTabManager } from 'firebase/firestore';
import { getAuth } from 'firebase/auth';

const firebaseConfig = {
  apiKey: "AIzaSyDioxAn9-8TbZsONAQV9XrTX4krbCBbED4",
  authDomain: "gally-flow.firebaseapp.com",
  projectId: "gally-flow",
  storageBucket: "gally-flow.firebasestorage.app",
  messagingSenderId: "1034377267475",
  appId: "1:1034377267475:web:ecb0f071d1bc630e0132e6"
};

// /barber usa su propia instancia de Firebase: así la sesión del profesional
// no reemplaza la del administrador si ambos usan el mismo navegador.
const isStaffRoute = typeof window !== 'undefined' && /^\/barber(\/|$)/.test(window.location.pathname);
const app = isStaffRoute ? initializeApp(firebaseConfig, 'staff') : initializeApp(firebaseConfig);
const secondaryApp = initializeApp(firebaseConfig, 'Secondary');

// Caché local (IndexedDB): al recargar la página, los listeners retoman donde
// quedaron y Firestore solo cobra lo que cambió (si la última vez fue hace
// menos de 30 min), en vez de volver a leer todas las citas y clientes.
// Sin IndexedDB (modo incógnito, etc.) sigue funcionando como antes.
function crearDb() {
  try {
    return initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
  } catch {
    return getFirestore(app);
  }
}
export const db = crearDb();
export const auth = getAuth(app);
export const secondaryAuth = getAuth(secondaryApp);