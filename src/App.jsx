import { lazy, Suspense, useEffect } from 'react';
import LoginPage from './auth/LoginPage';
import { useAuth } from './auth/useAuth';
import { useManifestByRoute } from './shared/pwa/useManifestByRoute';
import { useAdminSession } from './auth/useAdminSession';
import SessionLimitScreen from './shared/session/SessionLimitScreen';
import ConnectionErrorScreen from './shared/session/ConnectionErrorScreen';
import { isAppRoute, parsePublicBookingPath, restoreLastBookingInUrl } from './shared/booking/publicRoutes';
import { isStaffHost, MAIN_APP_URL } from './shared/staffApp/staffDomain';

const AdminEntry = lazy(() => import('./admin/AdminEntry'));
const BarberApp = lazy(() => import('./barber/BarberApp'));
const ClientApp = lazy(() => import('./client/ClienteApp'));

const LoadingScreen = (
  <div style={{ background: '#07080D', width: '100vw', height: '100vh' }} />
);

function App() {
  const path = window.location.pathname;
  const publicBooking = parsePublicBookingPath(path);
  useManifestByRoute();

  // Título de pestaña por app: BarberApp usa el suyo propio, el resto
  // conserva el título por defecto definido en index.html ("Nexus").
  useEffect(() => {
    if (isStaffHost() || isAppRoute(path, 'barber')) {
      document.title = 'Nexus Staff';
    }
  }, [path]);

  // Nexus Staff en su propio dominio: "/" y "/barber" son la app del
  // profesional; cualquier otro enlace (reservas, admin) va al dominio principal.
  if (isStaffHost()) {
    if (path !== '/' && !isAppRoute(path, 'barber')) {
      window.location.replace(MAIN_APP_URL + path + window.location.search);
      return LoadingScreen;
    }
    return (
      <Suspense fallback={LoadingScreen}>
        <BarberApp />
      </Suspense>
    );
  }

  // Ruta para la app del profesional/barbero
  if (isAppRoute(path, 'barber')) {
    return (
      <Suspense fallback={LoadingScreen}>
        <BarberApp />
      </Suspense>
    );
  }

  // Formato viejo: /reservar?negocio=slug(&pro=ID)
  if (isAppRoute(path, 'reservar')) {
    // App instalada: abre /reservar sin negocio -> retomar el último abierto.
    restoreLastBookingInUrl();
    return (
      <Suspense fallback={LoadingScreen}>
        <ClientApp />
      </Suspense>
    );
  }

  // URL limpia: /slug o /slug/p/proId
  if (publicBooking) {
    return (
      <Suspense fallback={LoadingScreen}>
        <ClientApp negocioSlug={publicBooking.slug} proId={publicBooking.proId} />
      </Suspense>
    );
  }

  // Flujo normal del administrador
  const { user, error, loading, unreachable, login, retry } = useAuth();
  const adminSession = useAdminSession(user);

  // Firebase no restauró el usuario en 15 s: no mandar al login.
  if (loading && unreachable) {
    return <ConnectionErrorScreen onRetry={retry} />;
  }

  if (loading || (user && (adminSession.status === 'idle' || adminSession.status === 'checking'))) {
    return LoadingScreen;
  }

  if (!user) {
    return <LoginPage onLogin={login} error={error || adminSession.message} />;
  }

  // Ya hay 2 sesiones abiertas: elegir cuál cerrar.
  if (adminSession.status === 'limit') {
    return (
      <SessionLimitScreen
        sessions={adminSession.sessions}
        onChoose={adminSession.replace}
        onCancel={adminSession.cancel}
      />
    );
  }

  return (
    <Suspense fallback={LoadingScreen}>
      <AdminEntry user={user} fallback={LoadingScreen} />
    </Suspense>
  );
}

export default App;