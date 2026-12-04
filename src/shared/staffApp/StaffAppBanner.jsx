// StaffAppBanner.jsx
//
// Mudanza de la app de profesionales a su propio dominio (Nexus Staff):
//  - App vieja (nexusbo.vercel.app/barber): aviso con botón que abre la app
//    nueva ya con la sesión iniciada (pase de un solo uso, sin contraseña).
//    Si ya la instaló, le dice que puede borrar esta.
//  - App nueva sin instalar (nexusstaff.vercel.app en el navegador): botón
//    "Instalar" con el aviso de instalación de Chrome.

import { useEffect, useState } from 'react';
import { BASE_URL } from '../notifications/notificationApi';
import { sessionHeaders } from '../session/sessionStore';
import { isStaffHost, isStandalone, STAFF_APP_URL } from './staffDomain';

const card = 'mx-3 mt-3 md:mx-6 rounded-2xl border border-nexus-border bg-nexus-surface p-4 flex flex-col sm:flex-row sm:items-center gap-3';
const primaryBtn = 'text-sm font-semibold bg-nexus-primary text-white rounded-xl px-4 py-2.5 cursor-pointer disabled:opacity-60';
const ghostBtn = 'text-sm text-nexus-text-secondary px-3 py-2.5 cursor-pointer';

async function api(method, path) {
  const res = await fetch(BASE_URL + path, { method, headers: await sessionHeaders({}, { requireToken: true }) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, data };
}

function MoveToStaffBanner() {
  const [migrated, setMigrated] = useState(null); // null = consultando
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [skipped, setSkipped] = useState(false);

  useEffect(() => {
    let vivo = true;
    api('GET', '/auth/staff/migration')
      // El servidor decide a qué negocios se les muestra (STAFF_MIGRATION).
      .then((r) => { if (vivo && r.ok && r.data.show) setMigrated(!!r.data.migrated); })
      .catch(() => {});
    return () => { vivo = false; };
  }, []);

  async function abrirNueva() {
    setBusy(true);
    setError('');
    // La pestaña se abre en el toque (los navegadores bloquean ventanas
    // abiertas después de esperar una respuesta) y luego se le da la dirección.
    const win = window.open('', '_blank');
    try {
      const r = await api('POST', '/auth/staff/transfer');
      const url = r.ok && r.data.code ? `${STAFF_APP_URL}/?t=${encodeURIComponent(r.data.code)}` : `${STAFF_APP_URL}/`;
      if (win) win.location.href = url;
      else window.location.href = url;
    } catch {
      if (win) win.close();
      setError('No se pudo abrir la app nueva. Revisa tu conexión.');
    }
    setBusy(false);
  }

  if (migrated === null) return null;

  // Ya pasó a la app nueva: esta queda tapada con una pantalla que lleva a
  // la nueva y explica cómo borrar esta. Se puede seguir aquí por una vez
  // (si la nueva fallara, nadie queda sin acceso).
  if (migrated && !skipped) {
    const instalada = isStandalone();
    return (
      <div className="fixed inset-0 z-[70] bg-nexus-background text-nexus-text flex items-center justify-center p-6 overflow-y-auto">
        <div className="w-full max-w-sm text-center">
          <img src="/favicon.svg" alt="" className="w-16 h-16 mx-auto rounded-2xl" />
          <h1 className="text-xl font-bold mt-5">Ya tienes la app nueva de Nexus Staff</h1>
          <p className="text-sm text-nexus-text-secondary mt-2">
            Esta versión ya no recibe avisos. Usa la app nueva; tu cuenta y tus citas son las mismas.
          </p>
          <button type="button" onClick={abrirNueva} disabled={busy} className={`${primaryBtn} w-full mt-6 py-3`}>
            {busy ? 'Abriendo…' : 'Abrir la app nueva'}
          </button>
          {error && <p className="text-sm text-nexus-error mt-2">{error}</p>}
          <div className="mt-6 rounded-2xl border border-nexus-border bg-nexus-surface p-4 text-left">
            <p className="text-sm font-semibold">{instalada ? 'Borra esta app' : 'Puedes cerrar esta pestaña'}</p>
            <p className="text-sm text-nexus-text-secondary mt-1">
              {instalada
                ? 'En tu pantalla de inicio, mantén presionado este ícono de Nexus Staff y toca "Desinstalar" o "Quitar". La app nueva no se borra.'
                : 'Para entrar, usa el ícono de la app nueva en tu pantalla de inicio.'}
            </p>
          </div>
          <button type="button" onClick={() => setSkipped(true)} className={`${ghostBtn} mt-4 text-xs`}>
            Usar esta versión por ahora
          </button>
        </div>
      </div>
    );
  }
  if (migrated) return null;

  return (
    <div className={card} role="status">
      <div className="flex-1">
        <p className="text-sm font-semibold text-nexus-text">
          Nexus Staff tiene una app nueva
        </p>
        <p className="text-sm text-nexus-text-secondary mt-0.5">
          Instálala para recibir los avisos de tus reservas con el número en el ícono. Entras sin escribir tu contraseña.
        </p>
        {error && <p className="text-sm text-nexus-error mt-1">{error}</p>}
      </div>
      <button type="button" onClick={abrirNueva} disabled={busy} className={primaryBtn}>
        {busy ? 'Abriendo…' : 'Pasar a la app nueva'}
      </button>
    </div>
  );
}

function InstallStaffBanner() {
  const [promptEvent, setPromptEvent] = useState(null);
  const [hidden, setHidden] = useState(() => isStandalone());

  useEffect(() => {
    if (hidden) return undefined;
    const onPrompt = (e) => { e.preventDefault(); setPromptEvent(e); };
    const onInstalled = () => setHidden(true);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, [hidden]);

  if (hidden) return null;

  async function instalar() {
    if (!promptEvent) return;
    promptEvent.prompt();
    const choice = await promptEvent.userChoice.catch(() => null);
    if (choice?.outcome === 'accepted') setHidden(true);
    setPromptEvent(null);
  }

  return (
    <div className={card} role="status">
      <div className="flex-1">
        <p className="text-sm font-semibold text-nexus-text">Instala Nexus Staff</p>
        <p className="text-sm text-nexus-text-secondary mt-0.5">
          {promptEvent
            ? 'Queda en tu pantalla de inicio como una app y te avisa de cada reserva.'
            : 'En Chrome toca ⋮ y luego "Instalar app". En iPhone: Compartir → "Agregar a inicio".'}
        </p>
      </div>
      <div className="flex gap-2 justify-end">
        <button type="button" onClick={() => setHidden(true)} className={ghostBtn}>Ahora no</button>
        {promptEvent && <button type="button" onClick={instalar} className={primaryBtn}>Instalar</button>}
      </div>
    </div>
  );
}

export default function StaffAppBanner() {
  return isStaffHost() ? <InstallStaffBanner /> : <MoveToStaffBanner />;
}
