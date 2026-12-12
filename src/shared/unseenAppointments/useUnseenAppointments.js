// useUnseenAppointments.js
//
// Contador de citas nuevas sin ver (ver unseenModel.js). Un listener chico:
// solo citas creadas en las últimas semanas (createdAt), no toda la colección.
//
//   const unseen = useUnseenAppointments({
//     negocioId, userKey, enabled,
//     isCountable,        // (cita) => bool, estable (useCallback)
//     agendaOpen,         // la pestaña Agenda está a la vista
//     visibleDates,       // días que se ven ahora en la agenda (YYYY-MM-DD)
//     ownFilters,         // opcional: [['professionalId', id], ...] lee solo esas citas
//   });
//
// ownFilters (app de profesional): en vez de todas las citas nuevas del
// negocio, un listener por filtro (campo == valor, createdAt >= corte) y se
// juntan por id. Necesita índices (campo + createdAt). Si falta alguno, se
// vuelve a la consulta de todo el negocio, como antes: el aviso no se pierde.
//   unseen.total, unseen.byDate['2026-12-05']

import { useEffect, useMemo, useRef, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../../firebase/config';
import {
  computeUnseen, localDateStr, markDatesSeen, parseMarks, queryCutoff,
} from './unseenModel';
import { closeAppointmentNotifications, setIconBadge } from './notificationTray';

const storageKey = (negocioId, userKey) => `nx_unseen:${negocioId}:${userKey}`;

function readMarks(key) {
  let raw = null;
  try { raw = localStorage.getItem(key); } catch { /* sin storage */ }
  const marks = parseMarks(raw, new Date().toISOString());
  if (!raw) { try { localStorage.setItem(key, JSON.stringify(marks)); } catch { /* sin storage */ } }
  return marks;
}

function usePageVisible() {
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden');
  useEffect(() => {
    const on = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return visible;
}

const EMPTY = { total: 0, byDate: {}, ids: [], items: [] };

export function useUnseenAppointments({ negocioId, userKey, enabled = true, isCountable, agendaOpen = false, visibleDates = [], ownFilters = null }) {
  const active = !!(enabled && negocioId && userKey);
  const key = active ? storageKey(negocioId, userKey) : null;
  const [marks, setMarks] = useState(null);
  const [citas, setCitas] = useState([]);
  const pageVisible = usePageVisible();

  // Marcas de este usuario en este dispositivo (y sincronía entre pestañas).
  useEffect(() => {
    if (!key) { setMarks(null); return undefined; }
    setMarks(readMarks(key));
    const onStorage = (e) => { if (e.key === key) setMarks(readMarks(key)); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [key]);

  // Citas creadas desde la ventana de búsqueda (se fija al abrir la app).
  const cutoff = useMemo(() => (marks ? queryCutoff(marks) : null), [key, !!marks]); // eslint-disable-line react-hooks/exhaustive-deps
  const filtrosKey = Array.isArray(ownFilters) && ownFilters.length ? JSON.stringify(ownFilters) : '';
  const [sinIndice, setSinIndice] = useState(false);
  const [sinIndiceFecha, setSinIndiceFecha] = useState(false);
  // Hoy (fijo mientras la app está abierta; pasada la medianoche solo trae un día de más).
  const desdeHoy = useMemo(() => localDateStr(), [cutoff]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!active || !cutoff) { setCitas([]); return undefined; }
    const citasCol = collection(db, 'negocios', negocioId, 'citas');

    if (!filtrosKey || sinIndice) {
      // Solo cuentan citas de hoy en adelante (computeUnseen descarta las
      // pasadas), así que tampoco se piden: creadas en la ventana Y con fecha
      // >= hoy. Necesita el índice (createdAt + date). Si falta, se usa la
      // consulta anterior (solo createdAt): el aviso es el mismo, solo lee más.
      const conFecha = !sinIndiceFecha;
      const q = conFecha
        ? query(citasCol, where('createdAt', '>=', cutoff), where('date', '>=', desdeHoy))
        : query(citasCol, where('createdAt', '>=', cutoff));
      const unsub = onSnapshot(
        q,
        (snap) => setCitas(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        (err) => {
          if (conFecha) {
            console.warn('[unseen] falta índice (createdAt + date), se usa la consulta anterior:', err.message);
            setSinIndiceFecha(true);
            return;
          }
          console.warn('[unseen] no se pudieron leer las citas nuevas:', err.message);
        },
      );
      return () => unsub();
    }

    // Solo las citas de este profesional (una consulta por campo, se juntan por id).
    const filtros = JSON.parse(filtrosKey);
    const partes = filtros.map(() => null);
    let cancelado = false;
    const publicar = () => {
      if (cancelado || partes.some((p) => p === null)) return;
      const porId = new Map();
      partes.forEach((lista) => lista.forEach((c) => porId.set(c.id, c)));
      setCitas([...porId.values()]);
    };
    const unsubs = filtros.map(([campo, valor], i) => onSnapshot(
      query(citasCol, where(campo, '==', valor), where('createdAt', '>=', cutoff)),
      (snap) => { partes[i] = snap.docs.map((d) => ({ id: d.id, ...d.data() })); publicar(); },
      (err) => {
        console.warn(`[unseen] falta índice (${campo} + createdAt), se usa la consulta de todo el negocio:`, err.message);
        if (!cancelado) setSinIndice(true);
      },
    ));
    return () => { cancelado = true; unsubs.forEach((u) => u()); };
  }, [active, negocioId, cutoff, filtrosKey, sinIndice, sinIndiceFecha, desdeHoy]);

  const unseen = useMemo(() => {
    if (!active || !marks) return EMPTY;
    return computeUnseen(citas, marks, { today: localDateStr(), isCountable });
  }, [active, marks, citas, isCountable]);

  // Al ver un día en la agenda, sus citas dejan de ser nuevas y se quitan sus avisos.
  const datesKey = (visibleDates || []).join(',');
  useEffect(() => {
    if (!key || !marks || !agendaOpen || !pageVisible) return;
    const dates = datesKey ? datesKey.split(',') : [];
    const vistas = unseen.items.filter((c) => dates.includes(c.date));
    if (!vistas.length) return;
    const next = markDatesSeen(marks, [...new Set(vistas.map((c) => c.date))], new Date().toISOString(), localDateStr());
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* sin storage */ }
    setMarks(next);
    closeAppointmentNotifications({ ids: vistas.map((c) => c.id) });
  }, [key, marks, agendaOpen, pageVisible, datesKey, unseen]);

  // Número del ícono; con la agenda abierta y nada pendiente, bandeja limpia.
  const lastTotal = useRef(-1);
  useEffect(() => {
    if (!active) return;
    if (lastTotal.current !== unseen.total) setIconBadge(unseen.total);
    lastTotal.current = unseen.total;
    if (unseen.total === 0 && agendaOpen && pageVisible) closeAppointmentNotifications({ all: true });
  }, [active, unseen.total, agendaOpen, pageVisible]);

  // Al cerrar sesión, el ícono queda limpio.
  useEffect(() => { if (!active) setIconBadge(0); }, [active]);

  return unseen;
}
