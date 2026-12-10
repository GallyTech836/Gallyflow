// AnalyticsSection.jsx
//
// Reutiliza el selector de período/sucursal que ya existe en AdminApp
// (agendaView/selectedDate/selectedBranch). El PIN lo pide AdminApp antes de
// mostrar el módulo (PinGate, compartido con los demás módulos bloqueados);
// aquí solo llega el token de la sesión para las llamadas de /api/finance.

import { useState, useMemo, useEffect } from 'react';
import { collection, query, where, getDocs } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, ResponsiveContainer } from 'recharts';
import { getServicesFromCita } from '../../shared/appointments/serviceSelection';
import PuntoEquilibrio from '../finanzas/PuntoEquilibrio';
import { amountOfCita } from '../../shared/cash/cashModel';
import { isRegistro } from '../../shared/registros/registroModel';
import { getFinanceOverview, getFinanceCommissionDetail, payFinanceCommission } from './financeApi';
import CommissionPayModal from '../cash/CommissionPayModal';
import InactiveClientsModal from './InactiveClientsModal';
import { useBusinessTerms } from '../../shared/businessProfiles/useBusinessProfile';

const CHANNEL_LABELS = {
  admin: 'Admin',
  client: 'Link público',
  barber: 'App Barber',
  assistant: 'WhatsApp',
};

const DIA_MS = 24 * 60 * 60 * 1000;

function parseISODate(dateStr) {
  return new Date(dateStr + 'T12:00:00');
}
function formatISODate(d) {
  return d.toISOString().slice(0, 10);
}

function isDateInSelectedRange(dateStr, selectedDate, agendaView) {
  if (!dateStr) return false;
  const date = parseISODate(dateStr);
  const refDate = parseISODate(selectedDate);

  if (agendaView === 'dia') return dateStr === selectedDate;

  if (agendaView === 'semana') {
    const day = refDate.getDay();
    const diff = refDate.getDate() - day + (day === 0 ? -6 : 1);
    const startOfWeek = new Date(refDate);
    startOfWeek.setDate(diff);
    startOfWeek.setHours(0, 0, 0, 0);
    const endOfWeek = new Date(startOfWeek);
    endOfWeek.setDate(startOfWeek.getDate() + 6);
    endOfWeek.setHours(23, 59, 59, 999);
    return date >= startOfWeek && date <= endOfWeek;
  }
  if (agendaView === 'mes') {
    return date.getFullYear() === refDate.getFullYear() && date.getMonth() === refDate.getMonth();
  }
  if (agendaView === 'año') {
    return date.getFullYear() === refDate.getFullYear();
  }
  return false;
}

function getRangeBounds(selectedDate, agendaView) {
  const refDate = parseISODate(selectedDate);
  if (agendaView === 'dia') return { startDate: selectedDate, endDate: selectedDate };
  if (agendaView === 'semana') {
    const day = refDate.getDay();
    const diff = refDate.getDate() - day + (day === 0 ? -6 : 1);
    const start = new Date(refDate);
    start.setDate(diff);
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    return { startDate: formatISODate(start), endDate: formatISODate(end) };
  }
  if (agendaView === 'mes') {
    const start = new Date(refDate.getFullYear(), refDate.getMonth(), 1);
    const end = new Date(refDate.getFullYear(), refDate.getMonth() + 1, 0);
    return { startDate: formatISODate(start), endDate: formatISODate(end) };
  }
  const start = new Date(refDate.getFullYear(), 0, 1);
  const end = new Date(refDate.getFullYear(), 11, 31);
  return { startDate: formatISODate(start), endDate: formatISODate(end) };
}

// Misma fórmula que la caja y Finanzas: precio final de la cita.
const ingresoDeCita = (cita) => amountOfCita(cita);

// Lecturas de Analítica guardadas en memoria mientras la app está abierta.
// Al cambiar de pestaña el componente se desmonta y, al volver, se leían otra
// vez los últimos 30 días (y el histórico, si se había calculado).
//  - 30 días: 10 min. Las citas del período abierto (en vivo) se mezclan
//    encima, así que lo de hoy no queda atrasado.
//  - Histórico: 30 min. Se puede volver a calcular con el botón.
const RECIENTES_MS = 10 * 60 * 1000;
const HISTORICO_MS = 30 * 60 * 1000;
const lecturasGuardadas = new Map();
function leerGuardado(clave, ttl) {
  const hit = lecturasGuardadas.get(clave);
  return hit && Date.now() - hit.at < ttl ? hit.docs : null;
}
function guardar(clave, docs) {
  lecturasGuardadas.set(clave, { at: Date.now(), docs });
  if (lecturasGuardadas.size > 20) lecturasGuardadas.delete(lecturasGuardadas.keys().next().value);
}

// Firma corta de las citas completadas (id + monto): si cambia, el backend no
// reutiliza el resumen financiero que tenía guardado.
function firmaCitas(citas) {
  let h = 5381;
  let total = 0;
  const partes = citas.map((c) => `${c.id}:${ingresoDeCita(c)}`).sort();
  for (const p of partes) for (let i = 0; i < p.length; i++) h = ((h << 5) + h + p.charCodeAt(i)) | 0;
  citas.forEach((c) => { total += ingresoDeCita(c); });
  return `${citas.length}-${Math.round(total * 100)}-${(h >>> 0).toString(36)}`;
}

// `basic` (plan Nexus Control, capacidad registroServicios): vista sencilla de
// dinero (bruto, comisiones calculadas/pendientes/pagadas, importe para el
// negocio y detalle por profesional) con los mismos /finance/*. Oculta
// "Canales de reservas" y "Nuevos/recurrentes". Sin `basic`, igual que siempre.
// (Hoy sin uso: AdminApp ya no la activa.)
//
// `registros` (modo registros: agenda oculta + registro de servicios, Nexus
// Control): la Analítica normal, pero hablando de servicios registrados en vez
// de reservas, sin "Canales de reservas" ni las tarjetas de clientes.
export default function AnalyticsSection({ financeToken = null, onFinanceExpired, onOpenFinanzas, finanzas = false, reservations, barbers, agendaView, selectedDate, selectedBranch, negocioId, paymentMethods = [], branches = [], basic = false, registros = false, clients = [], businessName = '' }) {
  const terms = useBusinessTerms();
  const [financeSummary, setFinanceSummary] = useState(null);
  const [financeCommissions, setFinanceCommissions] = useState([]);
  const [expandedBarberId, setExpandedBarberId] = useState(null);
  const [commissionDetail, setCommissionDetail] = useState(null);
  // Histórico completo: NO se carga solo, únicamente al pulsar "Calcular histórico".
  const [historyDocs, setHistoryDocs] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  // Últimos 30 días (solo si el período seleccionado no los cubre ya).
  const [recent30Docs, setRecent30Docs] = useState(null);

  const { startDate, endDate } = useMemo(() => getRangeBounds(selectedDate, agendaView), [selectedDate, agendaView]);

  const hace30dias = useMemo(() => formatISODate(new Date(Date.now() - 30 * DIA_MS)), []);
  const hoyStr = useMemo(() => formatISODate(new Date()), []);

  const claveHistorico = `${negocioId}|${selectedBranch}|historico`;
  // Al cambiar de negocio o sucursal, el histórico calculado deja de valer
  // (si ya se había calculado hace poco para esa sucursal, se reutiliza).
  useEffect(() => {
    setHistoryDocs(leerGuardado(claveHistorico, HISTORICO_MS));
    setHistoryError('');
    setShowInactive(false);
  }, [negocioId, selectedBranch, claveHistorico]);

  // "Activos 30 días": consulta acotada a los últimos 30 días. Si el período seleccionado
  // ya los cubre (p. ej. Año actual), se reutilizan las citas ya cargadas: 0 lecturas extra.
  const cubre30d = startDate <= hace30dias && endDate >= hoyStr;
  useEffect(() => {
    // Modo registros: las tarjetas de clientes no se muestran, no se lee nada.
    if (registros || !negocioId || !selectedBranch || cubre30d) return;
    const clave = `${negocioId}|${selectedBranch}|30d|${hace30dias}|${hoyStr}`;
    const guardado = leerGuardado(clave, RECIENTES_MS);
    if (guardado) { setRecent30Docs(guardado); return; }
    let cancelled = false;
    getDocs(query(
      collection(db, 'negocios', negocioId, 'citas'),
      where('branch', '==', selectedBranch),
      where('date', '>=', hace30dias),
      where('date', '<=', hoyStr)
    ))
      .then((snap) => {
        const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        guardar(clave, docs);
        if (!cancelled) setRecent30Docs(docs);
      })
      .catch((err) => { console.error('[Analítica] error al leer últimos 30 días:', err); if (!cancelled) setRecent30Docs([]); });
    return () => { cancelled = true; };
  }, [registros, negocioId, selectedBranch, cubre30d, hace30dias, hoyStr]);

  const activos30dRecientes = useMemo(() => {
    let fuente = cubre30d ? reservations : recent30Docs;
    if (!fuente) return null;
    if (!cubre30d && reservations?.length) {
      // Lo guardado puede tener hasta 10 min: encima van las citas en vivo del período.
      const porId = new Map(fuente.map((r) => [r.id, r]));
      reservations.forEach((r) => { if (r?.id) porId.set(r.id, r); });
      fuente = [...porId.values()];
    }
    const claves = new Set();
    fuente.forEach((r) => {
      if (r.status !== 'completed' || !r.date || r.date < hace30dias) return;
      const key = r.clientId || r.clientPhone;
      if (key) claves.add(key);
    });
    return claves.size;
  }, [cubre30d, reservations, recent30Docs, hace30dias]);

  async function handleCalcularHistorico() {
    if (!negocioId || !selectedBranch) return;
    setHistoryLoading(true);
    setHistoryError('');
    try {
      const snap = await getDocs(query(
        collection(db, 'negocios', negocioId, 'citas'),
        where('branch', '==', selectedBranch),
        where('status', '==', 'completed')
      ));
      const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      guardar(claveHistorico, docs);
      setHistoryDocs(docs);
    } catch (err) {
      console.error('[Analítica] error al calcular histórico:', err);
      setHistoryError('No se pudo calcular el histórico. Intenta de nuevo.');
    } finally {
      setHistoryLoading(false);
    }
  }

    // Citas del período. Las canceladas siguen guardadas, pero no cuentan
  // en reservas, canales ni ingresos: se muestran aparte como "Canceladas".
  const todasEnRango = useMemo(() => {
    return (reservations || []).filter((r) => {
      if (!isDateInSelectedRange(r?.date, selectedDate, agendaView)) return false;
      if (selectedBranch && r.branch !== selectedBranch) return false;
      return true;
    });
  }, [reservations, selectedDate, agendaView, selectedBranch]);
  const citasEnRango = useMemo(() => todasEnRango.filter((r) => r.status !== 'cancelled'), [todasEnRango]);
  const canceladasEnRango = todasEnRango.length - citasEnRango.length;

  const completadas = useMemo(() => citasEnRango.filter((r) => r.status === 'completed'), [citasEnRango]);
  const firmaCompletadas = useMemo(() => firmaCitas(completadas), [completadas]);
  // Modo registros: servicios registrados del período (sin anulados) y anulados.
  const registrosEnRango = useMemo(() => citasEnRango.filter(isRegistro).length, [citasEnRango]);
  const anuladosEnRango = useMemo(() => todasEnRango.filter((r) => isRegistro(r) && r.status === 'cancelled').length, [todasEnRango]);

  const performance = useMemo(() => {
    const ingresosGenerados = completadas.reduce((sum, r) => sum + ingresoDeCita(r), 0);
    const clientesUnicos = new Set(completadas.map((r) => r.clientId || r.clientPhone).filter(Boolean));

    // Nuevos vs recurrentes necesita el histórico: null hasta que se pulse "Calcular histórico".
    let nuevos = null, recurrentes = null;
    if (historyDocs) {
      nuevos = 0;
      recurrentes = 0;
      const clientesPrevios = new Set();
      historyDocs.forEach((r) => {
        if (r.status === 'completed' && r.date < startDate) {
          if (r.clientId) clientesPrevios.add(r.clientId);
          if (r.clientPhone) clientesPrevios.add(r.clientPhone);
        }
      });
      clientesUnicos.forEach((key) => {
        if (clientesPrevios.has(key)) recurrentes += 1; else nuevos += 1;
      });
    }

    return {
      reservas: citasEnRango.length,
      completadas: completadas.length,
      clientesAtendidos: clientesUnicos.size,
      clientesNuevos: nuevos,
      clientesRecurrentes: recurrentes,
      ingresosGenerados,
    };
  }, [citasEnRango, completadas, historyDocs, startDate]);

  // Promociones usadas en el período (citas finalizadas con `promo`).
  const promoStats = useMemo(() => {
    const stats = {};
    completadas.forEach((cita) => {
      const p = cita?.promo;
      if (!p?.id) return;
      if (!stats[p.id]) stats[p.id] = { id: p.id, name: p.name || 'Promoción', type: p.type, usos: 0, descuento: 0, ingreso: 0 };
      stats[p.id].usos += 1;
      stats[p.id].descuento += Number(p.discount || 0);
      stats[p.id].ingreso += Number(cita.price || 0);
    });
    return Object.values(stats).sort((a, b) => b.usos - a.usos);
  }, [completadas]);

  const serviciosStats = useMemo(() => {
    const stats = {};
    completadas.forEach((cita) => {
      getServicesFromCita(cita).forEach((s) => {
        const key = s.serviceId || s.serviceName;
        if (!stats[key]) stats[key] = { serviceName: s.serviceName, reservas: 0, ingreso: 0, duracionTotal: 0 };
        stats[key].reservas += 1;
        stats[key].ingreso += Number(s.price || 0);
        stats[key].duracionTotal += Number(s.duration || 0);
      });
    });
    const totalIngreso = Object.values(stats).reduce((sum, s) => sum + s.ingreso, 0);
    return Object.values(stats)
      .map((s) => ({
        ...s,
        precioPromedio: s.reservas > 0 ? s.ingreso / s.reservas : 0,
        duracionPromedio: s.reservas > 0 ? s.duracionTotal / s.reservas : 0,
        participacion: totalIngreso > 0 ? (s.ingreso / totalIngreso) * 100 : 0,
      }))
      .sort((a, b) => b.ingreso - a.ingreso);
  }, [completadas]);

  const canalesStats = useMemo(() => {
    const stats = {};
    citasEnRango.forEach((cita) => {
      const canal = cita.bookedBy || 'desconocido';
      stats[canal] = (stats[canal] || 0) + 1;
    });
    const total = citasEnRango.length;
    return Object.entries(stats)
      .map(([canal, cantidad]) => ({
        canal,
        label: CHANNEL_LABELS[canal] || 'Desconocido',
        cantidad,
        porcentaje: total > 0 ? (cantidad / total) * 100 : 0,
      }))
      .sort((a, b) => b.cantidad - a.cantidad);
  }, [citasEnRango]);

  const clientsById = useMemo(
    () => new Map((Array.isArray(clients) ? clients : []).filter((c) => c?.id).map((c) => [c.id, c])),
    [clients],
  );

  const clientesStats = useMemo(() => {
    // Activos 30 días: siempre disponible (consulta acotada). Total histórico y "sin volver"
    // requieren el histórico completo: null hasta pulsar "Calcular histórico".
    if (!historyDocs) {
      return { totalHistorico: null, activos30d: activos30dRecientes, sinVolver30d: null };
    }
    const todosCompletados = historyDocs.filter((r) => r.status === 'completed');
    const clientesHistoricos = new Set(todosCompletados.map((r) => r.clientId || r.clientPhone).filter(Boolean));

    const ultimaVisitaPorCliente = new Map();
    // Datos de la última cita finalizada de cada cliente (para la lista "sin volver").
    const ultimaCitaPorCliente = new Map();
    const visitasPorCliente = new Map();
    todosCompletados.forEach((r) => {
      const key = r.clientId || r.clientPhone;
      if (!key) return;
      visitasPorCliente.set(key, (visitasPorCliente.get(key) || 0) + 1);
      if (!ultimaVisitaPorCliente.has(key) || r.date > ultimaVisitaPorCliente.get(key)) {
        ultimaVisitaPorCliente.set(key, r.date);
        ultimaCitaPorCliente.set(key, r);
      }
    });

    let activos30d = 0, sinVolver30d = 0;
    const sinVolverLista = [];
    ultimaVisitaPorCliente.forEach((ultimaFecha, key) => {
      if (ultimaFecha >= hace30dias) { activos30d += 1; return; }
      sinVolver30d += 1;
      const cita = ultimaCitaPorCliente.get(key) || {};
      // Nombre y teléfono actuales de la ficha, si existe; si no, los de la cita.
      const ficha = cita.clientId ? clientsById.get(cita.clientId) : null;
      const phone = [ficha?.phone, cita.clientPhone].find((p) => p && p !== 'N/A') || '';
      sinVolverLista.push({
        key,
        name: ficha?.name || cita.clientName || '',
        phone,
        lastDate: ultimaFecha,
        visits: visitasPorCliente.get(key) || 1,
      });
    });
    // Primero los que dejaron de venir hace menos tiempo (más fáciles de recuperar).
    sinVolverLista.sort((a, b) => String(b.lastDate).localeCompare(String(a.lastDate)));

    return {
      totalHistorico: clientesHistoricos.size,
      activos30d,
      sinVolver30d,
      sinVolverLista,
    };
  }, [historyDocs, activos30dRecientes, hace30dias, clientsById]);

  const profesionalesStats = useMemo(() => {
    return (barbers || []).map((barber) => {
      const citasDelBarbero = completadas.filter((r) => r.professionalId === barber.id || r.barberId === barber.id);
      const serviciosRealizados = citasDelBarbero.reduce((sum, r) => sum + getServicesFromCita(r).length, 0);
      const clientesUnicos = new Set(citasDelBarbero.map((r) => r.clientId || r.clientPhone).filter(Boolean));
      return {
        id: barber.id,
        name: barber.name,
        reservasAtendidas: citasDelBarbero.length,
        serviciosRealizados,
        clientesAtendidos: clientesUnicos.size,
      };
    });
  }, [barbers, completadas]);

  const profesionalesConFinanzas = useMemo(() => {
    return profesionalesStats.map((p) => {
      const finanzas = (financeCommissions || []).find((c) => c.barberId === p.id);
      return { ...p, finanzas: finanzas || null };
    });
  }, [profesionalesStats, financeCommissions]);

  async function loadFinanceData() {
    const overviewRes = await getFinanceOverview(financeToken, { startDate, endDate, branch: selectedBranch, v: firmaCompletadas });
    // Sesión vencida: AdminApp vuelve a bloquear y pide el PIN.
    if (overviewRes.status === 401) {
      onFinanceExpired?.();
      return;
    }
    setFinanceSummary(overviewRes.data?.summary ?? null);
    setFinanceCommissions(overviewRes.data?.commissions ?? []);
  }

  async function handleExpandBarber(barberId) {
    if (expandedBarberId === barberId) {
      setExpandedBarberId(null);
      return;
    }
    setExpandedBarberId(barberId);
    const result = await getFinanceCommissionDetail(financeToken, barberId, { startDate, endDate, v: firmaCompletadas });
    setCommissionDetail(result.data);
  }

  // Abre el modal para elegir el método; el backend registra el pago (y la
  // salida de caja si es en efectivo) sin poder pagarlo dos veces.
  const [payingId, setPayingId] = useState(null);
  function handlePagarComision(barberId) {
    setPayingId(barberId);
  }
  async function confirmarPagoComision(method) {
    const barber = (barbers || []).find((b) => b?.id === payingId);
    const branchId = (branches || []).find((b) => b?.name === barber?.branch)?.id || null;
    const r = await payFinanceCommission(financeToken, payingId, { startDate, endDate, method, branchId });
    if (r.ok) { loadFinanceData(); setExpandedBarberId(null); }
    return { ok: r.ok, data: r.data, error: r.data?.error };
  }

  useEffect(() => {
    loadFinanceData();
  }, [financeToken, startDate, endDate, selectedBranch]);

  return (
    <div className="p-4 md:p-6 space-y-6">
      {basic && financeSummary && (
        <BasicMoney
          summary={financeSummary}
          professionals={profesionalesConFinanzas}
          terms={terms}
          onPay={handlePagarComision}
        />
      )}

      {/* Con Finanzas: «Rendimiento general» pasó a Finanzas y aquí queda el punto de equilibrio. */}
      {!basic && finanzas && (
        <PuntoEquilibrio financeToken={financeToken} onFinanceExpired={onFinanceExpired} onOpenFinanzas={onOpenFinanzas} />
      )}

      {!basic && !finanzas && financeSummary && (
        <section>
          <h3 className="text-base font-semibold text-nexus-text mb-3">Rendimiento general</h3>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <BigMetric label="Ingresos Brutos" value={`Bs ${financeSummary.ingresosBrutos.toFixed(0)}`} />
            <BigMetric label="Comisiones generadas" value={`Bs ${financeSummary.comisionGenerada.toFixed(0)}`} />
            <BigMetric label="Comisión pendiente" value={`Bs ${financeSummary.comisionPendiente.toFixed(0)}`} />
            <BigMetric label={registros ? 'Para el negocio (antes de gastos)' : 'Resultado del negocio'} value={`Bs ${financeSummary.resultadoBarberia.toFixed(0)}`} />
          </div>
        </section>
      )}

      <section>
        <h3 className="text-base font-semibold text-nexus-text mb-3">{registros ? `${terms.t('services')} registrados` : `Reservas y ${terms.tl('clients')}`}</h3>
        <div className={`grid grid-cols-1 ${registros ? 'md:grid-cols-2' : 'md:grid-cols-4'} gap-4`}>
          {!basic && !registros && (
          <div className="bg-nexus-surface border border-nexus-border rounded-lg p-4">
            <p className="text-xs text-nexus-text-secondary nx-num">Canales de reservas</p>
            <div className="space-y-1.5">
              {canalesStats.map((c) => (
                <DashedRow key={c.canal} label={c.label} value={`${c.porcentaje.toFixed(0)}%`} />
              ))}
              {canalesStats.length === 0 && <p className="text-xs text-nexus-text-secondary">Sin datos.</p>}
            </div>
          </div>
          )}

          {registros ? (
          <div className="bg-nexus-surface border border-nexus-border rounded-lg p-4 text-center">
            <p className="text-3xl font-bold text-nexus-text">{registrosEnRango}</p>
            <p className="text-xs text-nexus-text-secondary nx-num mb-2">{terms.t('services')} registrados</p>
            <div className="flex justify-center gap-6 text-sm">
              <span className="flex flex-col items-center"><b className={`text-lg ${anuladosEnRango > 0 ? 'text-nexus-error-text' : 'text-nexus-text'}`}>{anuladosEnRango}</b><span className="text-nexus-text-secondary">Anulados</span></span>
            </div>
          </div>
          ) : (
          <div className="bg-nexus-surface border border-nexus-border rounded-lg p-4 text-center">
            <p className="text-3xl font-bold text-nexus-text">{performance.reservas}</p>
            <p className="text-xs text-nexus-text-secondary nx-num mb-2">Reservas</p>
            <div className="flex justify-center gap-6 text-sm">
              <span className="flex flex-col items-center"><b className="text-nexus-text text-lg">{performance.completadas}</b><span className="text-nexus-text-secondary">Completadas</span></span>
              <span className="flex flex-col items-center"><b className={`text-lg ${canceladasEnRango > 0 ? 'text-nexus-error-text' : 'text-nexus-text'}`}>{canceladasEnRango}</b><span className="text-nexus-text-secondary">Canceladas</span></span>
            </div>
          </div>
          )}

          {!registros && (<>

          <div className="bg-nexus-surface border border-nexus-border rounded-lg p-4 text-center">
            <p className="text-3xl font-bold text-nexus-text">{performance.clientesAtendidos}</p>
            <p className="text-xs text-nexus-text-secondary nx-num mb-2">{terms.t('clients')} {terms.g('client', 'atendidos', 'atendidas')}</p>
            {!basic && (
            <div className="flex justify-center gap-6 text-sm">
              <span className="flex flex-col items-center"><b className="text-nexus-text text-lg">{performance.clientesRecurrentes ?? '—'}</b><span className="text-nexus-text-secondary">Recurrentes</span></span>
              <span className="flex flex-col items-center"><b className="text-nexus-text text-lg">{performance.clientesNuevos ?? '—'}</b><span className="text-nexus-text-secondary">{terms.g('client', 'Nuevos', 'Nuevas')}</span></span>
            </div>
            )}
          </div>

          <div className="bg-nexus-surface border border-nexus-border rounded-lg p-4 text-center">
            <p className="text-3xl font-bold text-nexus-text">{clientesStats.totalHistorico ?? '—'}</p>
            <p className="text-xs text-nexus-text-secondary nx-num mb-2">{terms.t('clients')} totales</p>
            <div className="flex justify-center gap-6 text-sm">
              <span className="flex flex-col items-center"><b className="text-nexus-text text-lg">{clientesStats.activos30d ?? '—'}</b><span className="text-nexus-text-secondary">{terms.g('client', 'activos', 'activas')}</span></span>
              {clientesStats.sinVolver30d != null ? (
                // Tocar el número abre quiénes son, con su última cita y un botón de WhatsApp.
                <button
                  type="button"
                  onClick={() => setShowInactive(true)}
                  className="-mx-2 -my-1 flex flex-col items-center rounded-lg px-2 py-1 hover:bg-nexus-surface-hover cursor-pointer"
                  aria-label={`Ver ${terms.tl("clients")} sin volver`}
                >
                  <b className="text-nexus-text text-lg underline decoration-nexus-text-muted decoration-dotted underline-offset-4">{clientesStats.sinVolver30d}</b>
                  <span className="text-nexus-text-secondary">sin volver ›</span>
                </button>
              ) : (
                <span className="flex flex-col items-center"><b className="text-nexus-text text-lg">—</b><span className="text-nexus-text-secondary">sin volver</span></span>
              )}
            </div>
            {!historyDocs && (
              <button
                type="button"
                onClick={handleCalcularHistorico}
                disabled={historyLoading}
                className="mt-3 inline-flex h-10 items-center px-4 text-sm font-semibold text-nexus-primary border border-nexus-primary/40 rounded-lg hover:bg-nexus-primary-soft disabled:opacity-50 cursor-pointer"
              >
                {historyLoading ? 'Calculando…' : 'Calcular histórico'}
              </button>
            )}
            {historyError && <p className="text-xs text-nexus-error-text mt-2">{historyError}</p>}
          </div>
          </>)}
          {showInactive && clientesStats.sinVolverLista && (
            <InactiveClientsModal
              items={clientesStats.sinVolverLista}
              businessName={businessName}
              termClients={terms.t('clients')}
              onClose={() => setShowInactive(false)}
            />
          )}
        </div>
      </section>

      <section>
        <h3 className="text-base font-semibold text-nexus-text mb-3">{terms.t('services')}</h3>
        <div className="bg-nexus-surface border border-nexus-border rounded-lg p-4">
          <p className="font-bold text-sm text-nexus-text">Gráfico de {terms.tl('services')}</p>
          <p className="text-xs text-nexus-text-secondary mb-3">Ordenado por ingreso generado</p>
          {serviciosStats.length === 0 && <p className="text-sm text-nexus-text-secondary">Sin datos en este período.</p>}
          {serviciosStats.length > 0 && (
            <div className="flex flex-col md:flex-row gap-4">
              <div className="md:w-1/2">
                <ResponsiveContainer width="100%" height={260}>
                <BarChart data={serviciosStats}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--nexus-border, #333)" strokeOpacity={0.25} />
                    <XAxis dataKey="serviceName" tick={{ fontSize: 12 }} interval={0} angle={-25} textAnchor="end" height={55} />
                    <YAxis tick={{ fontSize: 12 }} />
                    <Tooltip formatter={(v) => `Bs ${Number(v).toFixed(2)}`} />
                    <Bar dataKey="ingreso" fill="var(--nx-primary)" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="md:w-1/2 space-y-2 pr-2" style={{ height: '260px', overflowY: 'auto' }}>
                {serviciosStats.map((s) => (
                  <div key={s.serviceName}>
                    <DashedRow label={s.serviceName} value={`${s.participacion.toFixed(1)}%`} />
                    <p className="text-xs text-nexus-text-secondary pl-1">
                      {registros
                        ? `${s.reservas} ${s.reservas === 1 ? 'registrado' : 'registrados'} · Bs ${s.precioPromedio.toFixed(2)} prom.`
                        : `${s.reservas} reservas · Bs ${s.precioPromedio.toFixed(2)} prom. · ${s.duracionPromedio.toFixed(0)} min prom.`}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {promoStats.length > 0 && (
        <section>
          <h3 className="text-base font-semibold text-nexus-text mb-3">Promociones</h3>
          <div className="bg-nexus-surface border border-nexus-border rounded-lg p-4 space-y-3">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div>
                <p className="text-xs text-nexus-text-secondary">Usos</p>
                <p className="nx-num text-lg font-bold text-nexus-text">{promoStats.reduce((s, p) => s + p.usos, 0)}</p>
              </div>
              <div>
                <p className="text-xs text-nexus-text-secondary">Descontado</p>
                <p className="nx-num text-lg font-bold text-nexus-text">Bs {promoStats.reduce((s, p) => s + p.descuento, 0).toFixed(2)}</p>
              </div>
              <div>
                <p className="text-xs text-nexus-text-secondary">Ingreso con promo</p>
                <p className="nx-num text-lg font-bold text-nexus-text">Bs {promoStats.reduce((s, p) => s + p.ingreso, 0).toFixed(2)}</p>
              </div>
            </div>
            <div className="space-y-2 border-t border-nexus-border pt-3">
              {promoStats.map((p) => (
                <div key={p.id}>
                  <DashedRow label={`${p.name}${p.type === 'combo' ? ' (combo)' : ''}`} value={`${p.usos} ${p.usos === 1 ? 'uso' : 'usos'}`} />
                  <p className="text-xs text-nexus-text-secondary pl-1">
                    Bs {p.descuento.toFixed(2)} descontados · Bs {p.ingreso.toFixed(2)} cobrados
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {!basic && (
      <section>
        <h3 className="text-base font-semibold text-nexus-text mb-3">{terms.t('professionals')}</h3>
        <div className="space-y-2">
          {profesionalesConFinanzas.length === 0 && <p className="text-sm text-nexus-text-secondary">Sin {terms.tl('professionals')}.</p>}
          {profesionalesConFinanzas.map((p) => (
            <div key={p.id} className="bg-nexus-surface border border-nexus-border rounded-lg p-4">
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 cursor-pointer" onClick={() => p.finanzas && handleExpandBarber(p.id)}>
                <div>
                  <p className="font-bold text-base text-nexus-text mb-1">{p.name}</p>
                  <div className="flex gap-4 text-sm text-nexus-text-secondary">
                    {!registros && <span>{p.reservasAtendidas} reservas</span>}
                    <span>{p.serviciosRealizados} {terms.tl('services')}</span>
                    {!registros && <span>{p.clientesAtendidos} {terms.tl('clients')}</span>}
                  </div>
                </div>
                {p.finanzas && (
                  <div className="text-sm text-right">
                    <p className="text-nexus-text-secondary">Ingresos: <b className="text-nexus-text">Bs {p.finanzas.ingresosGenerados.toFixed(2)}</b></p>
                    <p className="text-nexus-text-secondary">Comisiones: <b className="text-nexus-text">Bs {p.finanzas.comisionGenerada.toFixed(2)}</b></p>
                    <p className="text-red-500 font-bold">Pendientes: Bs {p.finanzas.comisionPendiente.toFixed(2)}</p>
                  </div>
                )}
              </div>

              {expandedBarberId === p.id && p.finanzas && (
                <div className="mt-3 pt-3 border-t border-nexus-border space-y-1">
                  {(commissionDetail || []).map((d) => (
                    <div key={d.citaId} className="text-xs flex justify-between text-nexus-text-secondary">
                      <span>{d.date} · {d.services.map((s) => s.serviceName).join(' + ')}</span>
                      <span>Bs {d.totalComision.toFixed(2)} {d.commissionPaid ? '· Pagada' : ''}</span>
                    </div>
                  ))}
                  {p.finanzas.comisionPendiente > 0 && (
                    <button onClick={(e) => { e.stopPropagation(); handlePagarComision(p.id); }} className="mt-2 w-full bg-nexus-primary text-white rounded-lg py-1.5 text-xs font-bold">
                      Registrar pago de Bs {p.finanzas.comisionPendiente.toFixed(2)}
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
      )}
      {payingId && (() => {
        const p = profesionalesConFinanzas.find((x) => x.id === payingId);
        return (
          <CommissionPayModal
            professional={p}
            amount={p?.finanzas?.comisionPendiente || 0}
            periodLabel={startDate === endDate ? startDate : `${startDate} al ${endDate}`}
            paymentMethods={paymentMethods}
            onPay={confirmarPagoComision}
            onClose={() => setPayingId(null)}
          />
        );
      })()}
    </div>
  );
}

// Vista básica de dinero (Nexus Control): sin gráficos ni comparativas.
function BasicMoney({ summary, professionals, terms, onPay }) {
  const bs = (n) => `Bs ${(Number(n) || 0).toFixed(2)}`;
  const rows = (professionals || []).filter((p) => p.finanzas && (p.finanzas.citasAtendidas > 0 || p.finanzas.comisionPendiente > 0));
  return (
    <>
      <section>
        <h3 className="text-base font-semibold text-nexus-text mb-3">Resumen del periodo</h3>
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <BigMetric label="Ingreso bruto" value={bs(summary.ingresosBrutos)} />
          <BigMetric label="Comisiones calculadas" value={bs(summary.comisionGenerada)} />
          <BigMetric label="Comisiones pendientes" value={bs(summary.comisionPendiente)} />
          <BigMetric label="Comisiones pagadas" value={bs(summary.comisionPagada)} />
          <div className="col-span-2 md:col-span-1">
            <BigMetric label="Importe para el negocio" value={bs(summary.resultadoBarberia)} />
            <p className="mt-1 text-center text-xs text-nexus-text-muted">Bruto − comisiones, sin gastos</p>
          </div>
        </div>
      </section>
      <section>
        <h3 className="text-base font-semibold text-nexus-text mb-3">Por {terms.tl('professional')}</h3>
        {rows.length === 0 ? (
          <p className="text-sm text-nexus-text-secondary">Sin {terms.tl('services')} en este periodo.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-nexus-border bg-nexus-surface">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="text-xs text-nexus-text-secondary">
                <tr className="border-b border-nexus-border">
                  <th className="px-3 py-2 text-left font-medium">{terms.t('professional')}</th>
                  <th className="px-3 py-2 text-right font-medium">{terms.t('services')}</th>
                  <th className="px-3 py-2 text-right font-medium">Importe</th>
                  <th className="px-3 py-2 text-right font-medium">Comisión calculada</th>
                  <th className="px-3 py-2 text-right font-medium">Pendiente</th>
                  <th className="px-3 py-2 text-right font-medium">Pagada</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody className="nx-num divide-y divide-nexus-border">
                {rows.map((p) => (
                  <tr key={p.id}>
                    <td className="px-3 py-2 font-semibold text-nexus-text">{p.name}</td>
                    <td className="px-3 py-2 text-right">{p.serviciosRealizados}</td>
                    <td className="px-3 py-2 text-right">{bs(p.finanzas.ingresosGenerados)}</td>
                    <td className="px-3 py-2 text-right">{bs(p.finanzas.comisionGenerada)}</td>
                    <td className="px-3 py-2 text-right font-semibold text-nexus-warning-text">{bs(p.finanzas.comisionPendiente)}</td>
                    <td className="px-3 py-2 text-right">{bs(p.finanzas.comisionPagada)}</td>
                    <td className="px-3 py-2 text-right">
                      {p.finanzas.comisionPendiente > 0 && (
                        <button type="button" onClick={() => onPay(p.id)} className="rounded-lg bg-nexus-primary px-3 py-1.5 text-xs font-bold text-white cursor-pointer">Pagar</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function BigMetric({ label, value }) {
  return (
    <div className="bg-nexus-surface border border-nexus-border rounded-lg p-4 text-center">
      <p className="text-xs text-nexus-text-secondary nx-num mb-1">{label}</p>
      <p className="text-2xl font-bold text-nexus-text">{value}</p>
    </div>
  );
}

function DashedRow({ label, value }) {
  return (
    <div className="flex items-baseline gap-2 text-sm">
      <span className="font-bold text-nexus-text whitespace-nowrap">{label}</span>
      <span className="flex-1 border-b border-dashed border-nexus-border translate-y-[-4px]" />
      <span className="font-bold text-nexus-text whitespace-nowrap">{value}</span>
    </div>
  );
}