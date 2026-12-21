import React, { useState, useEffect, useMemo, useRef } from 'react';
import { db, auth } from '../firebase/config';
import { collection, doc, onSnapshot, updateDoc, addDoc, setDoc, deleteDoc, query, where, getDocs } from 'firebase/firestore';
import { isInClosedCash, CLOSED_CASH_EDITABLE, CLOSED_CASH_DELETE_MESSAGE } from '../shared/cash/cashLock';
import { getPeriodRange, getMonthGridRange, getPreviousPeriodRange } from '../shared/appointments/dateRanges';
import { paymentStampFields } from '../shared/appointments/paymentStamp';
import { useBusinessSettings } from '../shared/businessSettings/useBusinessSettings';
import ClosedDayBanner from '../shared/businessSettings/ClosedDayBanner';
import { signOut } from 'firebase/auth';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, PieChart, Pie, Cell } from 'recharts';
import { LogOut } from 'lucide-react';
import { nexusChartColors } from '../shared/theme/theme';
import { useBarberAuth } from './useBarberAuth';
import { useServicios } from '../firebase/useServicios';
import { isOpenPendingCita, professionalCanDo, getCitaServiceIds } from '../shared/appointments/pendingModel';
import { reevaluatePending } from '../shared/appointments/pendingApi';
import { describeAppointmentChanges } from '../shared/appointments/changeSummary';
import BarberLoginPage from './BarberLoginPage';
import SessionLimitScreen from '../shared/session/SessionLimitScreen';
import ActiveSessions from '../shared/session/ActiveSessions';
import { useSessionGuard } from '../shared/session/useSessionGuard';
import { sessionEndMessage } from '../shared/session/sessionStore';
import { useNegocioStatus } from '../shared/negocioStatus/useNegocioStatus';
import SuspendedScreen from '../shared/negocioStatus/SuspendedScreen';
import AppointmentStatusBadge from '../shared/appointments/AppointmentStatusBadge';
import AppointmentManageModal from '../shared/appointments/AppointmentManageModal';
import { getEffectiveFieldPermissions } from '../shared/appointments/permissions';
import { normalizeStaffPermissions, DEFAULT_STAFF_PERMISSIONS, canEditPart } from '../shared/staffPermissions/staffPermissionsModel';
import { checkWorkingHours } from '../shared/appointments/workingHours';
import { useConfirm, useToasts, Modal, Button, Field, Input, SegmentedControl, LoadingState } from '../shared/ui';
import CommissionPayModal from '../admin/cash/CommissionPayModal';
import { collectMyCommissions, getMyProductCommissions } from '../shared/cash/staffCommissionApi';
import MetaProgressCard from '../shared/metas/MetaProgressCard';
import { getMyMeta } from '../shared/metas/metasApi';
import { usePromotions, usePromotionBranches } from '../shared/promotions/usePromotions';
import { priceWithPromotions, promoInputsChanged } from '../shared/promotions/citaPromotions';
import { getStatusCardClasses } from '../shared/appointments/statusModel';
import AppointmentCreateModal from '../shared/appointments/AppointmentCreateModal';
import PersonalBookingLink from '../shared/booking/PersonalBookingLink';
import { useNegocioPlan } from '../shared/negocioPlan/useNegocioPlan';
import Avatar from '../shared/avatar/Avatar';
import { uploadMyAvatar } from '../shared/avatar/staffAvatarApi';
import { Camera } from 'lucide-react';
import { buildPersonalBookingUrl } from '../shared/booking/personalLink';
import { STATUS } from '../shared/appointments/statusModel';
import { calculateCommission, calculateCommissionForCita } from '../shared/commissions/commissionModel';
import { getServicesFromCita } from '../shared/appointments/serviceSelection';
import { useNotifications, notify, NotificationType, NotificationPrompt } from '../shared/notifications';
import { BusinessProfileContext, useBusinessProfile } from '../shared/businessProfiles/useBusinessProfile';
import RegistrarServicioModal from '../shared/registros/RegistrarServicioModal';
import { BarberMonthGrid, BarberYearCards } from '../shared/calendar/BarberCalendars';
import RegistrosPanel from '../shared/registros/RegistrosPanel';
import RegistrarServicioBar from '../shared/registros/RegistrarServicioBar';
import { isRegistro } from '../shared/registros/registroModel';
import { ClipboardList } from 'lucide-react';
import { useUnseenAppointments } from '../shared/unseenAppointments/useUnseenAppointments';
import UnseenDaysBar from '../shared/unseenAppointments/UnseenDaysBar';
import StaffAppBanner from '../shared/staffApp/StaffAppBanner';
import { localDateStr } from '../shared/unseenAppointments/unseenModel';

// Colores del gráfico "Servicios más Solicitados" (gráfico de torta + su leyenda).
// Escala de grises (paleta Negro puro): el más pedido va más oscuro.
const PIE_COLORS = ['#18181B', '#52525B', '#A1A1AA', '#D4D4D8'];
const fechaCorta = (iso) => {
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('es-BO', { day: 'numeric', month: 'short' }).replace('.', '');
};

// --- ICONOS SVG PERSONALIZADOS (Diseño ultra-limpio) ---
const Icons = {
  Calendar: ({ className = "w-5 h-5" }) => (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 3V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
    </svg>
  ),
  Dollar: ({ className = "w-5 h-5" }) => (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  ),
  TrendingUp: ({ className = "w-5 h-5" }) => (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
    </svg>
  ),
  User: ({ className = "w-5 h-5" }) => (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
    </svg>
  ),
  ChevronLeft: ({ className = "w-5 h-5" }) => (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
    </svg>
  ),
  ChevronRight: ({ className = "w-5 h-5" }) => (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
    </svg>
  ),
  Plus: ({ className = "w-6 h-6" }) => (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
    </svg>
  ),
  Check: ({ className = "w-4 h-4" }) => (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
    </svg>
  ),
  Clock: ({ className = "w-4 h-4" }) => (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  ),
  Scissors: ({ className = "w-5 h-5" }) => (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 21a4 4 0 01-4-4V5a2 2 0 012-2h4a2 2 0 012 2v12a4 4 0 01-4 4zm0 0h12a2 2 0 002-2v-4a2 2 0 00-2-2h-3M7 21V9m0 0a4 4 0 014-4h4a2 2 0 012 2v4a2 2 0 01-2 2H9" />
    </svg>
  ),
  Trash: ({ className = "w-4 h-4" }) => (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
    </svg>
  ),
  Shield: ({ className = "w-5 h-5" }) => (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
    </svg>
  ),
  Lock: ({ className = "w-4 h-4" }) => (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
    </svg>
  ),
  Search: ({ className = "w-4 h-4" }) => (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
    </svg>
  )
};

// --- CONFIGURACIÓN DE BARBEROS Y SERVICIOS ---
const BARBEROS = [
  { id: "martin", name: "Martin Torrico", role: "Senior Stylist & Barber", avatar: "https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&q=80&w=256" },
  { id: "ruben", name: "Rubén Torrico", role: "Master Barber Specialist", avatar: "https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&q=80&w=256" }
];

// SERVICIOS hardcodeado eliminado: ahora se usan los servicios reales
// de Firestore vía useServicios(negocioId) -> variable `services`.

// --- HELPERS DE COMPATIBILIDAD ADMIN <-> BARBER ---
function matchesBarber(appt, barberId) {
  return appt.barber === barberId || appt.professionalId === barberId || appt.barberId === barberId;
}

function getApptServiceName(appt) {
  return appt.service || appt.serviceName || 'Servicio';
}

function getServiceDuration(services, appt) {
  const name = getApptServiceName(appt);
  const found = services.find(s => s.name === name);
  return found ? `${found.duration} min` : '30 min';
}

// Admin guarda status en inglés ('confirmed','completed','in-process','pending','cancelled').
// Barber usa vocabulario en español. Normalizamos al leer para que ambos lados se entiendan.
function normalizeStatus(status) {
  const map = {
    confirmed: 'Confirmado',
    completed: 'Finalizado',
    'in-process': 'Confirmado',
    pending: 'Pendiente',
    cancelled: 'Cancelado'
  };
  return map[status] || status || 'Pendiente';
}

const CLIENTES_DEMO = [
  { id: "c-1", name: "Marcelo Quiroga", phone: "+591 70712345" },
  { id: "c-2", name: "Juan de la Cruz", phone: "+591 72289123" },
  { id: "c-3", name: "Rodrigo Melgar", phone: "+591 75544111" },
  { id: "c-4", name: "Mateo Siles", phone: "+591 60601234" },
  { id: "c-5", name: "Sandro Vargas", phone: "+591 79922114" }
];

const CITAS_MOCK = [
  {
    id: "mock-1",
    barber: "martin",
    clientName: "Alejandro Siles",
    service: "Corte Senior",
    date: new Date().toISOString().split('T')[0],
    time: "09:30",
    status: "Finalizado",
    commission: 18,
    price: 30,
    commissionPaid: true,
    paymentMethod: "Efectivo",
    createdAt: new Date().toISOString(),
    notes: "Cortar bien los contornos"
  },
  {
    id: "mock-2",
    barber: "martin",
    clientName: "David Vargas",
    service: "Barba Completa",
    date: new Date().toISOString().split('T')[0],
    time: "11:00",
    status: "Confirmado",
    commission: 9,
    price: 15,
    commissionPaid: false,
    paymentMethod: "Tarjeta",
    createdAt: new Date().toISOString(),
    notes: ""
  },
  {
    id: "mock-3",
    barber: "martin",
    clientName: "Gustavo Claros",
    service: "Corte Senior",
    date: new Date().toISOString().split('T')[0],
    time: "15:00",
    status: "Pendiente",
    commission: 18,
    price: 30,
    commissionPaid: false,
    paymentMethod: "Transferencia",
    createdAt: new Date().toISOString(),
    notes: "Ritual completo"
  },
  {
    id: "mock-4",
    barber: "ruben",
    clientName: "Sebastian Prado",
    service: "Perfilado de Barba",
    date: new Date().toISOString().split('T')[0],
    time: "10:00",
    status: "Finalizado",
    commission: 6,
    price: 10,
    commissionPaid: true,
    paymentMethod: "Efectivo",
    createdAt: new Date().toISOString()
  },
  {
    id: "mock-5",
    barber: "ruben",
    clientName: "Fernando Lanza",
    service: "Corte Junior",
    date: new Date().toISOString().split('T')[0],
    time: "14:15",
    status: "Confirmado",
    commission: 12,
    price: 20,
    commissionPaid: false,
    paymentMethod: "Efectivo",
    createdAt: new Date().toISOString()
  }
];

// Listado de slots de horas para la grilla
const HORARIOS_GRID = [
  "08:00", "09:00", "10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00", "17:00", "18:00", "19:00"
];

const DIAS_SEMANA_NOMBRES = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];
const MESES_NOMBRES = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"
];

export default function App() {
  const {
    barberUser, restoring: authRestoring, error: authError, loading: authLoading, loginBarber, logoutBarber,
    sessionLimit, chooseSessionToClose, cancelSessionLimit,
  } = useBarberAuth();
  // Si la sesión se cierra desde otro dispositivo, por el admin o vence: salir.
  useSessionGuard(!!barberUser, (code) => logoutBarber(sessionEndMessage(code)));
  const negocioId = barberUser?.negocioId;
  const { businessSettings } = useBusinessSettings(negocioId);
  const { isBlocked, status: negocioStatus } = useNegocioStatus(negocioId);
  const { can: canUseCapability, loading: planLoading } = useNegocioPlan(negocioId);
  // Promociones (si el plan las incluye): se aplican al guardar citas.
  const promosOn = !planLoading && canUseCapability('promociones');
  const { promotions: allPromotions } = usePromotions(negocioId, promosOn);
  const activePromotions = promosOn ? allPromotions : [];
  const promoBranches = usePromotionBranches(negocioId, activePromotions.some((p) => (p.branchIds || []).length > 0));
  // Tipo de negocio -> terminología (businessProfileModel).
  const businessProfile = useBusinessProfile(negocioId);
  const { t, tl, g } = businessProfile;
  // Confirmación "Agendar en sobrehorario" (Fase 4/5).
  const [confirmAction, confirmDialog] = useConfirm();
  // Hora actual (para la línea roja de la agenda Día). Se actualiza cada minuto.
  const [nowMinutes, setNowMinutes] = useState(() => { const n = new Date(); return n.getHours() * 60 + n.getMinutes(); });
  useEffect(() => {
    const id = setInterval(() => { const n = new Date(); setNowMinutes(n.getHours() * 60 + n.getMinutes()); }, 60000);
    return () => clearInterval(id);
  }, []);
  const todayLocalStr = (() => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`; })();
  const notifPrompt = useNotifications({ uid: barberUser?.id, rol: 'barber', negocioId });
console.log('[BARBER] negocioId:', negocioId, '| barberUser:', barberUser);
  const { servicios: services } = useServicios(negocioId);

  const logout = logoutBarber;
  // ?tab=comisiones: viene de tocar un aviso de metas y bonos.
  const [activeTab, setActiveTab] = useState(() => {
    try {
      const url = new URL(window.location.href);
      const tab = url.searchParams.get('tab');
      if (tab !== 'comisiones') return "agenda";
      url.searchParams.delete('tab');
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
      return tab;
    } catch { return "agenda"; }
  });
  const [activeBarber, setActiveBarber] = useState(null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  // Registro de servicios (Nexus Control): modal y recarga de la lista.
  const [registroModalOpen, setRegistroModalOpen] = useState(false);
  const [registrosTick, setRegistrosTick] = useState(0);
  const [appointments, setAppointments] = useState([]);
  const [blockedSlots, setBlockedSlots] = useState([]); // Bloqueos administrativos
  const [selectedRange, setSelectedRange] = useState("Día"); // Día, Semana, Mes, Año
  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().split('T')[0]);
  const [triggerToast, toastNode] = useToasts();
  const [loading, setLoading] = useState(true);
  const [currentUser, setCurrentUser] = useState(null);
  const isFirebaseConfigured = !!(db);

  const [diaViewStyle, setDiaViewStyle] = useState("Calendario"); 

  // Listado de clientes: se carga recién cuando hace falta (al abrir agendar,
  // una cita, nuevo cliente o la pestaña de registros), no al abrir la app.
  // Cada profesional que abría la app leía TODOS los clientes del negocio.
  const [clientes, setClientes] = useState([]);
  const [needClientes, setNeedClientes] = useState(false);
  const clientesRef = useRef({ ready: false, list: [] });
  useEffect(() => {
    if (!negocioId || !needClientes) return;
    const ref = collection(db, 'negocios', negocioId, 'clientes');
    const unsub = onSnapshot(ref, (snap) => {
      const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      clientesRef.current = { ready: true, list };
      setClientes(list);
    });
    return () => unsub();
  }, [negocioId, needClientes]);
  // Para guardar: si la lista todavía no llegó, se lee una vez (evita duplicar clientes).
  const ensureClientes = async () => {
    if (clientesRef.current.ready) return clientesRef.current.list;
    setNeedClientes(true);
    const snap = await getDocs(collection(db, 'negocios', negocioId, 'clientes'));
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  };

  // Modales y estados de agendamiento premium
  const [isSlotModalOpen, setIsModalOpenSlot] = useState(false); // Modal Gestión de Horario (Al hacer click en slot)
  const [isBlockModalOpen, setIsBlockModalOpen] = useState(false); // Modal Bloquear Horario Administrativo
  const [isNewClientModalOpen, setIsNewClientModalOpen] = useState(false); // Modal Secundario "Nuevo Cliente"
  const [managingAppt, setManagingAppt] = useState(null); // Cita abierta en AppointmentManageModal
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  
  // Selección de slot temporal al hacer click en grilla
  const [tempSelectedTime, setTempSelectedTime] = useState("");

  // Campos de formulario Nuevo Cliente (Modal Secundario)
  const [newClientModalName, setNewClientModalName] = useState("");
  const [newClientModalPhone, setNewClientModalPhone] = useState("");
  const [newClientModalCountryCode, setNewClientModalCountryCode] = useState("+591");

  // Campos de formulario Bloqueo
  const [blockDate, setBlockDate] = useState("");
  const [blockStartTime, setBlockStartTime] = useState("");
  const [blockEndTime, setBlockEndTime] = useState("");
  const [blockReason, setBlockReason] = useState("");



  useEffect(() => {
      setLoading(false);
      }, []);

  // --- ACCESO A FIRESTORE CON FALLBACK SEGURO ---
  useEffect(() => {
    setLoading(false);
    }, []);

// --- PERFIL REAL DEL PROFESIONAL ---
useEffect(() => {
  if (!negocioId || !barberUser?.uidFirebase) return;
  const ref = doc(db, 'negocios', negocioId, 'profesionales', barberUser.uidFirebase);
  const unsub = onSnapshot(ref, (snap) => {
    if (snap.exists()) {
      setActiveBarber({ id: snap.id, ...snap.data() });
    } else {
      // El profesional fue eliminado: cerrar la sesión y volver al login.
      logout();
    }
    setLoading(false);
  });
  return () => unsub();
}, [negocioId, barberUser]);

// Sin la capacidad `permisosProfesional` todos usan los permisos por defecto.
const permisosPersonalizados = canUseCapability('permisosProfesional');
const staffPerms = useMemo(
  () => (permisosPersonalizados ? normalizeStaffPermissions(activeBarber?.permissions) : { ...DEFAULT_STAFF_PERMISSIONS }),
  [activeBarber, permisosPersonalizados],
);
const isVisibleAppt = (appt) => staffPerms.viewOthersAppointments || matchesBarber(appt, activeBarber?.id);
// Comisiones: permiso del profesional Y capacidad comercial `comisiones` del plan.
// (Negocios sin plan: `comisiones` es false por defecto -> la pestaña no aparece.)
const canSeeCommissions = staffPerms.viewCommissions && canUseCapability('comisiones');
// Registro de servicios (plan Nexus Control): siempre a su propio nombre.
useEffect(() => {
  if (isSlotModalOpen || isCreateModalOpen || managingAppt || isNewClientModalOpen || registroModalOpen || activeTab === 'registros') setNeedClientes(true);
}, [isSlotModalOpen, isCreateModalOpen, managingAppt, isNewClientModalOpen, registroModalOpen, activeTab]);
const canRegistrar = canUseCapability('registroServicios');
// Mostrar agenda (vistaAgenda). Apagada (Nexus Control): la pestaña Agenda no
// aparece y el inicio es "Servicios registrados". Si tampoco hay registro de
// servicios, la agenda se muestra igual (si no, no habría pantalla de inicio).
const hideAgenda = !canUseCapability('vistaAgenda') && canRegistrar;
const homeTab = hideAgenda ? "registros" : "agenda";
// La agenda no se pinta mientras carga el plan: así nunca aparece y se va.
const agendaTab = activeTab === "agenda" && !planLoading;
// Modo registros: "Registrar servicio" fijo abajo en celular y tablet, solo
// en Servicios (registros). En escritorio queda el botón normal arriba.
const showRegistrarBar = hideAgenda && activeTab === "registros";
useEffect(() => {
  if (activeTab === "comisiones" && !planLoading && !canSeeCommissions) setActiveTab(homeTab);
  if (activeTab === "rendimiento" && !staffPerms.viewFinancials) setActiveTab(homeTab);
  if (activeTab === "registros" && !planLoading && !canRegistrar) setActiveTab(homeTab);
  if (activeTab === "agenda" && !planLoading && hideAgenda) setActiveTab(homeTab);
}, [activeTab, staffPerms, canSeeCommissions, planLoading, canRegistrar, hideAgenda, homeTab]);

// --- RANGO DE FECHAS QUE MUESTRA LA PANTALLA (Día / Semana / Mes / Año) ---
// Mes incluye las 42 celdas de la grilla (días de meses vecinos). Solo se descarga este rango.
const barberRange = useMemo(() => {
  if (selectedRange === "Mes") return getMonthGridRange(selectedDate);
  const view = selectedRange === "Semana" ? 'semana' : selectedRange === "Año" ? 'año' : 'dia';
  return getPeriodRange(selectedDate, view);
}, [selectedRange, selectedDate]);
const rangeStart = barberRange.start;
const rangeEnd = barberRange.end;

// --- GANANCIAS DEL PERÍODO ANTERIOR (solo para "Crecimiento Estimado" en Rendimiento) ---
// "Mes" usa el mes calendario exacto (no la grilla de 42 días que usa la Agenda).
const comparisonView = selectedRange === "Semana" ? 'semana' : selectedRange === "Mes" ? 'mes' : selectedRange === "Año" ? 'año' : 'dia';
const [prevEarnings, setPrevEarnings] = useState(null);
useEffect(() => {
  if (!negocioId || activeTab !== 'rendimiento') return;
  let cancelled = false;
  const prevRange = getPreviousPeriodRange(selectedDate, comparisonView);
  // Solo completadas: es lo único que suma. Usa el índice (status, date) que ya usa Finanzas.
  getDocs(query(
    collection(db, 'negocios', negocioId, 'citas'),
    where('status', '==', STATUS.COMPLETED),
    where('date', '>=', prevRange.start),
    where('date', '<=', prevRange.end)
  ))
    .then((snap) => {
      if (cancelled) return;
      const total = snap.docs
        .map(d => d.data())
        .filter(c => matchesBarber(c, activeBarber?.id) && c.status === STATUS.COMPLETED)
        .reduce((sum, c) => sum + Number(c.price || 0), 0);
      setPrevEarnings(total);
    })
    .catch((err) => {
      console.error('[Rendimiento] error al leer el período anterior:', err);
      if (!cancelled) setPrevEarnings(null);
    });
  return () => { cancelled = true; };
}, [negocioId, activeTab, selectedDate, comparisonView, activeBarber?.id]);

// --- CITAS DEL NEGOCIO (TIEMPO REAL, SOLO EL PERÍODO VISIBLE) ---
// Un solo listener compartido por Agenda, Comisiones y Rendimiento (mismo selector y mismo rango).
// En Perfil no se usa: no hay listener de citas.
const citasTabActive = activeTab === "agenda" || activeTab === "comisiones" || activeTab === "rendimiento";
// Sin permiso para ver citas de otros, el profesional escucha solo las suyas
// (professionalId, barberId o barber, igual que matchesBarber) y las Pendientes
// sin asignar, en vez de todas las del negocio. Necesita índices compuestos
// (campo + date); si falta alguno, vuelve a escuchar todo (como antes) y lo avisa.
const soloPropias = !staffPerms.viewOthersAppointments && !!activeBarber?.id;
const [citasSinIndice, setCitasSinIndice] = useState(false);
const toAppt = (d) => {
  const data = d.data();
  return { id: d.id, ...data, service: getApptServiceName(data), status: data.status };
};
useEffect(() => {
  if (!negocioId || !citasTabActive) return;
  const citasRef = collection(db, 'negocios', negocioId, 'citas');
  const rango = [where('date', '>=', rangeStart), where('date', '<=', rangeEnd)];

  if (!soloPropias || citasSinIndice) {
    const unsub = onSnapshot(query(citasRef, ...rango), (snap) => {
      setAppointments(snap.docs.map(toAppt));
    });
    return () => unsub();
  }

  const myId = activeBarber.id;
  const partes = {};
  const unir = () => {
    const porId = new Map();
    Object.values(partes).forEach((lista) => lista.forEach((a) => porId.set(a.id, a)));
    setAppointments([...porId.values()]);
  };
  const filtros = [
    ['professionalId', myId],
    ['barberId', myId],
    ['barber', myId],
    ['professionalId', 'pending'], // Pendientes: el profesional las ve si puede hacer el servicio
  ];
  const unsubs = filtros.map(([campo, valor], i) => onSnapshot(
    query(citasRef, where(campo, '==', valor), ...rango),
    (snap) => { partes[i] = snap.docs.map(toAppt); unir(); },
    (err) => {
      console.warn(`[BARBER] falta índice citas(${campo}, date); se escuchan todas las citas.`, err?.message || err);
      setCitasSinIndice(true);
    },
  ));
  return () => unsubs.forEach((u) => u());
}, [negocioId, citasTabActive, rangeStart, rangeEnd, soloPropias, citasSinIndice, activeBarber?.id]); // eslint-disable-line react-hooks/exhaustive-deps

// --- HORARIOS BLOQUEADOS DEL NEGOCIO (TIEMPO REAL, MISMO RANGO) ---
// Solo la Agenda usa los bloqueos (grilla, crear cita, bloquear horario).
const bloqueosTabActive = activeTab === "agenda";
useEffect(() => {
  if (!negocioId || !bloqueosTabActive) return;
  const q = query(
    collection(db, 'negocios', negocioId, 'horariosBloqueados'),
    where('date', '>=', rangeStart),
    where('date', '<=', rangeEnd)
  );
  const unsub = onSnapshot(q, (snap) => {
    setBlockedSlots(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  });
  return () => unsub();
}, [negocioId, bloqueosTabActive, rangeStart, rangeEnd]);

// Para validar una fecha fuera del período cargado (ej. el modal permite elegir otra fecha):
// se consulta solo esa fecha.
const isDateLoaded = (date) => !!date && date >= rangeStart && date <= rangeEnd;
const fetchByDate = async (subcollection, date) => {
  const snap = await getDocs(query(collection(db, 'negocios', negocioId, subcollection), where('date', '==', date)));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};

  // --- AGENDAR NUEVA CITA ---
  const handleAddAppointment = async (e) => {
    e.preventDefault();

    if (!newClientName.trim()) {
      triggerToast(`Ingresa el nombre ${g('client', 'del', 'de la')} ${tl('client')}`, "error");
      return;
    }

    if (!newService) {
      triggerToast(`Selecciona ${g('service', 'un', 'una')} ${tl('service')}`, "error");
      return;
    }

    const blockConflict = blockedSlots.find(block => {
      if (block.barber !== activeBarber.id || block.date !== selectedDate) return false;
      const apptMin = convertTimeToMinutes(newTime);
      const startMin = convertTimeToMinutes(block.startTime);
      const endMin = convertTimeToMinutes(block.endTime);
      return apptMin >= startMin && apptMin < endMin;
    });

    if (blockConflict) {
      triggerToast(`Horario ocupado por bloqueo administrativo: ${blockConflict.reason}`, "error");
      return;
    }

    const duplicateAppt = appointments.find(appt =>
      matchesBarber(appt, activeBarber.id) &&
      appt.date === selectedDate &&
      appt.time === newTime &&
      appt.status !== "Cancelado" &&
      !isRegistro(appt)
    );

    if (duplicateAppt) {
      triggerToast(`${g('professional', 'Este', 'Esta')} ${tl('professional')} ya tiene una reserva agendada a esta hora.`, "error");
      return;
    }

    // Guarda o actualiza el cliente (igual que hace Admin), para que aparezca en
    // Clientes del panel aunque el barbero escriba un nombre nuevo directo aquí.
    let clientObj = (await ensureClientes()).find(c => (c.name || '').toLowerCase() === newClientName.trim().toLowerCase());
    if (!clientObj) {
      const slug = newClientName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
      clientObj = {
        id: `${slug || 'cliente'}-${Date.now()}`,
        name: newClientName.trim(),
        phone: 'N/A',
        visits: 1,
        totalSpent: 0,
        lastVisit: selectedDate,
        favoriteService: newService.name
      };
    } else {
      clientObj = { ...clientObj, visits: (clientObj.visits || 0) + 1, lastVisit: selectedDate };
    }
    try {
      await setDoc(doc(db, 'negocios', negocioId, 'clientes', clientObj.id), clientObj, { merge: true });
    } catch (err) {
      triggerToast('Error al guardar el cliente: ' + err.message, 'error');
    }

    const nowIso = new Date().toISOString();
    const newAppt = {
      clientId: clientObj.id,
      barber: activeBarber.id,
      professionalId: activeBarber.id,
      clientName: newClientName,
      service: newService.name,
      serviceName: newService.name,
      serviceId: newService.id || null,
      price: newService.price,
      commission: Number(newService.commission || 0),
      date: selectedDate,
      time: newTime,
      status: "confirmed",
      commissionPaid: false,
      paymentMethod: 'Pendiente',
      createdAt: nowIso,
      updatedAt: nowIso,
      notes: newNotes,
      branch: activeBarber.branch,
      bookedBy: 'barber'
    };


    if (!isFirebaseConfigured || !db || !negocioId) {
      triggerToast("Sin conexión al negocio, intenta de nuevo.", "error");
      return;
    }

    try {
      await addDoc(collection(db, 'negocios', negocioId, 'citas'), newAppt);
      triggerToast(`${t('appointment')} ${g('appointment', 'agendado', 'agendada')} correctamente`);
      notify(NotificationType.RESERVA_CREADA_BARBER, negocioId, { clientName: newAppt.clientName, time: newAppt.time }, barberUser?.id, barberUser?.id);
      reevaluatePending(negocioId, newAppt.date);
    } catch (err) {
      triggerToast(`Error al agendar ${g('appointment', 'el', 'la')} ${tl('appointment')}: ` + err.message, "error");
      return;
    }

    setNewClientName("");
    setNewNotes("");
    setSearchQuery("");
    setIsModalOpen(false);
  };

  // --- REGISTRAR NUEVO CLIENTE (MODAL SECUNDARIO) ---
  const handleCreateNewClient = async (e) => {
    e.preventDefault();
    if (!newClientModalName.trim()) {
      triggerToast(`Por favor, ingresa el nombre completo ${g('client', 'del', 'de la')} ${tl('client')}`, "error");
      return;
    }
    if (!newClientModalPhone.trim()) {
      triggerToast(`Por favor, ingresa el teléfono ${g('client', 'del', 'de la')} ${tl('client')}`, "error");
      return;
    }

    const formattedPhone = `${newClientModalCountryCode} ${newClientModalPhone.trim()}`;
    const phoneId = formattedPhone.replace(/[^0-9]/g, '');
    const phoneExists = (await ensureClientes()).some(c => c.phone === formattedPhone);

    if (phoneExists) {
      triggerToast(`Ya existe ${g('client', 'un', 'una')} ${tl('client')} ${g('client', 'registrado', 'registrada')} con ese número de teléfono`, "error");
      return;
    }

    const newClientObj = {
      id: phoneId,
      name: newClientModalName.trim(),
      phone: formattedPhone,
      visits: 0,
      totalSpent: 0,
      lastVisit: null,
      favoriteService: 'N/A'
    };

    try {
      await setDoc(doc(db, 'negocios', negocioId, 'clientes', phoneId), newClientObj, { merge: true });
    } catch (err) {
      triggerToast('Error al guardar el cliente: ' + err.message, 'error');
      return;
    }

    // Completar automáticamente en el formulario de la reserva actual
    setNewClientName(newClientObj.name);
    setSearchQuery(newClientObj.name);
    setShowDropdownDropdownClients(false);

    // Cerrar modal secundario
    setIsNewClientModalOpen(false);
    triggerToast(`${t('client')} ${newClientObj.name} ${g('client', 'guardado y seleccionado', 'guardada y seleccionada')}`);
  };

  // --- BLOQUEAR HORARIO ADMINISTRATIVO ---
  const handleAddBlockSlot = async (e) => {
    e.preventDefault();
    if (!blockReason.trim()) {
      triggerToast("Ingresa el motivo del bloqueo", "error");
      return;
    }

    const startMin = convertTimeToMinutes(blockStartTime);
    const endMin = convertTimeToMinutes(blockEndTime);

    if (startMin >= endMin) {
      triggerToast("La hora de inicio debe ser anterior a la hora de fin.", "error");
      return;
    }

    // Validar superposición con reservas existentes
    let citasDeLaFecha = appointments;
    if (!isDateLoaded(blockDate)) {
      try {
        citasDeLaFecha = await fetchByDate('citas', blockDate);
      } catch (err) {
        triggerToast(`No se pudo verificar ${g('appointment', 'los', 'las')} ${tl('appointments')} de esa fecha: ` + err.message, "error");
        return;
      }
    }
    const conflictAppt = citasDeLaFecha.find(appt => {
      if (appt.barber !== activeBarber.id || appt.date !== blockDate || appt.status === "Cancelado" || isRegistro(appt)) return false;
      const apptMin = convertTimeToMinutes(appt.time);
      return apptMin >= startMin && apptMin < endMin;
    });

    if (conflictAppt) {
      triggerToast(`Hay ${g('appointment', 'un', 'una')} ${tl('appointment')} existente con ${conflictAppt.clientName} en el rango seleccionado.`, "error");
      return;
    }

    const newBlock = {
      barber: activeBarber.id,
      barberId: activeBarber.id, // para que AdminApp lo reconozca en checkConflicts
      date: blockDate,
      startTime: blockStartTime,
      endTime: blockEndTime,
      reason: blockReason
    };

    if (!isFirebaseConfigured || !db || !negocioId) {
      triggerToast("Sin conexión al negocio, intenta de nuevo.", "error");
      return;
    }

    try {
      await addDoc(collection(db, 'negocios', negocioId, 'horariosBloqueados'), newBlock);
      reevaluatePending(negocioId, newBlock.date);
      triggerToast("Horario administrativo bloqueado");
    } catch (err) {
      triggerToast("Error al bloquear el horario: " + err.message, "error");
      return;
    }

    setBlockReason("");
    setIsBlockModalOpen(false);
  };

  const convertTimeToMinutes = (timeString) => {
    const [hrs, mins] = timeString.split(":").map(Number);
    return hrs * 60 + mins;
  };

  const updateStatus = async (apptId, nextStatus, paymentMethod) => {
    if (isInClosedCash(appointments.find(a => a.id === apptId))) { triggerToast(CLOSED_CASH_DELETE_MESSAGE, 'error'); return; }
    if (!canEditPart(staffPerms, 'editFinish')) { triggerToast(`No tienes permiso para cambiar el estado de ${g('appointment', 'los', 'las')} ${tl('appointments')}.`, 'error'); return; }
    try {
      const docRef = doc(db, 'negocios', negocioId, 'citas', apptId);
      const before = appointments.find(a => a.id === apptId);
      const payload = { status: nextStatus, updatedAt: new Date().toISOString(), ...paymentStampFields(before, nextStatus) };
      if (paymentMethod) payload.paymentMethod = paymentMethod;
      await updateDoc(docRef, payload);
      triggerToast(`${t('appointment')} ${g('appointment', 'marcado', 'marcada')} como ${normalizeStatus(nextStatus)}`);
    } catch (err) {
      triggerToast('Error al actualizar la cita: ' + err.message, 'error');
    }
  };

  const managingPerms = managingAppt && !matchesBarber(managingAppt, activeBarber?.id)
    ? { ...staffPerms, editAppointments: false, deleteAppointments: false, changeAppointmentClient: false }
    : staffPerms;
  const handleChangeManagingField = (field, value) => {
    setManagingAppt(prev => (prev ? { ...prev, [field]: value } : prev));
  };

  const handleSubmitManagingAppt = async (e) => {
    e.preventDefault();
    if (!managingAppt) return;
    // Construir el payload solo con los campos que Barber tiene permiso
    // de editar según permissions.js — sin hardcodear campo a campo.
    if (!managingPerms.editAppointments) { setManagingAppt(null); return; }
    const allowed = getEffectiveFieldPermissions('barber', managingPerms) || {};
    // Cita de una caja cerrada: solo cliente y notas (cashLock.js).
    const cashLocked = isInClosedCash(appointments.find(a => a.id === managingAppt.id));
    const payload = Object.entries(allowed)
      .filter(([field, canEdit]) => canEdit && (!cashLocked || CLOSED_CASH_EDITABLE.includes(field)))
      .reduce((acc, [field]) => {
        acc[field] = managingAppt[field] ?? '';
        return acc;
      }, {});
    if (Object.keys(payload).length === 0) {
      setManagingAppt(null);
      return;
    }
    // Cita original (antes de editar) para decir qué cambió en la notificación.
    const before = appointments.find(a => a.id === managingAppt.id);
    // Horario laboral (Fase 4/5): solo si cambió la hora o la duración.
    const timeChanged = 'time' in payload && payload.time !== before?.time;
    const durationChanged = 'duration' in payload && (Number(payload.duration) || 0) !== (Number(before?.duration) || 0);
    if ((timeChanged || durationChanged) && !(await confirmOutsideHours({ date: managingAppt.date, time: managingAppt.time, duration: Number(managingAppt.duration) || 30 }))) return;
    // Promociones: si cambian los servicios o la fecha, se recalculan.
    const merged = { ...before, ...payload };
    if (before && merged.status !== 'cancelled' && Array.isArray(merged.services) && merged.services.length && promoInputsChanged(before, merged)) {
      const conPromo = priceWithPromotions(merged.services, activePromotions, { date: merged.date, branch: merged.branch, branches: promoBranches });
      payload.services = conPromo.services;
      payload.price = conPromo.price;
      payload.promo = conPromo.promo || null;
    }
    const changes = describeAppointmentChanges(before, { ...before, ...payload }, { terms: businessProfile });
    try {
      await updateDoc(doc(db, 'negocios', negocioId, 'citas', managingAppt.id), { ...payload, ...('status' in payload ? paymentStampFields(before, payload.status) : {}), updatedAt: new Date().toISOString() });
      triggerToast(`${t('appointment')} ${g('appointment', 'actualizado', 'actualizada')}`);
      notify(
        payload.status === 'cancelled' ? NotificationType.RESERVA_CANCELADA : NotificationType.RESERVA_MODIFICADA,
        negocioId,
        { citaId: managingAppt.id, clientName: managingAppt.clientName, time: managingAppt.time, changes },
        barberUser?.id,
        barberUser?.id
      );
      reevaluatePending(negocioId, managingAppt.date);
    } catch (err) {
      triggerToast('Error al actualizar la cita: ' + err.message, 'error');
    }
    setManagingAppt(null);
  };

  // Fase 4/5: fuera del horario del negocio o del profesional. Con el permiso
  // "Agendar en sobrehorario" se puede confirmar; sin él, no se guarda.
  const confirmOutsideHours = async ({ date, time, duration }) => {
    const res = checkWorkingHours({ date, time, duration, businessSchedule: businessSettings?.schedule, closedDays: businessSettings?.closedDays, professional: activeBarber, terms: businessProfile });
    if (res.ok) return true;
    if (!staffPerms.overtimeAppointments) {
      triggerToast(`${res.message} No tienes permiso para agendar fuera del horario.`, 'error');
      return false;
    }
    return confirmAction({
      title: res.closed ? 'Día cerrado' : 'Está fuera del horario',
      subject: res.message,
      message: `¿Quieres agendar ${g('appointment', 'este', 'esta')} ${tl('appointment')} igual, en sobrehorario?`,
      irreversible: false,
      tone: 'primary',
      confirmLabel: 'Agendar en sobrehorario',
      cancelLabel: 'Volver',
    });
  };

  const handleBarberCreateReservation = async (draft) => {
    if (!staffPerms.createAppointments) { triggerToast('No tienes permiso para crear citas.', 'error'); return; }
    let bloqueosDeLaFecha = blockedSlots;
    if (!isDateLoaded(draft.date)) {
      try {
        bloqueosDeLaFecha = await fetchByDate('horariosBloqueados', draft.date);
      } catch (err) {
        triggerToast('No se pudo verificar los bloqueos de esa fecha: ' + err.message, 'error');
        return;
      }
    }
    const blockConflict = bloqueosDeLaFecha.find(block => {
      if (block.barber !== activeBarber.id || block.date !== draft.date) return false;
      const apptMin = convertTimeToMinutes(draft.time);
      const startMin = convertTimeToMinutes(block.startTime);
      const endMin = convertTimeToMinutes(block.endTime);
      return apptMin >= startMin && apptMin < endMin;
    });

    if (blockConflict) {
      triggerToast(`Horario ocupado por bloqueo administrativo: ${blockConflict.reason}`, 'error');
      return;
    }
    if (!(await confirmOutsideHours({ date: draft.date, time: draft.time, duration: Number(draft.duration) || 30 }))) return;

    // Guarda o actualiza el cliente (mismo criterio que Admin): si venía de la
    // lista (draft.clientId) solo suma una visita; si es nuevo, lo crea.
    let clientObj;
    const listaClientes = await ensureClientes();
    if (draft.clientId) {
      const existing = listaClientes.find(c => c.id === draft.clientId);
      clientObj = existing
        ? { ...existing, visits: (existing.visits || 0) + 1, lastVisit: draft.date }
        : { id: draft.clientId, name: draft.clientName, phone: draft.phone || 'N/A', visits: 1, totalSpent: 0, lastVisit: draft.date, favoriteService: draft.serviceName };
    } else {
      const phoneId = (draft.phone || '').replace(/[^0-9]/g, '');
      const slug = (draft.clientName || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
      const existingByName = listaClientes.find(c => (c.name || '').toLowerCase() === (draft.clientName || '').trim().toLowerCase());
      clientObj = existingByName
        ? { ...existingByName, visits: (existingByName.visits || 0) + 1, lastVisit: draft.date }
        : {
            id: phoneId || `${slug || 'cliente'}-${Date.now()}`,
            name: draft.clientName,
            phone: draft.phone || 'N/A',
            visits: 1,
            totalSpent: 0,
            lastVisit: draft.date,
            favoriteService: draft.serviceName
          };
    }
    try {
      await setDoc(doc(db, 'negocios', negocioId, 'clientes', clientObj.id), clientObj, { merge: true });
    } catch (err) {
      triggerToast('Error al guardar el cliente: ' + err.message, 'error');
    }

    const nowIso = new Date().toISOString();
    const newAppt = {
      clientId: clientObj.id,
      barber: activeBarber.id,
      professionalId: activeBarber.id,
      barberId: activeBarber.id,
      clientName: draft.clientName,
      clientPhone: (draft.phone || (clientObj.phone !== 'N/A' ? clientObj.phone : '') || ''),
      service: draft.serviceName,
      serviceName: draft.serviceName,
      serviceId: draft.serviceId,
      services: draft.services,
      price: draft.price,
      duration: draft.duration,
      date: draft.date,
      time: draft.time,
      status: 'confirmed',
      commissionPaid: false,
      paymentMethod: draft.paymentMethod,
      createdAt: nowIso,
      updatedAt: nowIso,
      notes: draft.notes || '',
      branch: activeBarber.branch,
      bookedBy: 'barber',
    };
    // Promociones del día y la sucursal, sobre el precio del profesional.
    const conPromo = priceWithPromotions(newAppt.services || [], activePromotions, { date: newAppt.date, branch: newAppt.branch, branches: promoBranches });
    if (conPromo.services.length) {
      newAppt.services = conPromo.services;
      newAppt.price = conPromo.price;
      if (conPromo.promo) newAppt.promo = conPromo.promo;
    }
    try {
      await addDoc(collection(db, 'negocios', negocioId, 'citas'), newAppt);
      triggerToast(`${t('appointment')} ${g('appointment', 'agendado', 'agendada')} correctamente`);
      notify(NotificationType.RESERVA_CREADA_BARBER, negocioId, { clientName: newAppt.clientName, time: newAppt.time }, barberUser?.id, barberUser?.id);
      reevaluatePending(negocioId, newAppt.date);
    } catch (err) {
      triggerToast('Error al agendar: ' + err.message, 'error');
    }
    setIsCreateModalOpen(false);
  };

  // Cobro de comisiones: el profesional registra que le pagaron las del
  // periodo seleccionado (incluye servicios registrados). Lo hace el backend,
  // igual que el pago del admin: en efectivo sale de la caja de su sucursal.
  const [collectOpen, setCollectOpen] = useState(false);

  const deleteAppointment = async (apptId) => {
    if (isInClosedCash(appointments.find(a => a.id === apptId))) { triggerToast(CLOSED_CASH_DELETE_MESSAGE, 'error'); return; }
    if (!staffPerms.deleteAppointments) { triggerToast('No tienes permiso para eliminar citas.', 'error'); return; }
    const targetAppt = appointments.find(a => a.id === apptId);
    try {
      await deleteDoc(doc(db, 'negocios', negocioId, 'citas', apptId));
      // Descuenta la visita del cliente (se había sumado al crear la cita).
      if (targetAppt?.clientId) {
        const clientDoc = (await ensureClientes()).find(c => c.id === targetAppt.clientId);
        if (clientDoc) {
          const newVisits = Math.max(0, (clientDoc.visits || 0) - 1);
          setDoc(doc(db, 'negocios', negocioId, 'clientes', clientDoc.id), { visits: newVisits }, { merge: true }).catch(() => {});
        }
      }
      triggerToast(`${t('appointment')} ${g('appointment', 'eliminado', 'eliminada')}`, "info");
      notify(NotificationType.RESERVA_CANCELADA, negocioId, { citaId: apptId, clientName: targetAppt?.clientName, time: targetAppt?.time }, barberUser?.id, barberUser?.id);
    } catch (err) {
      triggerToast('Error al eliminar la cita: ' + err.message, 'error');
    }
  };

  const handleDateChange = (days) => {
    const current = new Date(selectedDate + "T00:00:00");
    if (selectedRange === "Año") {
      current.setFullYear(current.getFullYear() + days);
    } else if (selectedRange === "Mes") {
      current.setMonth(current.getMonth() + days);
    } else if (selectedRange === "Semana") {
      current.setDate(current.getDate() + (days * 7));
    } else {
      current.setDate(current.getDate() + days);
    }
    setSelectedDate(current.toISOString().split('T')[0]);
  };

  // --- OBTENER RANGO SEMANAL ACTUAL (LUNES A DOMINGO) ---
  const currentWeekDays = useMemo(() => {
    const targetDate = new Date(selectedDate + "T00:00:00");
    const dayOfWeek = targetDate.getDay(); 
    const distanceToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    
    const monday = new Date(targetDate);
    monday.setDate(targetDate.getDate() + distanceToMonday);

    const days = [];
    for (let i = 0; i < 7; i++) {
      const day = new Date(monday);
      day.setDate(monday.getDate() + i);
      days.push(day.toISOString().split('T')[0]);
    }
    return days;
  }, [selectedDate]);

  // --- RESERVAS NUEVAS SIN VER (como los mensajes sin leer) ---
  // Cuentan las citas de este profesional que no creó él mismo.
  const myBarberId = activeBarber?.id || barberUser?.id || null;
  const isUnseenCountable = useMemo(
    () => (c) => !!myBarberId && matchesBarber(c, myBarberId) && c?.bookedBy !== 'barber',
    [myBarberId]
  );
  const unseenVisibleDates = useMemo(() => (
    selectedRange === "Día" ? [selectedDate] : selectedRange === "Semana" ? currentWeekDays : []
  ), [selectedRange, selectedDate, currentWeekDays]);
  // Solo cuenta citas de este profesional, así que solo se leen esas
  // (los mismos tres campos que mira matchesBarber).
  const unseenOwnFilters = useMemo(() => (
    myBarberId ? [['professionalId', myBarberId], ['barberId', myBarberId], ['barber', myBarberId]] : null
  ), [myBarberId]);
  const unseen = useUnseenAppointments({
    negocioId,
    userKey: barberUser?.id,
    enabled: !hideAgenda && !!myBarberId,
    isCountable: isUnseenCountable,
    agendaOpen: agendaTab,
    visibleDates: unseenVisibleDates,
    ownFilters: unseenOwnFilters,
  });

  // --- FILTRADO AVANZADO DE VISTAS (Día, Semana, Mes, Año) ---
  const filteredAppointments = useMemo(() => {
    return appointments.filter(appt => {
      if (!matchesBarber(appt, activeBarber.id)) return false;
      if (appt.status === 'cancelled') return false; // canceladas fuera de la agenda
      if (isRegistro(appt)) return false; // registros de servicio: sin horario, fuera de la agenda

      const targetDate = new Date(selectedDate + "T00:00:00");
      const apptDate = new Date(appt.date + "T00:00:00");

      if (selectedRange === "Día") {
        return appt.date === selectedDate;
      } 
      
      if (selectedRange === "Semana") {
        const mondayStr = currentWeekDays[0];
        const sundayStr = currentWeekDays[6];
        return appt.date >= mondayStr && appt.date <= sundayStr;
      } 
      
      if (selectedRange === "Mes") {
        return targetDate.getMonth() === apptDate.getMonth() && targetDate.getFullYear() === apptDate.getFullYear();
      }

      if (selectedRange === "Año") {
        return targetDate.getFullYear() === apptDate.getFullYear();
      }

      return true;
    }).sort((a, b) => a.time.localeCompare(b.time));
  }, [appointments, activeBarber, selectedRange, selectedDate, currentWeekDays]);

  // --- CÁLCULO DE COMISIONES DEL BARBERO SEGÚN PERIODO ---
  const commissionSummary = useMemo(() => {
    const barbtAppts = appointments.filter(appt => {
      if (!matchesBarber(appt, activeBarber.id)) return false;

      const targetDate = new Date(selectedDate + "T00:00:00");
      const apptDate = new Date(appt.date + "T00:00:00");

      if (selectedRange === "Día") {
        return appt.date === selectedDate;
      } 
      
      if (selectedRange === "Semana") {
        const mondayStr = currentWeekDays[0];
        const sundayStr = currentWeekDays[6];
        return appt.date >= mondayStr && appt.date <= sundayStr;
      } 
      
      if (selectedRange === "Mes") {
        return targetDate.getMonth() === apptDate.getMonth() && targetDate.getFullYear() === apptDate.getFullYear();
      }

      if (selectedRange === "Año") {
        return targetDate.getFullYear() === apptDate.getFullYear();
      }

      return true;
    });

    const finalizedAppts = barbtAppts.filter(a => a.status === STATUS.COMPLETED);
    // Del más reciente al más antiguo (fecha y hora).
    const ordenCita = (a) => `${a.date || ''} ${a.startTime || a.time || ''}`;
    const finalizedWithCommission = finalizedAppts
      .map(item => {
        const result = calculateCommissionForCita(item, activeBarber, services);

        return {
          ...item,
          commission: result.totalAmount
        };
      })
      .sort((a, b) => ordenCita(b).localeCompare(ordenCita(a)));
    // Cada servicio cuenta por separado (Corte + Barba = 2), igual que Analítica.
    const totalServicios = finalizedAppts.reduce((n, a) => n + Math.max(1, getServicesFromCita(a).length), 0);

    let comisionTotal = 0;
    let comisionPaid = 0;
    let sinConfigurar = 0;

    finalizedAppts.forEach(item => {
      const result = calculateCommissionForCita(item, activeBarber, services);
      if (!result.allConfigured) sinConfigurar += 1;
      comisionTotal += result.totalAmount;
      if (item.commissionPaid) comisionPaid += result.totalAmount;
    });

    const comisionPending = comisionTotal - comisionPaid;

    return {
      totalServicios,
      comisionTotal,
      comisionPagada: comisionPaid,
      comisionPendiente: comisionPending,
      serviciosSinComisionConfigurada: sinConfigurar,
      allFinalized: finalizedWithCommission
    };
  }, [appointments, activeBarber, selectedRange, selectedDate, currentWeekDays]);

  // Mismo periodo que filtra commissionSummary (Día / Semana / Mes / Año).
  const commissionPeriod = useMemo(() => {
    const [y, m] = selectedDate.split('-');
    if (selectedRange === "Semana") return { startDate: currentWeekDays[0], endDate: currentWeekDays[6] };
    if (selectedRange === "Mes") {
      const last = new Date(Number(y), Number(m), 0).getDate();
      return { startDate: `${y}-${m}-01`, endDate: `${y}-${m}-${String(last).padStart(2, '0')}` };
    }
    if (selectedRange === "Año") return { startDate: `${y}-01-01`, endDate: `${y}-12-31` };
    return { startDate: selectedDate, endDate: selectedDate };
  }, [selectedRange, selectedDate, currentWeekDays]);

  const pendingToCollect = useMemo(
    () => (commissionSummary.allFinalized || []).filter((item) => !item.commissionPaid && Number(item.commission) > 0),
    [commissionSummary],
  );
  const pendingToCollectAmount = pendingToCollect.reduce((sum, item) => sum + Number(item.commission || 0), 0);

  // Comisiones de productos (ventas donde figura en «Vendido por») e insumos
  // que se le descontarán. Las da el backend: el profesional no lee ventas
  // ni el historial de entregas.
  const [productComm, setProductComm] = useState(null);
  const [productCommTick, setProductCommTick] = useState(0);
  useEffect(() => {
    if (activeTab !== 'comisiones' || !canSeeCommissions) return undefined;
    let cancelled = false;
    getMyProductCommissions(commissionPeriod).then((r) => {
      if (!cancelled) setProductComm(r.ok ? r.data : null);
    });
    return () => { cancelled = true; };
  }, [activeTab, canSeeCommissions, commissionPeriod, productCommTick]);
  // Metas y bonos (capacidad `metasBonos`): avance del periodo y bonos ganados
  // sin cobrar. Lo calcula el backend (solo sus citas del periodo, guardado 2 min);
  // se pide al abrir Comisiones y después de cobrar.
  const metasOn = canUseCapability('metasBonos');
  const [myMeta, setMyMeta] = useState(null);
  useEffect(() => {
    if (activeTab !== 'comisiones' || !canSeeCommissions || !metasOn) return undefined;
    let cancelled = false;
    getMyMeta().then((r) => { if (!cancelled) setMyMeta(r.ok ? r.data : null); });
    return () => { cancelled = true; };
  }, [activeTab, canSeeCommissions, metasOn, productCommTick]);
  // Bonos que entran en este cobro: los ganados hasta el fin del periodo elegido.
  const bonosACobrar = (metasOn ? myMeta?.pendingBonuses || [] : []).filter((b) => String(b.reachedDate) <= commissionPeriod.endDate);
  const bonosACobrarTotal = bonosACobrar.reduce((t, b) => t + (Number(b.amount) || 0), 0);

  const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const productSales = productComm?.sales || [];
  const productPendingSales = productSales.filter((v) => !v.paid);
  const productDeductions = productComm?.pendingDeductions || [];
  const collectCount = pendingToCollect.length + productPendingSales.length + bonosACobrar.length;
  const collectGross = round2(pendingToCollectAmount + (productComm?.productsPending || 0) + bonosACobrarTotal);
  const collectDeducted = Math.min(round2(productComm?.pendingDeductionsTotal || 0), collectGross);
  const totalsWithProducts = {
    total: round2(commissionSummary.comisionTotal + (productComm?.productsTotal || 0) + bonosACobrarTotal),
    paid: round2(commissionSummary.comisionPagada + (productComm?.productsPaid || 0)),
    pending: round2(commissionSummary.comisionPendiente + (productComm?.productsPending || 0) + bonosACobrarTotal),
  };

  // --- DATOS OPERATIVOS Y GRÁFICOS SEGÚN PERIODO ---
  const performanceData = useMemo(() => {
    const barbtAppts = appointments.filter(appt => {
      if (!matchesBarber(appt, activeBarber.id) || appt.status !== STATUS.COMPLETED) return false;

      const targetDate = new Date(selectedDate + "T00:00:00");
      const apptDate = new Date(appt.date + "T00:00:00");

      if (selectedRange === "Día") {
        return appt.date === selectedDate;
      } 
      
      if (selectedRange === "Semana") {
        const mondayStr = currentWeekDays[0];
        const sundayStr = currentWeekDays[6];
        return appt.date >= mondayStr && appt.date <= sundayStr;
      } 
      
      if (selectedRange === "Mes") {
        return targetDate.getMonth() === apptDate.getMonth() && targetDate.getFullYear() === apptDate.getFullYear();
      }

      if (selectedRange === "Año") {
        return targetDate.getFullYear() === apptDate.getFullYear();
      }

      return true;
    });

    // Por servicio, no por cita: "Corte + Barba" suma 1 a Corte y 1 a Barba.
    const serviceDistribution = {};
    barbtAppts.forEach(appt => {
      const lista = getServicesFromCita(appt);
      const nombres = lista.length ? lista.map((s) => s?.serviceName || appt.service) : [appt.service];
      nombres.forEach((nombre) => { serviceDistribution[nombre] = (serviceDistribution[nombre] || 0) + 1; });
    });

    const pieData = Object.keys(serviceDistribution).map(key => ({
      name: key,
      value: serviceDistribution[key]
    }));

    const paymentDistribution = {};
    barbtAppts.forEach(appt => {
      paymentDistribution[appt.paymentMethod || "Efectivo"] = (paymentDistribution[appt.paymentMethod || "Efectivo"] || 0) + appt.price;
    });

    // De mayor a menor, para usar la misma escala de grises que el donut.
    const barData = Object.keys(paymentDistribution)
      .map(key => ({ name: key, monto: paymentDistribution[key] }))
      .sort((a, b) => b.monto - a.monto);

    const totalServicios = barbtAppts.reduce((n, a) => n + Math.max(1, getServicesFromCita(a).length), 0);
    const totalGanado = barbtAppts.reduce((sum, item) => sum + Number(item.price || 0), 0);
    const crecimientoPorcentaje = (prevEarnings && prevEarnings > 0)
      ? Math.round(((totalGanado - prevEarnings) / prevEarnings) * 1000) / 10
      : null; // null = sin datos del período anterior para comparar (no "0%", que engaña)

    return {
      pieData: pieData.length > 0 ? pieData : [{ name: "Ninguno", value: 1 }],
      barData: barData.length > 0 ? barData : [{ name: "Sin datos", monto: 0 }],
      totalServicios,
      totalGanado,
      crecimientoPorcentaje
    };
  }, [appointments, activeBarber, selectedRange, selectedDate, currentWeekDays, prevEarnings]);

  // Donut de servicios: de más a menos pedido, para que el gris más oscuro sea el principal.
  const pieSorted = useMemo(
    () => [...(performanceData.pieData || [])].sort((a, b) => b.value - a.value),
    [performanceData.pieData],
  );
  const renderUnifiedSelector = (showAlternator = false) => {
    return (
      <div className="flex flex-row items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center justify-center gap-2 w-full">
          {/* Selector de fecha con flechas estilizadas */}
          <div className="flex items-center bg-nexus-surface border border-nexus-border rounded-xl h-11 px-1 justify-between min-w-0">
            <button 
              type="button"
              onClick={() => handleDateChange(-1)} 
              aria-label="Periodo anterior"
              className="h-9 w-9 inline-flex items-center justify-center hover:bg-nexus-surface-hover rounded-lg text-nexus-primary transition-colors cursor-pointer"
            >
              <Icons.ChevronLeft className="w-5 h-5" />
            </button>
            
            <span className="text-sm font-semibold text-nexus-text px-3 min-w-[132px] text-center whitespace-nowrap nx-num" aria-live="polite">
              {selectedRange === "Año" ? (
                new Date(selectedDate + "T00:00:00").getFullYear()
              ) : selectedRange === "Mes" ? (
                MESES_NOMBRES[new Date(selectedDate + "T00:00:00").getMonth()] + " " + new Date(selectedDate + "T00:00:00").getFullYear()
              ) : selectedRange === "Semana" ? (
                (() => {
                  const start = new Date(currentWeekDays[0] + "T00:00:00");
                  const end = new Date(currentWeekDays[6] + "T00:00:00");
                  const startMonth = MESES_NOMBRES[start.getMonth()].slice(0, 3);
                  const endMonth = MESES_NOMBRES[end.getMonth()].slice(0, 3);
                  if (start.getFullYear() !== end.getFullYear()) return `${start.getDate()} ${startMonth} ${start.getFullYear()} – ${end.getDate()} ${endMonth} ${end.getFullYear()}`;
                  if (startMonth !== endMonth) return `${start.getDate()} ${startMonth} – ${end.getDate()} ${endMonth} ${end.getFullYear()}`;
                  return `${start.getDate()}–${end.getDate()} ${endMonth} ${end.getFullYear()}`;
                })()
              ) : (
                (() => {
                  const d = new Date(selectedDate + "T00:00:00");
                  return `${DIAS_SEMANA_NOMBRES[(d.getDay() + 6) % 7].slice(0, 3)}, ${d.getDate()} ${MESES_NOMBRES[d.getMonth()].slice(0, 3)} ${d.getFullYear()}`;
                })()
              )}
            </span>
            
            <button 
              type="button"
              onClick={() => handleDateChange(1)} 
              aria-label="Periodo siguiente"
              className="h-9 w-9 inline-flex items-center justify-center hover:bg-nexus-surface-hover rounded-lg text-nexus-primary transition-colors cursor-pointer"
            >
              <Icons.ChevronRight className="w-5 h-5" />
            </button>
          </div>

          {/* ALTERNADOR DE VISTA DÍA (Acoplado al extremo derecho) */}
          {showAlternator && selectedRange === "Día" && (
            <div className="flex bg-nexus-surface p-1 rounded-xl border border-nexus-border items-center gap-1 shrink-0 animate-fade-in">
              <button
                type="button"
                onClick={() => setDiaViewStyle("Calendario")}
                aria-label="Vista calendario"
                className={`h-9 w-9 inline-flex items-center justify-center rounded-lg transition-colors cursor-pointer ${
                  diaViewStyle === "Calendario" 
                    ? "bg-nexus-primary text-white" 
                    : "text-nexus-text-muted hover:text-nexus-text-secondary"
                }`}
                title="Vista Calendario"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M8 7V3m8 3V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                </svg>
              </button>
              <button
                type="button"
                onClick={() => setDiaViewStyle("Lista")}
                aria-label="Vista lista"
                className={`h-9 w-9 inline-flex items-center justify-center rounded-lg transition-colors cursor-pointer ${
                  diaViewStyle === "Lista" 
                    ? "bg-nexus-primary text-white" 
                    : "text-nexus-text-muted hover:text-nexus-text-secondary"
                }`}
                title="Vista Lista"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M4 6h16M4 12h16M4 18h16" />
                </svg>
              </button>
            </div>
          )}
        </div>
      </div>
    );
  };

  // Duración real de una cita en minutos (cita.duration o la suma de sus servicios).
  const apptDurationMin = (appt) => {
    const d = Number(appt?.duration);
    if (d > 0) return d;
    const fromServices = getServicesFromCita(appt).reduce((sum, s) => sum + (Number(s?.duration) || 0), 0);
    if (fromServices > 0) return fromServices;
    const svc = services.find(s => s.id === appt?.serviceId);
    return Number(svc?.duration) || 30;
  };

  // --- MANEJADOR DE CLIC EN UN SLOT VACÍO DE LA GRILLA ---
  const handleSlotClick = (timeStr, isBlocked, hasAppt) => {
    if (isBlocked || hasAppt) return; 
    setTempSelectedTime(timeStr);
    setIsModalOpenSlot(true); 
  };

  // Al recargar: esperar a que Firebase restaure la sesión antes de decidir
  // si mostrar la app o el login (evita el falso "tu sesión quedó inválida").
  if (authRestoring) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-nexus-background">
        <div className="flex items-center gap-2 text-sm text-nexus-text-secondary">
          <span className="inline-block h-5 w-5 animate-spin rounded-full border-2 border-nexus-primary border-t-transparent" role="status" aria-label="Cargando" />
          Cargando…
        </div>
      </div>
    );
  }

  if (!barberUser && sessionLimit) {
    return (
      <SessionLimitScreen
        sessions={sessionLimit}
        onChoose={chooseSessionToClose}
        onCancel={cancelSessionLimit}
      />
    );
  }

  if (!barberUser) {
    return (
      <BarberLoginPage
        onLogin={loginBarber}
        error={authError}
        loading={authLoading}
      />
    );
  }

  if (!activeBarber) {
    return <div style={{ background: '#F8FAFC', width: '100vw', height: '100vh' }} />;
  }

  if (isBlocked) {
    return <SuspendedScreen variant="staff" status={negocioStatus} onLogout={logout} />;
  }

  // Capacidad `appProfesionales`: el plan decide si el staff puede usar su panel.
  // Mientras carga el plan no se bloquea nada (pantalla vacía, igual que arriba);
  // si la lectura falla, useNegocioPlan resuelve el default (true) -> no se bloquea.
  if (planLoading) {
    return <div style={{ background: '#F8FAFC', width: '100vw', height: '100vh' }} />;
  }
  if (!canUseCapability('appProfesionales')) {
    return (
      <SuspendedScreen
        status="not_included"
        title="Acceso no incluido en el plan"
        message="El plan de este negocio no incluye el panel para profesionales. Consulta con el administrador del negocio."
        onLogout={logout}
      />
    );
  }

  return (
    <BusinessProfileContext.Provider value={businessProfile}>
    {confirmDialog}
    <NotificationPrompt {...notifPrompt} />
    <div className={`min-h-screen bg-nexus-background text-nexus-text flex flex-col font-sans select-none ${showRegistrarBar ? 'pb-40 md:pb-24 lg:pb-0' : 'pb-24 md:pb-0'}`}>
      <StaffAppBanner />

      {/* HEADER SUPERIOR */}
      {/* En "Servicios registrados" no: esa pantalla tiene sus propios periodos. */}
      {activeTab !== "perfil" && activeTab !== "registros" && (
        <header className="sticky top-0 z-40 bg-nexus-surface/95 backdrop-blur border-b border-nexus-border py-3 px-3 sm:px-4 w-full">
          <div className="w-full max-w-md mx-auto flex bg-nexus-background p-1 rounded-2xl border border-nexus-border items-center justify-between gap-1">
            {["Día", "Semana", "Mes", "Año"].map(range => (
              <button
                key={range}
                onClick={() => setSelectedRange(range)}
                aria-pressed={selectedRange === range}
                className={`flex-1 h-10 px-3 sm:px-4 rounded-xl text-sm font-semibold transition-colors duration-200 text-center select-none cursor-pointer ${
                  selectedRange === range 
                    ? "bg-nexus-primary text-white shadow-sm" 
                    : "text-nexus-text-secondary hover:text-nexus-text"
                }`}
              >
                {range}
              </button>
            ))}
          </div>
        </header>
      )}

      {/* AVISOS */}
      {toastNode}

      {/* CONTENEDOR PRINCIPAL */}
      <main className="flex-1 w-full max-w-5xl mx-auto p-4 sm:p-6 space-y-6">

        {loading ? (
          <div className="space-y-4 py-12">
            <div className="h-10 bg-nexus-surface-hover rounded-xl animate-pulse"></div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="h-24 bg-nexus-surface-hover rounded-2xl animate-pulse"></div>
              <div className="h-24 bg-nexus-surface-hover rounded-2xl animate-pulse"></div>
              <div className="h-24 bg-nexus-surface-hover rounded-2xl animate-pulse"></div>
              <div className="h-24 bg-nexus-surface-hover rounded-2xl animate-pulse"></div>
            </div>
            <div className="h-64 bg-nexus-surface-hover rounded-2xl animate-pulse"></div>
          </div>
        ) : (
          <>
            {/* ================= TAB 1: AGENDA ================= */}
            {activeTab === "agenda" && planLoading && <LoadingState />}
            {agendaTab && (
              <div className="space-y-5 animate-fade-in">
                
                {canRegistrar && (
                  <Button fullWidth size="lg" icon={ClipboardList} onClick={() => setRegistroModalOpen(true)}>
                    Registrar {tl('service')}
                  </Button>
                )}

                <UnseenDaysBar
                  byDate={unseen.byDate}
                  today={localDateStr()}
                  hiddenDates={unseenVisibleDates}
                  onOpenDate={(d) => { setSelectedRange("Día"); setSelectedDate(d); }}
                />

                {/* Header de la Agenda con el selector unificado */}
                {renderUnifiedSelector(true)}

                {selectedRange === "Día" && (
                  <ClosedDayBanner closedDays={businessSettings?.closedDays} date={selectedDate} branch={activeBarber?.branch || null} />
                )}

                {/* VISTA CONTEXTUAL PRINCIPAL */}
                {selectedRange === "Año" ? (
                  
                  /* ================= VISTA ANUAL SIMPLE ================= */
                  <BarberYearCards
                    title={`Reservas por mes (${new Date(selectedDate + "T00:00:00").getFullYear()})`}
                    unitLabel="Reservas"
                    countFor={(monthIndex) => {
                      const targetYear = new Date(selectedDate + "T00:00:00").getFullYear();
                      return appointments.filter(appt => {
                        if (!matchesBarber(appt, activeBarber.id) || isRegistro(appt)) return false;
                        const d = new Date(appt.date + "T00:00:00");
                        return d.getFullYear() === targetYear && d.getMonth() === monthIndex;
                      }).length;
                    }}
                  />

                ) : selectedRange === "Mes" ? (
                  
                  /* ================= VISTA MENSUAL: CALENDARIO TIPO GRILLA ================= */
                  <BarberMonthGrid
                    dateStr={selectedDate}
                    selected={selectedDate}
                    onPick={(dateStr) => {
                      setSelectedDate(dateStr);
                      triggerToast(`Día seleccionado: ${Number(dateStr.slice(8, 10))} de ${MESES_NOMBRES[new Date(dateStr + "T00:00:00").getMonth()]}`, "info");
                    }}
                    dotsFor={(dateStr) => [
                      ...appointments
                        .filter(appt => matchesBarber(appt, activeBarber.id) && appt.date === dateStr && appt.status !== 'cancelled' && !isRegistro(appt))
                        .map(appt => ({
                          key: appt.id,
                          className: appt.status === "Finalizado" ? "bg-nexus-success" : appt.status === "Confirmado" ? "bg-nexus-info" : "bg-nexus-warning",
                          title: `${appt.clientName}: ${appt.service}`,
                        })),
                      ...blockedSlots
                        .filter(block => block.barber === activeBarber.id && block.date === dateStr)
                        .map(block => ({ key: block.id, className: "bg-nexus-error", title: `Bloqueado: ${block.reason}` })),
                    ]}
                  />

                ) : selectedRange === "Semana" ? (
                  
                  /* ================= VISTA SEMANAL ================= */
                  <div className="space-y-4 animate-fade-in">
                    <div className="grid grid-cols-1 sm:grid-cols-7 gap-3">
                      {currentWeekDays.map((dayStr, idx) => {
                        const dayAppts = appointments.filter(appt => matchesBarber(appt, activeBarber.id) && appt.date === dayStr && appt.status !== 'cancelled' && !isRegistro(appt));
                        const isSelected = dayStr === selectedDate;
                        const dateObj = new Date(dayStr + "T00:00:00");

                        return (
                          <div 
                            key={dayStr}
                            onClick={() => setSelectedDate(dayStr)}
                            className={`rounded-2xl border p-3 flex flex-col justify-between min-h-[140px] cursor-pointer transition-all duration-200 ${
                              isSelected 
                                ? "bg-nexus-primary-soft border-nexus-primary shadow-sm"
                                : "bg-nexus-surface border-nexus-border hover:bg-nexus-surface-hover"
                            }`}
                          >
                            <div className="text-center border-b border-nexus-border pb-2 select-none">
                              <span className="block text-xs text-nexus-primary font-bold">{DIAS_SEMANA_NOMBRES[idx].slice(0,3)}</span>
                              <span className="block text-base font-bold text-nexus-text leading-none mt-1">{dateObj.getDate()}</span>
                            </div>

                            <div className="space-y-1.5 mt-2 flex-1 flex flex-col justify-end">
                              {dayAppts.length === 0 ? (
                                <span className="text-xs text-nexus-text-muted block text-center italic">Vacío</span>
                              ) : (
                                dayAppts.slice(0, 3).map((appt) => (
                                  <div 
                                    key={appt.id} 
                                    className={`text-xs font-bold p-1 rounded text-center truncate ${
                                      appt.status === "Finalizado" ? "bg-nexus-success-bg text-nexus-success-text" :
                                      appt.status === "Confirmado" ? "bg-nexus-info-bg text-nexus-info-text" :
                                      "bg-nexus-warning-bg text-nexus-warning-text"
                                    }`}
                                  >
                                    {appt.time} - {appt.clientName.split(" ")[0]}
                                  </div>
                                ))
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                ) : selectedRange === "Día" && diaViewStyle === "Calendario" ? (
                  
                  /* ================= VISTA DÍA: CALENDARIO (Fase 4) =================
                     Cada cita ocupa el alto de su duración (igual que la agenda del Admin).
                     48px por cada media hora. */
                  (() => {
                    const SLOT_PX = 48;
                    const PX_PER_MIN = SLOT_PX / 30;
                    const dateObj = new Date(selectedDate + "T00:00:00");
                    const dayName = DIAS_SEMANA_NOMBRES[(dateObj.getDay() + 6) % 7];
                    const dayAv = (activeBarber?.availability || []).find(a => a?.day === dayName);
                    const works = !!dayAv && dayAv.status === "Disponible";
                    const avStart = works ? convertTimeToMinutes(dayAv.start || "00:00") : null;
                    const avEnd = works ? convertTimeToMinutes(dayAv.end || "00:00") : null;
                    const dayAppts = filteredAppointments.filter(a => a.date === selectedDate);
                    const dayBlocks = blockedSlots.filter(b => b.barber === activeBarber.id && b.date === selectedDate);
                    const dayPendings = appointments.filter(a =>
                      isOpenPendingCita(a) && a.date === selectedDate && professionalCanDo(activeBarber, getCitaServiceIds(a))
                    );
                    // Rango visible: la jornada + cualquier cita o bloqueo fuera de ella (sobrehorario).
                    const starts = [], ends = [];
                    if (works) { starts.push(avStart); ends.push(avEnd); }
                    dayAppts.forEach(a => { const st = convertTimeToMinutes(a.time || "00:00"); starts.push(st); ends.push(st + apptDurationMin(a)); });
                    dayBlocks.forEach(b => { starts.push(convertTimeToMinutes(b.startTime)); ends.push(convertTimeToMinutes(b.endTime)); });
                    const hasGrid = starts.length > 0;
                    const gridStart = hasGrid ? Math.floor(Math.min(...starts) / 60) * 60 : 0;
                    const gridEnd = hasGrid ? Math.min(24 * 60, Math.ceil(Math.max(...ends) / 60) * 60 + 60) : 0;
                    const slots = [];
                    for (let m = gridStart; m < gridEnd; m += 30) slots.push(m);
                    const toTop = (min) => (min - gridStart) * PX_PER_MIN;
                    const fmt = (min) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
                    const inWorkHours = (min) => works && min >= avStart && min + 30 <= avEnd;
                    const showNow = selectedDate === todayLocalStr && nowMinutes >= gridStart && nowMinutes <= gridEnd;

                    return (
                  <div className="space-y-3 animate-fade-in">
                    {dayPendings.length > 0 && (
                      <div className="rounded-2xl border border-dashed border-nexus-warning/60 bg-nexus-warning-bg p-3 space-y-2">
                        <p className="text-sm font-semibold text-nexus-warning-text">
                          {dayPendings.length === 1 ? `Hay 1 reserva` : `Hay ${dayPendings.length} reservas`} sin {tl('professional')} {g('professional', 'asignado', 'asignada')} que puedes atender
                        </p>
                        {dayPendings.map(pa => (
                          <p key={pa.id} className="text-sm text-nexus-warning-text">
                            <span className="nx-num font-semibold">{pa.time}</span> · {pa.serviceName}
                          </p>
                        ))}
                      </div>
                    )}

                    {!hasGrid ? (
                      <div className="bg-nexus-surface border border-nexus-border rounded-2xl p-8 text-center">
                        <Icons.Calendar className="w-8 h-8 text-nexus-text-muted mx-auto mb-2" />
                        <p className="text-sm font-semibold text-nexus-text">No trabajas este día</p>
                      </div>
                    ) : (
                    <div className="bg-nexus-surface border border-nexus-border rounded-2xl overflow-hidden shadow-sm">
                      <div className="relative flex" style={{ height: slots.length * SLOT_PX }}>
                        {/* Columna de horas */}
                        <div className="relative w-16 shrink-0 border-r border-nexus-border bg-nexus-background/60">
                          {slots.map(m => (
                            <div key={m} style={{ height: SLOT_PX }} className="flex items-start justify-end pr-2 pt-1 border-b border-nexus-border/60">
                              <span className={`nx-num ${m % 60 === 0 ? 'text-sm font-semibold text-nexus-text-secondary' : 'text-xs text-nexus-text-muted'}`}>{fmt(m)}</span>
                            </div>
                          ))}
                          {showNow && (
                            <span
                              className="absolute right-0.5 z-20 -translate-y-1/2 rounded-full bg-nexus-error px-1.5 py-0.5 text-xs font-bold text-white nx-num shadow-sm"
                              style={{ top: toTop(nowMinutes) }}
                              title="Hora actual"
                            >
                              {fmt(nowMinutes)}
                            </span>
                          )}
                        </div>

                        {/* Columna de citas */}
                        <div className="relative flex-1 min-w-0">
                          {slots.map(m => (
                            inWorkHours(m) ? (
                              <button
                                type="button"
                                key={m}
                                style={{ height: SLOT_PX }}
                                onClick={() => handleSlotClick(fmt(m), false, false)}
                                aria-label={`Espacio libre a las ${fmt(m)}`}
                                className="group block w-full border-b border-nexus-border/50 hover:bg-nexus-primary-soft/60 cursor-pointer text-left px-3"
                              >
                                <span className="hidden group-hover:inline-flex items-center gap-1 text-xs font-semibold text-nexus-primary">
                                  <Icons.Plus className="w-3.5 h-3.5" /> {fmt(m)}
                                </span>
                              </button>
                            ) : (
                              <div key={m} style={{ height: SLOT_PX }} className="w-full border-b border-nexus-border/50 bg-nexus-border/30" aria-hidden="true" />
                            )
                          ))}

                          {dayBlocks.map(block => {
                            const st = convertTimeToMinutes(block.startTime);
                            const en = convertTimeToMinutes(block.endTime);
                            return (
                              <div
                                key={block.id}
                                style={{ top: toTop(st), height: Math.max(20, (en - st) * PX_PER_MIN) }}
                                className="absolute left-1 right-1 z-[5] rounded-lg border border-nexus-error/30 bg-nexus-error-bg text-nexus-error-text px-3 py-1 overflow-hidden"
                              >
                                <p className="text-sm font-semibold leading-5 flex items-center gap-1.5 min-w-0">
                                  <Icons.Lock className="w-4 h-4 shrink-0 text-nexus-error" />
                                  <span className="truncate">Bloqueado <span className="nx-num font-normal">{block.startTime}–{block.endTime}</span></span>
                                </p>
                                {block.reason && <p className="text-xs leading-4 truncate opacity-80">{block.reason}</p>}
                              </div>
                            );
                          })}

                          {dayAppts.map(appt => {
                            const st = convertTimeToMinutes(appt.time || "00:00");
                            const dur = apptDurationMin(appt);
                            const h = dur * PX_PER_MIN;
                            return (
                              <button
                                type="button"
                                key={appt.id}
                                onClick={() => setManagingAppt({ ...appt, services: appt.services && appt.services.length > 0 ? appt.services : getServicesFromCita(appt) })}
                                style={{ top: toTop(st), height: h }}
                                title={`${appt.time} · ${appt.clientName} · ${appt.serviceName || appt.service || ''}`}
                                className={`absolute left-1 right-1 z-[6] rounded-lg border shadow-sm px-3 ${h < 40 ? 'py-0.5 justify-center' : 'py-1.5'} flex flex-col items-start overflow-hidden text-left cursor-pointer transition-opacity ${getStatusCardClasses(appt.status)}`}
                              >
                                <span className="block w-full text-sm font-semibold leading-5 truncate">
                                  <span className="nx-num">{appt.time}</span> · {appt.clientName}
                                  {h < 40 && <span className="font-normal text-nexus-text-secondary"> · {appt.serviceName || appt.service}</span>}
                                </span>
                                {h >= 40 && (
                                  <span className="block w-full text-sm leading-5 truncate text-nexus-text-secondary">{appt.serviceName || appt.service}</span>
                                )}
                                {h >= 72 && (
                                  <span className="flex items-center gap-2 text-xs text-nexus-text-secondary mt-0.5">
                                    <span className="inline-flex items-center gap-1 nx-num"><Icons.Clock className="w-3.5 h-3.5" /> {dur} min</span>
                                    {staffPerms.viewFinancials && <span className="nx-num font-semibold text-nexus-text">{appt.price} Bs</span>}
                                    {appt.notes && <span className="truncate">Nota: {appt.notes}</span>}
                                  </span>
                                )}
                              </button>
                            );
                          })}

                          {showNow && (
                            <div className="absolute left-0 right-0 z-[15] border-t-2 border-nexus-error pointer-events-none" style={{ top: toTop(nowMinutes) }} aria-hidden="true" />
                          )}
                        </div>
                      </div>
                    </div>
                    )}
                  </div>
                    );
                  })()
                ) : (
                  /* ================= LISTADO DE CITAS ESTÁNDAR (Día-Lista) ================= */
                  <div className="space-y-3 animate-fade-in">
                    {filteredAppointments.length === 0 ? (
                      <div className="bg-nexus-surface border border-nexus-border rounded-2xl p-12 text-center flex flex-col items-center justify-center">
                        <Icons.Calendar className="w-10 h-10 text-nexus-text-muted mb-3" />
                        <h3 className="text-sm font-bold text-nexus-text">No hay {tl('appointments')} {g('appointment', 'registrados', 'registradas')}</h3>
                        <p className="text-xs text-nexus-text-muted mt-1 max-w-xs">
                          {selectedRange === "Día" && `No hay ${tl('appointments')} ${g('appointment', 'programados', 'programadas')} para hoy.`}
                        </p>
                      </div>
                    ) : (
                      filteredAppointments.map((appt) => (
                        <div 
                          key={appt.id} 
                          onClick={() => setManagingAppt({ ...appt, services: appt.services && appt.services.length > 0 ? appt.services : getServicesFromCita(appt) })}
                          className="bg-nexus-surface border border-nexus-border rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:border-nexus-primary/40 transition-colors duration-200 shadow-sm cursor-pointer"
                        >
                          <div className="flex items-center gap-4">
                            <div className="w-16 h-16 rounded-xl bg-nexus-background border border-nexus-border flex flex-col items-center justify-center shrink-0">
                              <span className="text-xs text-nexus-primary font-bold">Hora</span>
                              <span className="text-base font-bold text-nexus-text leading-none mt-1">{appt.time}</span>
                            </div>

                            <div>
                              <div className="flex items-center gap-2 flex-wrap">
                                <h4 className="font-bold text-nexus-text text-sm">{appt.clientName}</h4>
                                
                                <AppointmentStatusBadge status={appt.status} variant="barber" />
                              </div>
                              
                              <p className="text-xs text-nexus-text-secondary mt-1 font-medium">{appt.service}</p>
                              
                              {appt.notes && (
                                <p className="text-xs italic opacity-85 mt-1 bg-black/10 px-2 py-1 rounded-lg inline-block border border-black/5">
                                  Nota: {appt.notes}
                                </p>
                              )}

                              <div className="flex items-center gap-3 text-xs text-nexus-text-muted mt-2">
                                <span className="flex items-center gap-1 font-semibold text-nexus-text-secondary">
                                  <Icons.Clock className="w-3.5 h-3.5 text-nexus-text-muted" />
                                  {getServiceDuration(services, appt)}
                                </span>
                                <span>•</span>
                                {staffPerms.viewFinancials && <span className="text-nexus-success-text font-bold">{appt.price} Bs</span>}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center justify-between sm:justify-end gap-2 pt-3 sm:pt-0 border-t sm:border-0 border-nexus-border">
                            {appt.status !== "Finalizado" && (
                              <div className="flex gap-2">
                                {appt.status === "Confirmado" && (
                                  <button
                                  onClick={(e) => { e.stopPropagation(); updateStatus(appt.id, "completed"); }}
                                    className="px-4 py-1.5 bg-nexus-primary hover:bg-nexus-primary-hover text-white rounded-xl text-xs font-bold transition-colors shadow-md"
                                  >
                                    Finalizar
                                  </button>
                                )}
                              </div>
                            )}

                          
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}

            {/* ================= TAB 2: COMISIONES ================= */}
            {activeTab === "registros" && canRegistrar && (
              <div className="space-y-4 animate-fade-in">
                {/* Con la barra fija (modo registros), este botón solo en escritorio. */}
                <div className={showRegistrarBar ? 'hidden lg:block' : ''}>
                  <Button fullWidth size="lg" icon={ClipboardList} onClick={() => setRegistroModalOpen(true)}>
                    Registrar {tl('service')}
                  </Button>
                </div>
                <RegistrosPanel
                  calendarStyle="barber"
                  showPrices={!!staffPerms.viewFinancials}
                  showCommissions={!!canSeeCommissions}
                  professionals={activeBarber ? [activeBarber] : []}
                  services={services}
                  clients={clientes}
                  paymentMethods={businessSettings?.paymentMethods}
                  refreshKey={registrosTick}
                  onToast={triggerToast}
                />
              </div>
            )}

            {activeTab === "comisiones" && (
              <div className="space-y-6 animate-fade-in">
                {renderUnifiedSelector(false)}

                {metasOn && myMeta?.meta && <MetaProgressCard data={myMeta} services={services} />}

                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                  <div className="bg-nexus-surface border border-nexus-border rounded-2xl p-4 relative overflow-hidden">
                    <span className="block text-xs text-nexus-text-muted font-bold">{t('services')}</span>
                    <span className="block text-2xl font-bold text-nexus-text mt-1">{commissionSummary.totalServicios}</span>
                  </div>

                  <div className="bg-nexus-surface border border-nexus-border rounded-2xl p-4 relative overflow-hidden">
                    <span className="block text-xs text-nexus-text-muted font-bold">Comisión total</span>
                    <span className="block text-2xl font-bold text-nexus-text mt-1">{totalsWithProducts.total} Bs</span>
                  </div>

                  <div className="bg-nexus-surface border border-nexus-border rounded-2xl p-4 relative overflow-hidden">
                    <span className="block text-xs text-nexus-text-muted font-bold">Pagada</span>
                    <span className="block text-2xl font-bold text-nexus-text mt-1">{totalsWithProducts.paid} Bs</span>
                  </div>

                  <div className="bg-nexus-surface border border-nexus-border rounded-2xl p-4 relative overflow-hidden">
                    <span className="block text-xs text-nexus-text-muted font-bold">Pendiente</span>
                    <span className="block text-2xl font-bold text-nexus-text mt-1">{totalsWithProducts.pending} Bs</span>
                  </div>
                </div>

                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="min-w-0 text-base font-bold text-nexus-text truncate">{t('services')}</h3>
                    {collectCount > 0 && (
                      <Button size="sm" icon={Icons.Check} onClick={() => setCollectOpen(true)}>
                        {`Cobrar todo (${collectCount})`}
                      </Button>
                    )}
                  </div>

                  <div className="space-y-2.5">
                    {commissionSummary.allFinalized.length === 0 ? (
                      <div className="bg-nexus-surface border border-nexus-border rounded-2xl p-12 text-center">
                        <Icons.Dollar className="w-10 h-10 text-nexus-text-muted mx-auto mb-2" />
                        <span className="text-sm font-bold text-nexus-text-secondary block">No hay comisiones generadas</span>
                        <p className="text-xs text-nexus-text-muted mt-1">Completa {tl('appointments')} de la agenda para registrar su comisión.</p>
                      </div>
                    ) : (
                      commissionSummary.allFinalized.map((item) => (
                        <div 
                          key={item.id} 
                          className="bg-nexus-surface border border-nexus-border rounded-2xl p-4 flex items-center justify-between gap-4"
                        >
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-nexus-text text-xs">{item.clientName}</span>
                              <span className="text-xs text-nexus-primary bg-nexus-primary-soft px-2 py-0.5 rounded-md font-bold">
                                {item.service}
                              </span>
                            </div>
                            <div className="text-xs text-nexus-text-muted mt-1">
                              {fechaCorta(item.date)} · {item.paymentMethod || "Efectivo"}
                            </div>
                          </div>

                          <div className="flex items-center gap-3">
                            <div className="text-right">
                              <span className="block text-sm font-bold text-nexus-text">Bs {item.commission}</span>
                              <span className={`text-xs font-bold ${item.commissionPaid ? "text-nexus-text-muted" : "text-nexus-warning-text"}`}>
                                {item.commissionPaid ? "Pagada" : "Pendiente"}
                              </span>
                            </div>

                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {bonosACobrar.length > 0 && (
                  <div className="space-y-2.5">
                    <h3 className="text-base font-bold text-nexus-text">Bonos</h3>
                    {bonosACobrar.map((b) => (
                      <div key={b.id} className="bg-nexus-success-bg border border-nexus-success/40 rounded-2xl p-4 flex items-center justify-between gap-4">
                        <div className="min-w-0">
                          <span className="block font-bold text-nexus-text text-xs truncate">Bono meta {b.periodLabel}</span>
                          <span className="block text-xs text-nexus-success-text mt-1">{fechaCorta(b.reachedDate)}</span>
                        </div>
                        <div className="text-right shrink-0">
                          <span className="block text-sm font-bold text-nexus-text">Bs {b.amount}</span>
                          <span className="text-xs font-bold text-nexus-warning-text">Pendiente</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {productSales.length > 0 && (
                  <div className="space-y-2.5">
                    <h3 className="text-base font-bold text-nexus-text">Comisiones de productos</h3>
                    {productSales.map((v) => (
                      <div key={v.id} className="bg-nexus-surface border border-nexus-border rounded-2xl p-4 flex items-center justify-between gap-4">
                        <div className="min-w-0">
                          <span className="block font-bold text-nexus-text text-xs truncate">
                            {v.items.map((i) => `${i.name} ×${i.qty}`).join(', ')}
                          </span>
                          <span className="block text-xs text-nexus-text-muted mt-1">{fechaCorta(v.date)} · Venta</span>
                        </div>
                        <div className="text-right shrink-0">
                          <span className="block text-sm font-bold text-nexus-text">Bs {v.commissionTotal}</span>
                          <span className={`text-xs font-bold ${v.paid ? "text-nexus-text-muted" : "text-nexus-warning-text"}`}>
                            {v.paid ? "Pagada" : "Pendiente"}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {productDeductions.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="flex items-baseline justify-between gap-3">
                      <h3 className="text-base font-bold text-nexus-text">Insumos descontados</h3>
                      <span className="text-sm font-bold text-nexus-text">−{round2(productComm?.pendingDeductionsTotal)} Bs</span>
                    </div>
                    <div className="bg-nexus-surface border border-nexus-border rounded-2xl divide-y divide-nexus-border">
                      {productDeductions.map((d) => (
                        <div key={d.id} className="p-4 flex items-center justify-between gap-4">
                          <span className="min-w-0 truncate text-xs font-bold text-nexus-text">
                            {d.productName}{d.qty > 1 ? ` ×${d.qty}` : ''}
                            <span className="block font-normal text-nexus-text-muted mt-1">{fechaCorta(d.date)}</span>
                          </span>
                          <span className="shrink-0 text-sm font-bold text-nexus-text">{d.amount} Bs</span>
                        </div>
                      ))}
                    </div>
                    <p className="text-xs text-nexus-text-muted">Se descuenta de tus comisiones al cobrarlas.</p>
                  </div>
                )}

              </div>
            )}

            {/* ================= TAB 3: RENDIMIENTO ================= */}
            {activeTab === "rendimiento" && (
              <div className="space-y-6 animate-fade-in">
                {renderUnifiedSelector(false)}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="bg-nexus-surface border border-nexus-border rounded-2xl p-5 flex items-center justify-between">
                    <div>
                      <span className="text-xs text-nexus-text-muted font-bold">{`${t('services')} ${g('service', 'completados', 'completadas')}`}</span>
                      <span className="block text-3xl font-bold text-nexus-text mt-1">{performanceData.totalServicios}</span>
                    </div>
                    <div className="w-12 h-12 rounded-xl bg-nexus-primary-soft flex items-center justify-center text-nexus-primary">
                      <Icons.Scissors className="w-6 h-6" />
                    </div>
                  </div>

                  <div className="bg-nexus-surface border border-nexus-border rounded-2xl p-5 flex items-center justify-between">
                    <div>
                      <span className="text-xs text-nexus-text-muted font-bold">Total facturado</span>
                      <span className="block text-3xl font-bold text-nexus-text mt-1">{performanceData.totalGanado} Bs</span>
                    </div>
                    <div className="w-12 h-12 rounded-xl bg-nexus-primary-soft flex items-center justify-center text-nexus-primary">
                      <Icons.Dollar className="w-6 h-6" />
                    </div>
                  </div>

                  <div className="bg-nexus-surface border border-nexus-border rounded-2xl p-5 flex items-center justify-between">
                    <div>
                      <span className="text-xs text-nexus-text-muted font-bold">
                        Crecimiento
                      </span>
                      <span className="block text-3xl font-bold text-nexus-text mt-1">
                        {performanceData.crecimientoPorcentaje === null
                          ? '—'
                          : `${performanceData.crecimientoPorcentaje > 0 ? '+' : ''}${performanceData.crecimientoPorcentaje}%`}
                      </span>
                    </div>
                    <div className="w-12 h-12 rounded-xl bg-nexus-primary-soft flex items-center justify-center text-nexus-primary">
                      <Icons.TrendingUp className="w-6 h-6" />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="bg-nexus-surface border border-nexus-border rounded-3xl p-5 space-y-4">
                    <div>
                      <h4 className="text-sm font-bold text-nexus-text">Ingresos por método de pago (Bs)</h4>
                    </div>
                    <div className="h-64">
                      {performanceData.totalServicios === 0 ? (
                        <div className="h-full flex items-center justify-center text-xs text-nexus-text-muted">
                          Sin transacciones en este periodo
                        </div>
                      ) : (
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={performanceData.barData} margin={{ top: 10, right: 10, left: -20, bottom: 5 }}>
                            <XAxis dataKey="name" stroke="#94a3b8" fontSize={11} tickLine={false} />
                            <YAxis stroke="#94a3b8" fontSize={11} tickLine={false} />
                            <Tooltip contentStyle={{ backgroundColor: '#FFFFFF', borderColor: '#E9EDF2', borderRadius: '12px', fontSize: '11px' }} />
                            <Bar dataKey="monto" fill={nexusChartColors.primary} radius={[8, 8, 0, 0]}>
                              {performanceData.barData.map((entry, index) => (
                                <Cell key={`cell-${index}`} fill={PIE_COLORS[index % PIE_COLORS.length]} />
                              ))}
                            </Bar>
                          </BarChart>
                        </ResponsiveContainer>
                      )}
                    </div>
                  </div>

                  <div className="bg-nexus-surface border border-nexus-border rounded-3xl p-5 space-y-4">
                    <div>
                      <h4 className="text-sm font-bold text-nexus-text">{t('services')} más {g('service', 'pedidos', 'pedidas')}</h4>
                    </div>
                    <div className="h-64 flex items-center justify-center relative">
                      {performanceData.totalServicios === 0 ? (
                        <div className="h-full flex items-center justify-center text-xs text-nexus-text-muted">
                          Sin {tl('services')} en este periodo
                        </div>
                      ) : (
                        <>
                          <ResponsiveContainer width="100%" height="100%">
                            <PieChart>
                              <Pie
                                data={pieSorted}
                                cx="50%"
                                cy="50%"
                                innerRadius={60}
                                outerRadius={85}
                                paddingAngle={5}
                                dataKey="value"
                              >
                                {pieSorted.map((entry, index) => (
                                  <Cell key={`cell-${index}`} fill={PIE_COLORS[index % PIE_COLORS.length]} />
                                ))}
                              </Pie>
                              <Tooltip contentStyle={{ backgroundColor: '#FFFFFF', borderColor: '#E9EDF2', borderRadius: '12px', fontSize: '11px' }} />
                            </PieChart>
                          </ResponsiveContainer>
                          <div className="absolute flex flex-col items-center">
                            <span className="text-2xl font-bold text-nexus-text">{performanceData.totalServicios}</span>
                            <span className="text-xs text-nexus-text-muted font-bold">en total</span>
                          </div>
                        </>
                      )}
                    </div>
                    {performanceData.totalServicios > 0 && (
                      <div className="flex flex-wrap gap-x-3 gap-y-1.5 justify-center pt-1">
                        {pieSorted.map((entry, index) => (
                          <div key={entry.name} className="flex items-center gap-1.5 text-xs text-nexus-text-secondary">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: PIE_COLORS[index % PIE_COLORS.length] }}
                            />
                            <span className="font-semibold text-nexus-text">{entry.name}</span>
                            <span className="text-nexus-text-muted">({entry.value})</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

              </div>
            )}

            {/* ================= TAB 4: PERFIL ================= */}
            {activeTab === "perfil" && (
              <div className="max-w-md mx-auto bg-nexus-surface border border-nexus-border rounded-3xl p-6 space-y-6 text-center animate-fade-in shadow-lg relative overflow-hidden">
                <div className="absolute top-0 left-0 w-full h-24 bg-gradient-to-b from-nexus-primary/10 to-transparent"></div>

                <div className="relative pt-6">
                  <label
                    className={`relative inline-block rounded-full ${uploadingAvatar ? 'cursor-wait' : 'cursor-pointer'}`}
                    aria-label="Cambiar foto de perfil"
                    title="Cambiar foto"
                  >
                    <input
                      type="file"
                      accept="image/*"
                      className="sr-only"
                      disabled={uploadingAvatar}
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (!file) return;
                        setUploadingAvatar(true);
                        try {
                          await uploadMyAvatar(file);
                          triggerToast('Foto actualizada.');
                        } catch (err) {
                          triggerToast(err.message || 'No se pudo subir la foto.', 'error');
                        } finally {
                          setUploadingAvatar(false);
                        }
                      }}
                    />
                    <Avatar
                      src={activeBarber.avatar}
                      name={activeBarber.name}
                      className={`w-24 h-24 rounded-full mx-auto object-cover border-4 border-nexus-primary/20 shadow-xl ${uploadingAvatar ? 'opacity-50' : ''}`}
                      textClassName="text-3xl"
                    />
                    <span className="absolute bottom-0 right-0 flex h-8 w-8 items-center justify-center rounded-full border-2 border-nexus-surface bg-nexus-primary text-white shadow">
                      {uploadingAvatar
                        ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
                        : <Camera className="h-4 w-4" aria-hidden="true" />}
                    </span>
                  </label>

                  <h3 className="text-xl font-bold tracking-tight text-nexus-text mt-4">{activeBarber.name} </h3>
                  <span className="text-xs text-nexus-primary font-bold">{activeBarber.role}</span>
                  {activeBarber.branch && <p className="text-xs text-nexus-text-muted mt-1">{activeBarber.branch}</p>}
                </div>

                {canUseCapability('linkPersonalProfesional') && (
                  <PersonalBookingLink url={buildPersonalBookingUrl(negocioId, activeBarber.id)} onToast={triggerToast} />
                )}

                <ActiveSessions />

                <div className="space-y-3 pt-4">
                  <button
                    onClick={logout}
                    className="w-full py-3 px-4 bg-nexus-error-bg hover:opacity-80 border border-nexus-error/30 text-nexus-error-text font-bold text-sm rounded-xl transition-all flex items-center justify-center gap-2"
                   >
                    <LogOut className="w-4 h-4" />
                    Cerrar sesión
                  </button>
                </div>
              </div>
            )}
          </>
        )}

      </main>

      {/* Debajo de md va justo encima de la barra de pestañas (que allí es fija);
          de md a lg esa barra ya no es fija y esta queda abajo de todo. */}
      {showRegistrarBar && (
        <RegistrarServicioBar
          label={`Registrar ${tl('service')}`}
          onClick={() => setRegistroModalOpen(true)}
          position="bottom-[calc(3.375rem+1px+max(0.375rem,env(safe-area-inset-bottom)))] pb-3 md:bottom-0 md:pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        />
      )}

      {registroModalOpen && activeBarber && (
        <RegistrarServicioModal
          services={services}
          fixedProfessional={activeBarber}
          clients={clientes}
          paymentMethods={businessSettings?.paymentMethods}
          promotions={activePromotions}
          branches={promoBranches}
          onRegistered={() => setRegistrosTick(n => n + 1)}
          onClose={() => setRegistroModalOpen(false)}
          onToast={triggerToast}
          hideClientPhone={!staffPerms.viewClientPhone}
        />
      )}

      {/* BOTÓN FLOTANTE "+" DE AGENDA */}
      {agendaTab && staffPerms.createAppointments && (
        <button 
          onClick={() => {
            setTempSelectedTime("");
            setIsCreateModalOpen(true); 
          }}
          className="fixed bottom-24 right-5 md:bottom-8 md:right-8 w-14 h-14 bg-nexus-primary hover:bg-nexus-primary-hover text-white rounded-full flex items-center justify-center shadow-lg active:scale-95 transition-all z-40 border border-white/10"
          title={`Agendar ${g('appointment', 'Nuevo', 'Nueva')} ${t('appointment')}`}
        >
          <Icons.Plus className="w-7 h-7" />
        </button>
      )}

      {/* ================= MODAL DE GESTIÓN DE HORARIO (Fase 4: ventana estándar) ================= */}
      <Modal
        open={isSlotModalOpen}
        onClose={() => setIsModalOpenSlot(false)}
        title="Gestión de horario"
        description={`Espacio de las ${tempSelectedTime}`}
        size="sm"
      >
        <div className="space-y-2.5">
          {staffPerms.createAppointments && (
            <Button
              fullWidth
              size="lg"
              icon={Icons.Calendar}
              onClick={() => {
                setIsModalOpenSlot(false);
                setIsCreateModalOpen(true); 
              }}
            >
              {g('appointment', 'Nuevo', 'Nueva')} {tl('appointment')}
            </Button>
          )}
          <Button
            fullWidth
            size="lg"
            variant="danger-soft"
            icon={Icons.Lock}
            onClick={() => {
              setBlockDate(selectedDate);
              setBlockStartTime(tempSelectedTime);
              const endMin = Math.min(convertTimeToMinutes(tempSelectedTime) + 60, 23 * 60 + 59);
              setBlockEndTime(`${String(Math.floor(endMin / 60)).padStart(2, '0')}:${String(endMin % 60).padStart(2, '0')}`);
              setIsModalOpenSlot(false);
              setIsBlockModalOpen(true); 
            }}
          >
            Bloquear este espacio
          </Button>
          <Button fullWidth variant="ghost" onClick={() => setIsModalOpenSlot(false)}>Cancelar</Button>
        </div>
      </Modal>

      {/* ================= MODAL DE BLOQUEO ADMINISTRATIVO (Fase 4: ventana estándar) ================= */}
      <Modal
        open={isBlockModalOpen}
        onClose={() => setIsBlockModalOpen(false)}
        title="Bloquear horario"
        description={`Para: ${activeBarber.name}`}
        size="sm"
        footer={(
          <>
            <Button variant="secondary" onClick={() => setIsBlockModalOpen(false)} fullWidth className="sm:w-auto">Cancelar</Button>
            <Button type="submit" form="barber-block-form" fullWidth className="sm:w-auto">Bloquear horario</Button>
          </>
        )}
      >
        <form id="barber-block-form" onSubmit={handleAddBlockSlot} className="space-y-4">
          <Field label="Fecha" required>
            <Input type="date" value={blockDate} onChange={(e) => setBlockDate(e.target.value)} required />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Hora inicio" required>
              <Input type="time" value={blockStartTime} onChange={(e) => setBlockStartTime(e.target.value)} required className="nx-num" />
            </Field>
            <Field label="Hora fin" required>
              <Input type="time" value={blockEndTime} onChange={(e) => setBlockEndTime(e.target.value)} required className="nx-num" />
            </Field>
          </div>
          <Field label="Motivo del bloqueo" required>
            <Input type="text" value={blockReason} onChange={(e) => setBlockReason(e.target.value)} placeholder="Ej: Reunión, Almuerzo, Descanso" required />
          </Field>
        </form>
      </Modal>

      {/* ================= MODAL: COBRAR COMISIONES ================= */}
      {collectOpen && (
        <CommissionPayModal
          who="staff"
          professional={activeBarber}
          amount={collectGross}
          deducted={collectDeducted}
          periodLabel={commissionPeriod.startDate === commissionPeriod.endDate
            ? fechaCorta(commissionPeriod.startDate)
            : `${fechaCorta(commissionPeriod.startDate)} – ${fechaCorta(commissionPeriod.endDate)}`}
          paymentMethods={businessSettings?.paymentMethods || ['Efectivo', 'QR', 'Transferencia', 'Tarjeta']}
          onPay={(method) => collectMyCommissions({ ...commissionPeriod, method })}
          onClose={() => { setCollectOpen(false); setProductCommTick((n) => n + 1); }}
        />
      )}

      {/* ================= MODAL: CREAR NUEVA CITA (compartido con Admin) ================= */}
      {isCreateModalOpen && (
        <AppointmentCreateModal
          services={services}
          professionals={[]}
          clients={clientes}
          initialDate={selectedDate}
          initialTime={tempSelectedTime || "12:00"}
          fixedProfessional={activeBarber}
          hideClientPhone={!staffPerms.viewClientPhone}
          onClose={() => setIsCreateModalOpen(false)}
          onSubmit={handleBarberCreateReservation}
        />
      )}

      {/* ================= MODAL: GESTIONAR CITA (compartido con Admin) ================= */}
      {managingAppt && (
        <AppointmentManageModal
          appointment={managingAppt}
          role="barber"
          services={services}
          professionals={activeBarber ? [activeBarber] : []}
          clients={clientes}
        staffPermissions={managingPerms}
        showPrices={staffPerms.viewFinancials}
          hideClientPhone={!staffPerms.viewClientPhone}
          paymentMethods={businessSettings.paymentMethods}
          onClose={() => setManagingAppt(null)}
          onChangeField={handleChangeManagingField}
          onSubmit={handleSubmitManagingAppt}
          onDelete={deleteAppointment}
          onTransition={(nextStatus, paymentMethod) => {
            updateStatus(managingAppt.id, nextStatus, paymentMethod);
            setManagingAppt(prev => (prev ? { ...prev, status: nextStatus, paymentMethod: paymentMethod || prev.paymentMethod } : prev));
          }}
        />
      )}

      {/* ================= MODAL SECUNDARIO: NUEVO CLIENTE ================= */}
      {isNewClientModalOpen && (
        <div className="fixed inset-0 z-[60] bg-black/85 backdrop-blur-md flex items-center justify-center p-4">
          <div className="bg-nexus-surface border border-nexus-border rounded-3xl max-w-sm w-full p-6 space-y-4 shadow-xl relative animate-fade-in">
            <div className="flex justify-between items-center">
              <div>
                <h3 className="text-base font-bold text-nexus-text">{g('client', 'Nuevo', 'Nueva')} {t('client')}</h3>
              </div>
              <button 
                onClick={() => setIsNewClientModalOpen(false)}
                className="p-1.5 hover:bg-nexus-surface-hover rounded-lg text-nexus-text-secondary transition-colors"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleCreateNewClient} className="space-y-4">
              <div className="space-y-1">
                <label className="text-xs text-nexus-primary font-bold">Nombre completo *</label>
                <input 
                  type="text" 
                  value={newClientModalName}
                  onChange={(e) => setNewClientModalName(e.target.value)}
                  placeholder="Ej: Carlos Eduardo Siles"
                  className="w-full bg-nexus-background border border-nexus-border rounded-xl px-3.5 py-2.5 text-sm text-nexus-text placeholder-nexus-text-muted focus:outline-none focus:border-nexus-primary transition-colors"
                  required
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs text-nexus-primary font-bold">Teléfono *</label>
                <div className="flex gap-2">
                  <select
                    value={newClientModalCountryCode}
                    onChange={(e) => setNewClientModalCountryCode(e.target.value)}
                    className="bg-nexus-background border border-nexus-border rounded-xl px-2 py-2 text-xs text-nexus-text focus:outline-none focus:border-nexus-primary"
                  >
                    <option value="+591">🇧🇴 +591</option>
                    <option value="+54">🇦🇷 +54</option>
                    <option value="+56">🇨🇱 +56</option>
                    <option value="+51">🇵🇪 +51</option>
                    <option value="+57">🇨🇴 +57</option>
                    <option value="+1">🇺🇸 +1</option>
                    <option value="+34">🇪🇸 +34</option>
                  </select>
                  <input 
                    type="tel"
                    pattern="[0-9]*"
                    inputMode="numeric"
                    value={newClientModalPhone}
                    onChange={(e) => setNewClientModalPhone(e.target.value.replace(/\D/g, ""))}
                    placeholder="Número de celular"
                    className="flex-1 bg-nexus-background border border-nexus-border rounded-xl px-3.5 py-2.5 text-sm text-nexus-text placeholder-nexus-text-muted focus:outline-none focus:border-nexus-primary transition-colors"
                    required
                  />
                </div>
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setIsNewClientModalOpen(false)}
                  className="flex-1 py-3 bg-nexus-background border border-nexus-border hover:bg-nexus-surface-hover text-nexus-text-secondary font-bold text-sm rounded-xl transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="flex-1 py-3 bg-nexus-primary hover:bg-nexus-primary-hover text-white font-bold text-sm rounded-xl transition-colors shadow-md"
                >
                  Guardar {t('client')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* BOTTOM NAVIGATION DE ESTILO MÓVIL */}
      <nav className="fixed bottom-0 left-0 right-0 z-40 bg-nexus-surface border-t border-nexus-border flex justify-around py-1.5 px-2 pb-[max(0.375rem,env(safe-area-inset-bottom))] shadow-[0_-4px_20px_rgba(15,23,42,0.08)] md:static md:shadow-none md:max-w-md md:mx-auto md:pb-6 md:pt-4">
        {[
          { id: "agenda", label: "Agenda", icon: Icons.Calendar },
          ...(canRegistrar ? [{ id: "registros", label: t('services'), icon: ClipboardList }] : []),
          { id: "comisiones", label: "Comisiones", icon: Icons.Dollar },
          { id: "rendimiento", label: "Rendimiento", icon: Icons.TrendingUp },
          { id: "perfil", label: "Perfil", icon: Icons.User }
        ].filter(tab => (tab.id !== "agenda" || !hideAgenda) && (tab.id !== "comisiones" || canSeeCommissions) && (tab.id !== "rendimiento" || staffPerms.viewFinancials)).map(tab => {
          const TabIcon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              aria-current={isActive ? 'page' : undefined}
              className="flex flex-col items-center justify-center gap-1 min-w-16 min-h-12 px-2 transition-colors duration-150 group cursor-pointer"
            >
              <span className="relative inline-flex">
                <TabIcon className={`w-5 h-5 transition-all ${
                  isActive 
                    ? "text-nexus-primary scale-110" 
                    : "text-nexus-text-muted group-hover:text-nexus-text-secondary"
                }`} />
                {tab.id === "agenda" && unseen.total > 0 && (
                  <span
                    className="absolute -top-2 -right-3 min-w-5 h-5 px-1 inline-flex items-center justify-center rounded-full bg-nexus-primary text-white text-[11px] font-bold nx-num ring-2 ring-nexus-surface"
                    aria-label={`${unseen.total} reservas nuevas sin ver`}
                  >
                    {unseen.total > 99 ? '99+' : unseen.total}
                  </span>
                )}
              </span>
              <span className={`text-xs font-semibold transition-colors ${
                isActive ? "text-nexus-primary" : "text-nexus-text-muted"
              }`}>
                {tab.label}
              </span>
            </button>
          );
        })}
      {/*<button
  onClick={logout}
  className="flex flex-col items-center gap-1 p-2 text-slate-500 hover:text-rose-400 transition-colors cursor-pointer"
>
  <LogOut size={16} />
  <span className="text-xs font-bold">Salir</span>
      </button>*/}
      </nav>

    </div>
    </BusinessProfileContext.Provider>
  );
}
