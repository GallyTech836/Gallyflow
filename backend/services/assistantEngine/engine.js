// engine.js
//
// Orquestador del Assistant Engine. Fase 1: guiado por opciones, sin IA.
// Cada llamada recibe un mensaje de texto ("1", "2", "1,3", palabras clave),
// avanza el estado guardado en Firestore (assistantConversations) y devuelve
// la respuesta lista para mandar por WhatsApp.
//
// Flujos:
//   Agendar: servicio(s) → profesional (o "cualquiera" = Pendiente) → día → hora → nombre → confirmar
//   Hablar con alguien: avisa a los admins y el bot se calla en ese chat
//   (HUMAN_HANDOFF_MS) para que una persona responda; "menu" lo reactiva.

import { getBusinessContext } from '../appointments/businessContext.js';
import { getAvailableSlots } from '../appointments/availability.js';
import { createAppointment, createPendingAppointment } from '../appointments/createAppointment.js';
import { getOrCreateConversation, updateConversation, resetConversation } from '../appointments/conversationState.js';
import { professionalCanDo, PENDING_ID } from '../appointments/pendingModel.js';
import { upsertClientFromPhone, findClientByPhone, variantesTelefono, nombreValido, limpiarNombre } from '../appointments/clientRecord.js';
import { reevaluatePending, processPendingCita } from '../appointments/pendingService.js';
import { findUpcomingCitas, rescheduleAppointment, faltaSuficiente } from '../appointments/manageAppointment.js';
import { sendNotification } from '../notificationService.js';
import { reportPaid, cancelByClient, findAwaitingByPhone, findLatestDepositByPhone, AnticipoError } from '../anticipos/anticipoService.js';
import { esAvisoDeAnticipo, mismoTelefono } from '../anticipos/avisoLink.js';
import { logger } from '../../utils/logger.js';
import { db } from '../../config/firebase.js';
import { canUse } from '../capabilities/capabilityModel.js';
import { GENERIC_TERMS } from '../businessProfiles/businessProfileModel.js';
import { getServicePriceRange, buildCitaServices, formatPriceRange, summarizeCitaServices } from '../pricing/professionalPricing.js';
import { applyPromotions, resolveBranchId } from '../pricing/promotionPricing.js';
import {
  esMensajeDeAnuncio, pideServicios, pideUbicacion, textoUbicacion,
  paginaServicios, filaServicio, datosServicio, buscarServicios, SERVICIOS_POR_PAGINA, normalizarTexto,
} from './infoNegocio.js';
import { categoriesEnabledFor, groupServicesByCategory } from './serviceCategories.js';
import { crearVoz, aplicarVoz } from './personalidad.js';
import { findClosure, findSpecialHours, isClosedOn } from '../appointments/closedDays.js';
import { activeFields, askFor, cleanFieldValue, validateIntake, formatIntakeValue } from '../bookingForms/bookingFormModel.js';
import { guardarFotoDeWhatsApp, puedeDescargar } from '../media/intakePhoto.js';
import { modoAhorro } from '../../utils/modoAhorro.js';
import { guardarComprobante, esComprobante } from '../media/receiptFile.js';

const SERVICE_DURATION_DEFAULT = 30;
const TZ = process.env.APP_TIMEZONE || 'America/La_Paz';
const DAY_NAMES_MON_FIRST = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const DIAS_A_MOSTRAR = 7;
const DIAS_A_BUSCAR = 14;
const FLUJOS_CON_LISTA = new Set(['choosing_service', 'choosing_extra_service', 'choosing_staff', 'choosing_date', 'choosing_time']);
const CONVERSATION_TIMEOUT_MS = 30 * 60 * 1000; // 30 min sin responder => se reinicia
const HUMAN_HANDOFF_MS = 2 * 60 * 60 * 1000; // 2 h en que el bot no responde tras pedir hablar con alguien
// Fila fija de la lista de servicios de una categoría (salón).
const VOLVER_CATEGORIAS = { id: 'cat:volver', title: 'Ver otras categorías', description: 'Volver a la lista' };
const SIN_PREFERENCIA = { preferredStaffId: null, proUnavailable: null, excludeStaffId: null, pickDate: false, todayNoticeShown: false };
const CAMBIO_MIN_HORAS_DEFAULT = 2; // anticipación mínima para cancelar/reprogramar (assistantConfig.changeMinHours)

function horasMinimasCambio(ctx) {
  const h = Number(ctx.assistantConfig?.changeMinHours);
  return Number.isFinite(h) && h >= 0 ? h : CAMBIO_MIN_HORAS_DEFAULT;
}

const mayuscula = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);

// "Cancelar" = salir de la operación en curso (agendar / reprogramar).
// Las citas ya agendadas NO se cancelan por WhatsApp.
// "otro día" / "otra hora" NO cuentan como reprogramar (son opciones del paso de horarios).
const INTENCION_CANCELAR = /cancel|anul/i;
const INTENCION_REPROGRAMAR = /reprogram|posterg|adelant|(cambi|mov)\w*\s+(de\s+)?(la\s+|mi\s+|el\s+)?(cita|turno|reserva|hora|horario|fecha|d[ií]a)/i;
// Pedir una persona desde cualquier paso. Frases claras (también el botón «hablar_persona»)
// para no confundir un nombre o una respuesta con un pedido de atención humana.
const PIDE_PERSONA = /^(hablar_persona|persona|humano|asesor|asesora)$|hablar con (alguien|una persona|un humano|el due[ñn]o|la due[ñn]a|el encargado|la encargada|un asesor|una asesora|el barbero|la estilista)|atenci[oó]n (humana|personalizada)|persona real|\bun humano\b|no quiero (hablar con |que me (atienda|responda) )?(el |un |una )?(bot|boot|robot|asistente|m[aá]quina)|no quiero que (me )?(responda|conteste)|quiero que (me )?(responda|atienda|conteste) (alguien|una persona)/i;
// Volver atrás a mitad de la reserva.
const OTRO_PROFESIONAL = /otr[oa]s? (barber[oa]s?|profesional(es)?|persona|estilista|disponible)|cambiar (de |el |la )?(barber[oa]|profesional|estilista)|\bcon otr[oa]\b/i;
const OTRO_SERVICIO = /otro servicio|cambiar (de |el )?servicio|me equivoqu|no era eso/i;
const ATRAS = /^(atr[aá]s|volver|regresar|retroceder|anterior|paso anterior|volver atr[aá]s|ir atr[aá]s)[.!]*$/i;
const CUALQUIERA = /cualquier|(el|la) que sea|quien sea|(me )?da igual|(el|la) que est[eé] (libre|disponible)|(el|la) primer[oa]? (libre|disponible)|(el|la) que tenga (tiempo|espacio|lugar)|no importa|indistinto/i;
// Parece una pregunta (se responde o se deriva; no se toma como elección).
const ES_PREGUNTA = /\?|^(cu[aá]nto|cu[aá]l|qu[eé]|d[oó]nde|c[oó]mo|cu[aá]ndo|tienen|hacen|hay|aceptan|puedo|se puede|atienden)\b|\b(cu[aá]nto|demora|duraci[oó]n|cuesta|precio)\b/i;
// Habla de día u hora (eligiendo profesional todavía no hay horarios).
const HABLA_DE_HORA = /\b(hoy|ma[ñn]ana|tarde|noche|temprano|hora|horario|ahorita|ahora)\b|\d/i;
const ASIENTE = /^(ok+|okey|oki|s[ií]|dale|listo|bueno|ya|aja|ajá|perfecto|de acuerdo|👍|👌)[\s!.]*$/i;
const OTRA_FECHA = /otro d[ií]a|otra fecha|ma[ñn]ana/i;
// Pasos en que el cliente puede preguntar algo sin perder la reserva.
const PASOS_CON_CONSULTA = new Set([...FLUJOS_CON_LISTA, 'pro_unavailable_today', 'confirming', 'confirming_reschedule']);
// Botones que valen aunque vengan de un mensaje anterior.
// anticipo_pague|<citaId> / anticipo_cancelar|<citaId>: botones de la tarjeta del anticipo (sirven en cualquier paso).
const BOTON_GLOBAL = /^(hablar_persona|menu|ver_opciones|anticipo_(pague|cancelar)\|[A-Za-z0-9_-]+)$/;

const FLUJOS_SIN_INTENCION = new Set(['confirming_reschedule', 'confirming', 'awaiting_name', 'human', 'collecting_intake', 'confirming_pet']);

// ───────────────────────── Fecha/hora del negocio ─────────────────────────

// Railway corre en UTC: este Date "local" tiene la fecha/hora del negocio,
// que es lo que esperan getAvailableSlots (getHours/getDate) y proximosDias.
function ahoraNegocio() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date());
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  return new Date(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'));
}

function isoLocal(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function fechaLegible(fechaIso) {
  const hoy = isoLocal(ahoraNegocio());
  const manana = isoLocal(new Date(ahoraNegocio().getTime() + 86400000));
  if (fechaIso === hoy) return 'hoy';
  if (fechaIso === manana) return 'mañana';
  return new Date(fechaIso + 'T12:00:00').toLocaleDateString('es-BO', { weekday: 'long', day: 'numeric', month: 'short' });
}

// ───────────────────────── Servicios y profesionales ─────────────────────────

const FOTOS_POR_TANDA = 5;
const FOTO_PLACEHOLDERS = ['photo-1573496359142-b8d87734a5a2']; // mismo criterio que hasRealAvatar del front

// URL de la foto del profesional lista para WhatsApp (jpg cuadrado y liviano),
// o null si no tiene foto real.
function fotoProfesional(p) {
  const url = String(p?.avatar || '').trim();
  if (!/^https:\/\//.test(url) || FOTO_PLACEHOLDERS.some((id) => url.includes(id))) return null;
  if (url.includes('res.cloudinary.com') && url.includes('/upload/')) {
    return url.replace('/upload/', '/upload/c_fill,g_face,w_600,h_600,q_auto,f_jpg/');
  }
  return url;
}

// Precio por profesional: sin profesional elegido se muestra el rango entre
// los que hacen el servicio ("Bs 100 – 150"), o "Desde Bs X" si es variable.
function precioServicio(s, pros = []) {
  const r = getServicePriceRange(s, pros);
  return formatPriceRange(r.min, r.max, { variable: r.priceVariable });
}

// ───────────── Promociones (descuentos y combos) ─────────────
const DIAS_PROMO = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES_PROMO = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const diaCorto = (iso) => { const [, m, d] = String(iso).split('-'); return `${Number(d)} ${MESES_PROMO[Number(m) - 1]}`; };

/** Promos que el cliente todavía puede usar (no pausadas ni vencidas), de su sucursal. */
function promosVigentes(ctx, branchName = '') {
  const hoy = isoLocal(ahoraNegocio());
  const branchId = resolveBranchId(branchName, ctx.sucursales || []);
  return (ctx.promociones || []).filter((p) => p.active !== false
    && !(p.endDate && p.endDate < hoy)
    && (!(p.branchIds || []).length || !branchId || p.branchIds.map(String).includes(String(branchId))));
}

/** "los martes" / "lunes, jueves" / "desde el 1 nov" / "hasta el 15 nov". */
function cuandoPromo(p) {
  const hoy = isoLocal(ahoraNegocio());
  if (p.startDate && p.startDate > hoy) return `desde el ${diaCorto(p.startDate)}`;
  const dias = (p.weekdays || []).map(Number);
  if (dias.length === 1) return `los ${DIAS_PROMO[dias[0]]}`;
  if (dias.length > 1 && dias.length < 7) return dias.map((d) => DIAS_PROMO[d]).join(', ');
  return p.endDate ? `hasta el ${diaCorto(p.endDate)}` : '';
}

/** " · 20% menos los martes" para la línea de un servicio, o ''. */
function sufijoPromo(ctx, s, branchName = '') {
  if (s?.priceVariable === true) return '';
  const p = promosVigentes(ctx, branchName).find((x) => x.type !== 'combo' && (x.serviceIds || []).map(String).includes(String(s.id)));
  if (!p) return '';
  const v = Math.round(Number(p.discountValue) * 100) / 100;
  const cuanto = p.discountKind === 'amount' ? `Bs ${v} menos` : `${v}% menos`;
  const cuando = cuandoPromo(p);
  return ` · ${cuanto}${cuando ? ` ${cuando}` : ''}`;
}

// Precio total de los servicios elegidos: exacto con UN profesional, rango con
// varios (cualquier profesional). null si no se pueden leer los servicios.
// Con `date`, aplica la mejor promoción de ese día (igual que al guardar).
function precioServicios(ctx, serviciosElegidos = [], pros = [], { date = null, branch = '' } = {}) {
  const catalogo = serviciosElegidos
    .map((x) => ctx.servicios.find((s) => String(s.id) === String(x.serviceId)))
    .filter(Boolean);
  if (catalogo.length === 0 || catalogo.length !== serviciosElegidos.length) return null;
  const r = pros.length === 1
    ? buildCitaServices(catalogo, { professional: pros[0] })
    : buildCitaServices(catalogo, { candidates: pros });
  const normal = formatPriceRange(r.priceMin, r.priceMax, { variable: r.hasVariable });
  if (!date || !(ctx.promociones || []).length) return normal;
  const { services, promo } = applyPromotions(r.services, ctx.promociones, { date, branchId: resolveBranchId(branch, ctx.sucursales || []) });
  if (!promo) return normal;
  const t = summarizeCitaServices(services);
  return `${formatPriceRange(t.priceMin, t.priceMax, { variable: t.hasVariable })} (antes ${normal}, promo «${promo.name}»)`;
}

function duracionServicio(servicio) {
  return Number(servicio?.duration) || Number(servicio?.durationMin) || SERVICE_DURATION_DEFAULT;
}

// Mismo orden que el front (compareServicios): primero `order`, luego createdAt.
function ordenServicios(a, b) {
  const ao = Number.isFinite(a?.order) ? a.order : null;
  const bo = Number.isFinite(b?.order) ? b.order : null;
  if (ao !== null && bo !== null) return ao - bo;
  if (ao !== null) return -1;
  if (bo !== null) return 1;
  return (a?.createdAt || 0) - (b?.createdAt || 0);
}

// Servicios que al menos un profesional activo realiza. Destacados primero.
function serviciosOfrecidos(ctx) {
  return [...ctx.servicios]
    .sort(ordenServicios)
    .sort((a, b) => (b?.featured === true) - (a?.featured === true))
    .filter((s) => ctx.profesionales.some((p) => professionalCanDo(p, [s.id])));
}

// Profesionales que hacen TODOS los servicios elegidos.
function profesionalesPara(ctx, serviceIds) {
  return ctx.profesionales.filter((p) => professionalCanDo(p, serviceIds));
}

// "1,3" / "1 y 3" / "1 3" -> [0, 2] (índices únicos). null si alguno no existe.
function parsearIndices(texto, total) {
  const nums = (texto.match(/\d+/g) || []).map((n) => parseInt(n, 10) - 1);
  const unicos = [...new Set(nums)];
  if (unicos.length === 0 || unicos.some((i) => i < 0 || i >= total)) return null;
  return unicos;
}

// Parte del día escrita por el cliente (para filtrar horarios).
function franjaDelDia(texto) {
  const t = sinAcentos(texto);
  if (/\b(en|por|de|a) la manana\b|\btemprano\b|\bantes de mediodia\b/.test(t)) return { desde: '00:00', hasta: '12:00', nombre: 'en la mañana' };
  if (/\b(en|por|de|a) la tarde\b|\btardecita\b|\bdespues de almuerzo\b/.test(t)) return { desde: '12:00', hasta: '19:00', nombre: 'en la tarde' };
  if (/\b(en|por|de|a) la noche\b|\bnochecita\b/.test(t)) return { desde: '19:00', hasta: '24:00', nombre: 'en la noche' };
  return null;
}

// Servicio cuyo nombre está completo en lo que escribió el cliente: "barba" → Barba
// (no "Corte + Barba"), "corte y barba" → Corte + Barba. Si varios calzan, gana el
// de nombre más largo; empate o ninguno => null.
const PALABRAS_SUELTAS = new Set(['con', 'del', 'los', 'las', 'para', 'por', 'una', 'uno']);
function palabrasSignificativas(t) {
  return sinAcentos(t).replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/)
    .filter((w) => w.length >= 3 && !PALABRAS_SUELTAS.has(w))
    .map((w) => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w));
}
function servicioExacto(texto, servicios = []) {
  const delCliente = new Set(palabrasSignificativas(texto));
  const completos = servicios
    .map((s) => ({ s, ws: [...new Set(palabrasSignificativas(s?.name))] }))
    .filter(({ ws }) => ws.length > 0 && ws.every((w) => delCliente.has(w)));
  if (completos.length === 0) return null;
  const max = Math.max(...completos.map((x) => x.ws.length));
  const mejores = completos.filter((x) => x.ws.length === max);
  return mejores.length === 1 ? mejores[0].s : null;
}

// Hora escrita por el cliente ("10:30", "9.30", "a las 3", "3pm", "15 hrs") → "HH:MM"
// (sin am/pm, "a las 3" se toma como 15:00 si no puede ser de mañana). null si no es una hora.
function horaEscrita(texto, slots = []) {
  const t = String(texto || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const m = t.match(/(?:^|\s)(\d{1,2})(?:[:.h](\d{2}))?\s*(a\.?\s?m\.?|p\.?\s?m\.?|hrs?|horas)?(?=$|[\s,.!?])/);
  if (!m) return null;
  const pareceHora = m[2] || m[3] || /a las|las \d/.test(t);
  if (!pareceHora) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (h > 23 || min > 59) return null;
  const sufijo = (m[3] || '').replace(/[\s.]/g, '');
  if (sufijo === 'pm' && h < 12) h += 12;
  if (sufijo === 'am' && h === 12) h = 0;
  const fmt = (x) => `${String(x).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  if (!['am', 'pm'].includes(sufijo) && h < 12 && !slots.includes(fmt(h)) && slots.includes(fmt(h + 12))) return fmt(h + 12);
  return fmt(h);
}

// Fila tocada en una lista de horarios ("h:2026-12-17:19:30:<profesional>").
function leerIdHora(texto) {
  const m = String(texto || '').match(/^h:(\d{4}-\d{2}-\d{2}):(\d{2}:\d{2}):(.*)$/);
  return m ? { fecha: m[1], hora: m[2], staffId: m[3] } : null;
}

// Conversaciones creadas antes de los servicios múltiples guardaban selectedService.
function serviciosDe(conv) {
  if (Array.isArray(conv.selectedServices) && conv.selectedServices.length) return conv.selectedServices;
  return conv.selectedService ? [conv.selectedService] : [];
}

function totalDuracion(conv) {
  return serviciosDe(conv).reduce((acc, s) => acc + (Number(s.duration) || SERVICE_DURATION_DEFAULT), 0);
}

function nombresServicios(conv) {
  return serviciosDe(conv).map((s) => s.serviceName).join(' + ');
}

// Profesionales a considerar según lo elegido: uno concreto, o todos los
// candidatos si eligió "cualquier profesional".
function prosElegidos(ctx, conv) {
  const staff = conv.selectedStaff;
  if (!staff) return [];
  const ids = staff.id === PENDING_ID ? staff.candidateIds || [] : [staff.id];
  return ids.map((id) => ctx.profesionales.find((p) => p.id === id)).filter(Boolean);
}

// Opciones "Cualquier profesional": una por sucursal con 2+ profesionales que
// hacen los servicios. La cita Pendiente se guarda con esa sucursal (la agenda
// de AdminApp filtra por sucursal) y solo compiten candidatos de esa sucursal.
// Título que cabe en el límite de WhatsApp; si el término del negocio es muy
// largo usa una alternativa corta en vez de cortar la palabra a la mitad.
function cabe(texto, max, alternativa) {
  return String(texto).length <= max ? texto : alternativa;
}

function opcionesCualquiera(pros, terms = GENERIC_TERMS) {
  const base = cabe(`Cualquier ${terms.tl('professional')}`, 24, 'Cualquiera disponible');
  const porSucursal = new Map();
  for (const p of pros) {
    const b = p.branch || '';
    if (!porSucursal.has(b)) porSucursal.set(b, []);
    porSucursal.get(b).push(p.id);
  }
  const grupos = [...porSucursal.entries()].filter(([, ids]) => ids.length > 1);
  return grupos.map(([branch, ids]) => ({
    branch,
    candidateIds: ids,
    label: grupos.length > 1 && branch ? `${base} (${branch})` : base,
  }));
}

// ───────────────────────── Texto libre ─────────────────────────

const sinAcentos = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// "Hola", "buenas tardes", "hola qué tal"... (mensaje corto que solo saluda)
const PALABRAS_SALUDO = new Set(['hola', 'holaa', 'holaaa', 'holi', 'ola', 'buenas', 'buenos', 'buena', 'buen', 'dia', 'dias',
  'tardes', 'noches', 'hey', 'que', 'tal', 'saludos', 'como', 'esta', 'estas', 'estan', 'todo', 'bien']);
function esSaludo(texto) {
  const palabras = sinAcentos(texto).replace(/[^a-z ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  return palabras.length > 0 && palabras.length <= 5 && palabras.every((w) => PALABRAS_SALUDO.has(w))
    && /^(hola|holi|ola|buen|hey|saludos|que tal)/.test(palabras.join(' '));
}
// "Gracias", "ok", "listo"...
const ES_AGRADECIMIENTO = /^(muchas\s+)?(gracias|grax|ok+|okey|oki|vale|listo|perfecto|genial|excelente|de acuerdo|dale|👍|🙏|🙌|👌)[\s!.]*$/i;

// Profesional nombrado en el mensaje ("¿Se encuentra Martín?", "cita con Martín").
// Primero por nombre completo, después por primer nombre; solo si hay UNO.
// "soy Martín" / "me llamo Martín" no cuenta (es el nombre del cliente).
function profesionalNombrado(pros, texto) {
  if (/\b(soy|me llamo|mi nombre es)\b/i.test(texto)) return null;
  const t = ` ${sinAcentos(texto).replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ')} `;
  const nombre = (p) => sinAcentos(p?.name).replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const completos = pros.filter((p) => nombre(p).length >= 3 && t.includes(` ${nombre(p)} `));
  if (completos.length === 1) return completos[0];
  const porNombre = pros.filter((p) => {
    const primero = nombre(p).split(' ')[0];
    return primero.length >= 3 && t.includes(` ${primero} `);
  });
  return porNombre.length === 1 ? porNombre[0] : null;
}

// ───────────────────────── Días y horas ─────────────────────────

// Próximos días en que: el negocio abre, al menos uno de `pros` trabaja y
// TODOS los servicios se ofrecen ese día.
function proximosDias(ctx, pros, servicios) {
  const schedule = ctx.businessSettings?.schedule || [];
  const closedDays = ctx.businessSettings?.closedDays || [];
  const base = ahoraNegocio();
  const dias = [];
  // Anticipación de horas o días: se saltan los días que quedan enteros antes del mínimo.
  const minAdv = ctx.businessSettings?.minAdvanceMinutes || 0;
  const limite = base.getHours() * 60 + base.getMinutes() + minAdv;
  const desde = minAdv > 0 ? Math.floor(limite / 1440) : 0;
  for (let i = desde; i < desde + DIAS_A_BUSCAR && dias.length < DIAS_A_MOSTRAR; i++) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i, 12);
    const dayName = DAY_NAMES_MON_FIRST[(d.getDay() + 6) % 7];

    const negocioDia = schedule.find((x) => x?.day === dayName);
    if (negocioDia && negocioDia.status !== 'Disponible') continue;
    const iso = isoLocal(d);
    const algunoTrabaja = pros.some((p) => {
      if (isClosedOn(closedDays, iso, p?.branch || null)) return false; // día cerrado / feriado
      const proDia = (p?.availability || []).find((x) => x?.day === dayName);
      return proDia && proDia.status === 'Disponible';
    });
    if (!algunoTrabaja) continue;
    const serviciosOk = servicios.every((s) => !s?.availableDays?.length || s.availableDays.includes(dayName));
    if (!serviciosOk) continue;

    const etiqueta = i === 0 ? 'Hoy' : i === 1 ? 'Mañana' : d.toLocaleDateString('es-BO', { weekday: 'long', day: 'numeric', month: 'short' });
    dias.push({ id: isoLocal(d), label: etiqueta });
  }
  return dias;
}

function diasParaConversacion(ctx, conv) {
  const ids = serviciosDe(conv).map((s) => s.serviceId);
  const servicios = ids.map((id) => ctx.servicios.find((s) => s.id === id)).filter(Boolean);
  return proximosDias(ctx, prosElegidos(ctx, conv), servicios);
}

// Horas libres: de un profesional, o la unión de los candidatos (Pendiente).
// Citas y bloqueos de un día, guardados 30 s: en una misma conversación se
// consulta el mismo día varias veces (saludo, profesional, horarios). Mostrar
// una hora que justo se ocupó no crea dobles reservas: createAppointment
// vuelve a revisar dentro de una transacción.
const DIA_TTL_MS = 30 * 1000;
const diaCache = new Map();
async function leerDia(negocioId, fecha) {
  const key = `${negocioId}|${fecha}`;
  const hit = diaCache.get(key);
  if (hit && Date.now() - hit.at < (modoAhorro() ? 90 * 1000 : DIA_TTL_MS)) return hit;
  const negocioRef = db.collection('negocios').doc(negocioId);
  const [citasSnap, bloqueosSnap] = await Promise.all([
    negocioRef.collection('citas').where('date', '==', fecha).get(),
    negocioRef.collection('horariosBloqueados').where('date', '==', fecha).get(),
  ]);
  const dia = {
    at: Date.now(),
    citas: citasSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    bloqueos: bloqueosSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
  };
  diaCache.set(key, dia);
  if (diaCache.size > 500) diaCache.delete(diaCache.keys().next().value);
  return dia;
}
export function olvidarDia(negocioId, fecha) { diaCache.delete(`${negocioId}|${fecha}`); }

async function slotsParaFecha(ctx, pros, fecha, duracion) {
  const { citas, bloqueos } = await leerDia(ctx.negocioId, fecha);
  const ahora = ahoraNegocio();

  const todas = new Set();
  for (const profesional of pros) {
    getAvailableSlots({
      fecha,
      serviceDuration: duracion,
      profesional,
      citasDelNegocio: citas,
      bloqueos,
      businessSchedule: ctx.businessSettings?.schedule || [],
      closedDays: ctx.businessSettings?.closedDays || [],
      aplicarAnticipacion: true,
      minAdvanceMinutes: ctx.businessSettings?.minAdvanceMinutes || 0,
      ahora,
    }).forEach((h) => todas.add(h));
  }
  return [...todas].sort();
}

// ───────────────────────── Días cerrados / feriados ─────────────────────────

const DIAS_MIN = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES_MIN = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

// ¿El negocio (o la sucursal de este número) está cerrado en `fecha`? Cuenta
// el día marcado como cerrado/feriado y el día de la semana cerrado en el horario.
function cierreDelDia(ctx, branch, fecha) {
  const cierre = findClosure(ctx.businessSettings?.closedDays || [], fecha, branch || null);
  if (cierre) return { motivo: cierre.reason || '' };
  const dayName = DAY_NAMES_MON_FIRST[(new Date(`${fecha}T12:00:00`).getDay() + 6) % 7];
  const dia = (ctx.businessSettings?.schedule || []).find((x) => x?.day === dayName);
  if (dia && dia.status !== 'Disponible') return { motivo: '' };
  return null;
}

// Cierre de HOY con el día en que se vuelve a atender ("mañana" / "el lunes"),
// o null si hoy se atiende. Un día con horario especial (ej. 08:00–12:00)
// cuenta como cerrado solo cuando ya pasó su hora de cierre (`ya: true`).
export function cierreDeHoy(ctx, branch, ahora = ahoraNegocio()) {
  const hoy = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate(), 12);
  let cierre = cierreDelDia(ctx, branch, isoLocal(hoy));
  if (!cierre) {
    const especial = findSpecialHours(ctx.businessSettings?.closedDays || [], isoLocal(hoy), branch || null);
    const [h, m] = String(especial?.openEnd || '').split(':').map(Number);
    if (!especial || ahora.getHours() * 60 + ahora.getMinutes() < h * 60 + m) return null;
    cierre = { motivo: especial.reason || '', ya: true };
  }
  let vuelve = '';
  for (let i = 1; i <= 60; i++) {
    const d = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() + i, 12);
    if (cierreDelDia(ctx, branch, isoLocal(d))) continue;
    vuelve = i === 1 ? 'mañana'
      : i <= 6 ? `el ${DIAS_MIN[d.getDay()]}`
      : `el ${DIAS_MIN[d.getDay()]} ${d.getDate()} de ${MESES_MIN[d.getMonth()]}`;
    break;
  }
  return { ...cierre, vuelve };
}

// Día cerrado: no se ofrece «Hablar con alguien» (no hay quién responda).
// Se quitan esos botones/filas si queda al menos otra opción.
const ES_HABLAR = /hablar con alguien/i;
function sinHablarConAlguien(resultado) {
  if (!resultado) return resultado;
  const limpiar = (i) => {
    if (!i?.action) return i;
    const out = JSON.parse(JSON.stringify(i));
    const btns = out.action.buttons;
    if (Array.isArray(btns)) {
      const quedan = btns.filter((b) => !ES_HABLAR.test(b?.reply?.title || ''));
      if (quedan.length && quedan.length !== btns.length) out.action.buttons = quedan;
    }
    for (const sec of out.action.sections || []) {
      const quedan = (sec.rows || []).filter((r) => !ES_HABLAR.test(r?.title || ''));
      if (quedan.length && quedan.length !== sec.rows.length) sec.rows = quedan;
    }
    if (out.body?.text) out.body.text = out.body.text.replace(/\s*Toca «Hablar con alguien»[^.]*\./g, '').trim();
    return out;
  };
  return {
    ...resultado,
    replyText: typeof resultado.replyText === 'string'
      ? resultado.replyText.replace(/\n?\d\. Hablar con alguien/g, '').replace(/\s*Toca «Hablar con alguien»[^.]*\./g, '').trim()
      : resultado.replyText,
    interactive: limpiar(resultado.interactive),
    preMessages: (resultado.preMessages || []).map((pm) => ({ ...pm, interactive: limpiar(pm.interactive) })),
  };
}

// ───────────────────────── Avisos ─────────────────────────

// Cita con profesional: push al profesional + reevaluar Pendientes del día.
function avisarNuevaCita(negocioId, cita) {
  sendNotification({
    // Con anticipo: "Reserva por confirmar" (el dueño la confirma al ver el pago).
    tipo: cita.deposit ? 'RESERVA_POR_CONFIRMAR' : 'RESERVA_CREADA_CLIENTE',
    negocioId,
    data: { citaId: cita.id, clientName: cita.clientName, time: cita.time, date: cita.date, ...(cita.deposit ? { amount: cita.deposit.amount } : {}) },
    targetProfessionalId: cita.professionalId,
  }).catch((err) => logger.warn('[assistantEngine] Push falló:', err.message));

  // Este profesional se ocupó: alguna Pendiente puede quedar con un único candidato.
  reevaluatePending({ negocioId, date: cita.date })
    .catch((err) => logger.warn('[assistantEngine] reevaluatePending falló:', err.message));
}

// Cita Pendiente: el backend asigna (si hay un único candidato) o avisa a los
// candidatos. Si falla, se avisa solo a los admins (igual que ClienteApp).
async function procesarPendiente(negocioId, cita) {
  try {
    return await processPendingCita({ negocioId, citaId: cita.id });
  } catch (err) {
    logger.warn('[assistantEngine] processPendingCita falló:', err.message);
    sendNotification({
      tipo: 'RESERVA_CREADA_CLIENTE',
      negocioId,
      data: { clientName: cita.clientName, time: cita.time },
      targetProfessionalIds: [],
    }).catch(() => {});
    return null;
  }
}

// Aviso a los admins de que un cliente pidió hablar con alguien.
function avisarContacto(negocioId, phone, clientName) {
  sendNotification({
    tipo: 'CLIENTE_QUIERE_HABLAR',
    negocioId,
    data: { clientName, clientPhone: `+${phone}` },
    targetProfessionalIds: [], // solo admins
  }).catch((err) => logger.warn('[assistantEngine] Push contacto falló:', err.message));
}

// Número vinculado a una sucursal (whatsappAccounts.branch): el bot solo usa
// profesionales de esa sucursal. Es una copia: el contexto en caché es compartido.
function contextoDeSucursal(ctx, branch) {
  if (!branch) return ctx;
  const pros = ctx.profesionales.filter((p) => (p.branch || '') === branch);
  if (pros.length === 0) {
    logger.warn(`[assistantEngine] Sucursal "${branch}" sin profesionales activos en ${ctx.negocioId}; se usan todos.`);
    return ctx;
  }
  return { ...ctx, profesionales: pros };
}

// ───────────────────────── Motor ─────────────────────────

// Personalidad (assistantConfig.personalidad): el motor arma la respuesta y
// aquí se ajusta cómo habla (usted / sin emojis). Sin configurar = como siempre.
export async function assistantEngine(args) {
  // `extra.aviso`: el motor lo llena cuando el cliente mandó fotos/archivos
  // junto con un texto ("Recibí tus fotos 📷"); va delante de la respuesta.
  const extra = { aviso: '' };
  let resultado = await motor(args, extra);
  if (extra.aviso) resultado = conAvisoDelante(resultado, extra.aviso);
  try {
    const ctx = await getBusinessContext(args.negocioId);
    if (cierreDeHoy(ctx, args.branch || null)) resultado = sinHablarConAlguien(resultado);
    return aplicarVoz(resultado, vozDe(ctx));
  } catch {
    return resultado;
  }
}

function vozDe(ctx) {
  return crearVoz(ctx?.assistantConfig?.personalidad, { negocio: ctx?.businessName || '', hora: ahoraNegocio().getHours() });
}

// Antepone un aviso a una respuesta ya armada (texto e interactivo).
function conAvisoDelante(resultado, aviso) {
  if (!resultado || (!resultado.replyText && !resultado.interactive)) return resultado;
  return {
    ...resultado,
    replyText: resultado.replyText ? `${aviso}\n\n${resultado.replyText}` : resultado.replyText,
    interactive: resultado.interactive?.body?.text
      ? { ...resultado.interactive, body: { ...resultado.interactive.body, text: recortar(`${aviso}\n\n${resultado.interactive.body.text}`, 1024) } }
      : resultado.interactive,
  };
}

// "Recibí tus 3 fotos 📷" / aviso de audios y archivos que no se pueden abrir
// (con el tono de la personalidad configurada).
function textoArchivosRecibidos(fotos, otros, voz) {
  const foto = fotos === 1 ? 'Recibí tu foto 📷' : `Recibí tus ${fotos} fotos 📷`;
  if (fotos > 0 && otros > 0) return `${foto} ${voz.archivos()}`;
  if (fotos > 0) return foto;
  return voz.archivos();
}

// `media`: lista de fotos del lote (o una sola foto, formato anterior).
// `unsupportedCount`: audios/videos/documentos del lote.
// `mediaAuth`: credenciales para descargar esas fotos (YCloud o token de Meta);
// solo en memoria, nunca se guarda.
async function motor({ negocioId, phone, message, messageId, branch = null, referral = null, media = null, unsupportedCount = 0, mediaAuth = null }, extra = { aviso: '' }) {
  const context = contextoDeSucursal(await getBusinessContext(negocioId), branch);
  const voz = vozDe(context);

  // Sin la capacidad `asistenteWhatsapp` el bot no responde nada (tampoco
  // gasta mensajes). El webhook ya lo valida; esto cubre cualquier otra
  // entrada al engine (ej. /assistant/test).
  if (!canUse(context.capabilities, 'asistenteWhatsapp')) {
    return { replyText: null, conversation: null, blockedReason: 'capacidad_no_incluida' };
  }

  // Negocio suspendido/vencido o asistente apagado: no se toman reservas.
  if (context.isBlocked || !context.assistantEnabled) {
    return { replyText: `Por ahora ${context.businessName} no está recibiendo reservas por WhatsApp.`, conversation: null };
  }

  let conversation = await getOrCreateConversation(negocioId, phone);

  // Meta puede reentregar el mismo mensaje más de una vez; sin esto se
  // procesaría dos veces y se mandarían respuestas cruzadas/duplicadas.
  if (messageId && conversation.lastMessageId === messageId) {
    return { replyText: null, conversation };
  }

  // El cliente escribió a otro número (otra sucursal) del mismo negocio:
  // la conversación a medias de la otra sucursal se reinicia.
  const sucursalChat = branch || '';
  if ((conversation.waBranch || '') !== sucursalChat) {
    if (!['welcome', 'human'].includes(conversation.currentFlow)) {
      conversation = await resetConversation(negocioId, phone);
    }
    conversation = await updateConversation(negocioId, phone, { waBranch: sucursalChat });
  }

  let texto = (message || '').trim();

  // Modo "hablar con alguien": el bot no contesta mientras dure, salvo que el
  // cliente escriba "menu". Al vencer, el chat vuelve al bot normalmente.
  if (conversation.currentFlow === 'human') {
    const hasta = Date.parse(conversation.humanUntil || '') || 0;
    const vuelveAlBot = /^(menu|menú)$/i.test(texto);
    if (Date.now() < hasta && !vuelveAlBot) {
      if (messageId) await updateConversation(negocioId, phone, { lastMessageId: messageId });
      return { replyText: null, conversation };
    }
    conversation = await resetConversation(negocioId, phone);
    if (vuelveAlBot) {
      if (messageId) await updateConversation(negocioId, phone, { lastMessageId: messageId });
      return responder(await bienvenida(), conversation);
    }
  }

  // Se mide ANTES de guardar lastMessageId (eso actualiza updatedAt).
  const ultimaActividad = Date.parse(conversation.updatedAt || '') || 0;
  const expirada = conversation.currentFlow !== 'welcome' && Date.now() - ultimaActividad > CONVERSATION_TIMEOUT_MS;

  if (messageId) {
    conversation = await updateConversation(negocioId, phone, { lastMessageId: messageId });
  }

  // Anticipos: foto o PDF mientras una reserva espera el anticipo = comprobante.
  const archivosRecibidos = (Array.isArray(media) ? media : [media]).filter(Boolean);
  if (archivosRecibidos.some(esComprobante) && conversation.currentFlow !== 'collecting_intake') {
    const esperando = await findAwaitingByPhone(negocioId, phone).catch(() => null);
    if (esperando) return recibirComprobante(esperando, archivosRecibidos.find(esComprobante));
  }

  // Aviso del link público ("Pagué el anticipo… Te envío el comprobante") sin
  // comprobante: la cola ya esperó la foto un rato y no llegó, así que se pide.
  // (Si llegó, vino en el mismo lote y la atendió el bloque de arriba.)
  if (esAvisoDeAnticipo(texto) && conversation.currentFlow !== 'collecting_intake') {
    const respuesta = await responderAvisoDeAnticipo();
    if (respuesta) return respuesta;
  }

  // Va DESPUÉS de los anticipos: un comprobante que llega con la marca del
  // anuncio es un comprobante, no un cliente nuevo.
  // Cliente que llega desde un anuncio (Click to WhatsApp: viene `referral`,
  // o el texto típico "Quiero más información"): saludo + qué información
  // desea. Con referral se reinicia lo que estuviera a medias; solo por texto,
  // únicamente si estaba en el inicio (para no cortar una reserva en curso).
  if (esMensajeDeAnuncio(message, referral) && (referral || expirada || conversation.currentFlow === 'welcome')) {
    if (conversation.currentFlow !== 'welcome') conversation = await resetConversation(negocioId, phone);
    return responder(await bienvenidaAnuncio(), conversation);
  }

  if (expirada) {
    conversation = await resetConversation(negocioId, phone);
    return responder(prefijo(`Tu conversación anterior quedó sin terminar, empecemos de nuevo.\n\n`, await bienvenida()), conversation);
  }

  // Fotos y archivos (el lote completo llega en un solo llamado).
  // PDFs: solo sirven como comprobante del anticipo; aquí cuentan como "otros archivos".
  const fotos = archivosRecibidos.filter((f) => !/pdf/i.test(String(f.mimeType || '')));
  const otrosArchivos = (Number(unsupportedCount) || 0) + (archivosRecibidos.length - fotos.length);
  const esperaFoto = conversation.currentFlow === 'collecting_intake' && campoActual()?.type === 'image';
  if (esperaFoto) {
    // El formulario pide una foto: se usa la primera; el formulario avanza una sola vez.
    media = fotos[0] || null;
    if (fotos.length > 1) extra.aviso = `Recibí ${fotos.length} fotos, usé la primera 📷`;
  } else {
    media = null; // fuera del formulario no se guardan fotos
    if (fotos.length > 0 || otrosArchivos > 0) {
      const aviso = textoArchivosRecibidos(fotos.length, otrosArchivos, voz);
      // Solo fotos/archivos: una respuesta corta con opciones (sin repetir el saludo).
      if (!texto) return responder(await menuTrasArchivos(aviso, { conPregunta: otrosArchivos === 0 }), conversation);
      // Con texto (o descripción de la foto): se responde al texto con el aviso delante.
      extra.aviso = aviso;
    }
  }

    // Los botones/listas llevan el paso en que se enviaron ("choosing_time|3").
  // Si el cliente toca un mensaje VIEJO de otro paso, no se mezcla con el paso
  // actual (antes un "2" de la lista de profesionales se tomaba como hora 2).
  const marca = texto.match(/^([a-z_]+)\|(.+)$/);
  if (marca) {
    if (marca[1] !== conversation.currentFlow && !BOTON_GLOBAL.test(marca[2])) {
      return responder(prefijo('Esa opción era de un mensaje anterior 🙂 Elige aquí:', await menuActual()), conversation);
    }
    texto = marca[2];
    // Tocó una opción: se entendió, el contador de "no entendí" vuelve a cero.
    if (Number(conversation.stepMisses) > 0) {
      conversation = await updateConversation(negocioId, phone, { stepMisses: 0 });
    }
  }

  // Anticipos: botones de la tarjeta del QR, o "ya pagué" escrito.
  const botonAnticipo = texto.match(/^anticipo_(pague|cancelar)\|([A-Za-z0-9_-]+)$/);
  if (botonAnticipo) return accionAnticipo(botonAnticipo[1], botonAnticipo[2]);
  if (/^ya\s*pagu[eé]/i.test(texto)) {
    const esperando = await findAwaitingByPhone(negocioId, phone).catch(() => null);
    if (esperando) return accionAnticipo('pague', esperando.id);
  }

  // «Hablar con alguien» desde cualquier paso, escrito o con botón.
  if (PIDE_PERSONA.test(texto)) return hablarConAlguien();

  // «Ver opciones» (tras dos mensajes sin entender): el menú del paso actual.
  if (/^(ver_opciones|opciones|ver opciones)$/i.test(texto)) {
    return responder(await menuActual(), conversation);
  }

  if (/^(salir|reiniciar|menu|menú|0)$/i.test(texto) && conversation.currentFlow !== 'welcome') {
    conversation = await resetConversation(negocioId, phone);
    return responder(await bienvenida(), conversation);
  }

  // "cancelar", "quiero cancelar"... cancela la operación en curso, nunca una
  // cita ya agendada (eso lo ve el equipo con «Hablar con alguien»).
  if (!/^(svc:|cat:|info_)/i.test(texto) && INTENCION_CANCELAR.test(texto)) {
    const { tl, g } = context.terms;
    const flujo = conversation.currentFlow;
    const reprogramando = Boolean(conversation.rescheduleCitaId);
    conversation = await resetConversation(negocioId, phone);
    const aviso = flujo === 'welcome'
      ? `No tienes ninguna reserva en curso. Si quieres cancelar ${g('appointment', 'un', 'una')} ${tl('appointment')} ${g('appointment', 'agendado', 'agendada')}, toca «Hablar con alguien» y el equipo te ayuda.`
      : reprogramando
        ? `Listo, dejé la reprogramación. Tu ${tl('appointment')} sigue como estaba ✅`
        : 'Listo, cancelé la reserva en curso.';
        return responder(menuBotones({
          texto: `${aviso}\n\n1. Agendar\n2. Hablar con alguien`,
          cuerpo: aviso,
          botones: flujo === 'welcome'
            ? [{ id: '2', title: 'Hablar con alguien' }, { id: 'otra', title: 'Volver al menú' }]
            : [{ id: '1', title: cabe(`Agendar ${tl('appointment')}`, 20, 'Agendar') }, { id: '2', title: 'Hablar con alguien' }],
        }), conversation);
      }

  // "Más opciones" en las listas de WhatsApp (máx. 10 filas por lista).
  if (/^(mas|más)$/i.test(texto) && FLUJOS_CON_LISTA.has(conversation.currentFlow)) {
    conversation = await updateConversation(negocioId, phone, {
      listPage: paginaActual(conversation) + 1,
      listPageFlow: conversation.currentFlow,
    });
    return responder(menuDelPaso(), conversation);
  }

    // Frases libres ("quiero cancelar mi cita", "necesito reprogramar", "cambiar la
  // hora de mi cita"...) en cualquier paso: si tiene citas próximas, va directo
  // a cancelar o reprogramar. No aplica mientras confirma algo o da su nombre.
  const esBoton = /^(cita_|si_|no_|svc:|cat:|info_)/i.test(texto); // ids de botones, no frases
  const intencion = !esBoton && !FLUJOS_SIN_INTENCION.has(conversation.currentFlow) && INTENCION_REPROGRAMAR.test(texto);
  if (intencion) {
    const citas = (await findUpcomingCitas(negocioId, phone, ahoraNegocio())).map(resumenCita);
    conversation = await resetConversation(negocioId, phone);
    const { tl, g } = context.terms;
    if (citas.length === 0) {
      return responder(prefijo(`No encontré ${tl('appointments')} ${g('appointment', 'próximos', 'próximas')} con este número.`, await bienvenida()), conversation);
    }
    conversation = await updateConversation(negocioId, phone, {
      citaOptions: citas,
      manageCitaId: citas.length === 1 ? citas[0].id : null,
    });
    if (citas.length === 1) {
      return iniciarReprogramacion(citas[0]);
    }
    return responder(prefijo(`¿Qué ${tl('appointment')} quieres reprogramar?`, mensajeConCitas(await nombreDelCliente(), citas)), conversation);
  }
  
  // "Atrás" / "volver": un paso atrás en la reserva.
  if (ATRAS.test(texto) && conversation.currentFlow !== 'welcome') {
    const atras = await pasoAtras();
    if (atras) return atras;
  }

  switch (conversation.currentFlow) {
    case 'welcome': {
      // ── Citas próximas: elegir, reprogramar, cancelar ──
      const elegirCita = texto.match(/^cita_(\d+)$/i);
      if (elegirCita) {
        const cita = (conversation.citaOptions || [])[parseInt(elegirCita[1], 10) - 1];
        if (cita) return mostrarGestionCita(cita);
      }
      if (/^cita_reprogramar$|^reprogramar$/i.test(texto) && citaSeleccionada()) {
        return iniciarReprogramacion(citaSeleccionada());
      }
      
      if (/^otra$/i.test(texto)) {
        const cierre = cierreDeHoy(context, branch);
        if (cierre) return responder(mensajeCerrado(await nombreDelCliente(), cierre, conversation.citaOptions || []), conversation);
        return responder(mensajeBienvenida(context, await nombreDelCliente(), conversation.repeatOption), conversation);
      }
      if (/^info_servicios$/i.test(texto)) return responder(mensajeServiciosYPrecios(0), conversation);
      // Filas de «Servicios y precios»: un servicio (entra a agendar) o la página siguiente.
      const infoSvc = texto.match(/^info_svc\|(.+)$/);
      if (infoSvc) return agendarServicioInfo(infoSvc[1]);
      const infoMas = texto.match(/^info_mas\|(\d+)$/);
      if (infoMas) return responder(mensajeServiciosYPrecios(Number(infoMas[1])), conversation);
      // Salón: una categoría de «Servicios y precios» (y su página).
      const infoCat = texto.match(/^info_cat\|(.+)\|(\d+)$/);
      if (infoCat) return responder(mensajeServiciosYPrecios(Number(infoCat[2]), infoCat[1]), conversation);
      if (/^info_ubicacion$/i.test(texto)) return responder(mensajeUbicacion(), conversation);
      if (/^2$|hablar|persona|humano|asesor|ayuda/i.test(texto)) {
        return hablarConAlguien();
      }
      if (/repetir/i.test(texto) && conversation.repeatOption) {
        return repetirUltimaCita();
      }
      const nombrado = profesionalNombrado(context.profesionales, texto);
      if (/^1$|agendar|reservar|\b(una|otra)\s+(cita|reserva|turno)\b|\bpa(ra)?\s+(hoy|ma[ñn]ana)\b|\b(hay|tienen|tiene)\s+(lugar|espacio|campo|turno|cupo)/i.test(texto)) {
        if (nombrado) return agendarCon(nombrado);
        conversation = await updateConversation(negocioId, phone, { currentFlow: 'choosing_service', selectedServices: null, ...SIN_PREFERENCIA });
        return responder(mensajeServicios(context), conversation);
      }
      // "Quisiera un corte para hoy con Luis": agendar con Luis.
      if (nombrado && /\b(quiero|quisiera|kiero|necesito|cita|turno|hoy|ma[ñn]ana)\b/i.test(texto)) return agendarCon(nombrado);
      // Preguntas escritas: "¿cuánto cuesta un corte?", "¿tienen alisado?",
      // "precios", "¿dónde están?", "horario"...
      const consulta = respuestaConsultaServicios(texto);
      if (consulta) return responder(consulta, conversation);
      if (pideUbicacion(texto)) return responder(mensajeUbicacion(), conversation);
      // "¿Se encuentra Martín?" / "cita con Martín": agendar con ese profesional.
      if (nombrado) return agendarCon(nombrado);
      return respuestaSinEntender(texto);
    }

    // ── Agendar ──

    // El profesional nombrado ya no tiene horarios hoy (agendarCon).
    case 'pro_unavailable_today': {
      const info = conversation.proUnavailable || {};
      // Respuesta escrita con el número de la opción ("2").
      const ids = ['conpro', ...(info.otrosHoy ? ['otrohoy'] : []), 'otrodia'];
      if (/^\d$/.test(texto) && ids[Number(texto) - 1]) texto = ids[Number(texto) - 1];
      if (/^otrohoy$|otr[oa] (profesional|barbero|persona)|alguien m[aá]s/i.test(texto) && info.otrosHoy) {
        conversation = await updateConversation(negocioId, phone, {
          currentFlow: 'choosing_service', preferredStaffId: null, excludeStaffId: info.staffId || null, pickDate: false, todayNoticeShown: false,
        });
        return responder(mensajeServicios(context), conversation);
      }
      if (/^otrodia$|otro d[ií]a|otra fecha/i.test(texto)) {
        conversation = await updateConversation(negocioId, phone, { currentFlow: 'choosing_service', pickDate: true });
        return responder(mensajeServicios(context), conversation);
      }
      if (/^conpro$|agendar|s[ií]\b|dale|ok|bueno|ma[ñn]ana/i.test(texto)) {
        conversation = await updateConversation(negocioId, phone, { currentFlow: 'choosing_service', pickDate: false });
        return responder(mensajeServicios(context), conversation);
      }
      return sinEntenderEnPaso(mensajeProNoDisponible(info));
    }

    case 'choosing_service': {
      const navCat = await navegarCategorias(texto, serviciosDelPaso());
      if (navCat) return navCat;
      const gruposPaso = gruposDe(serviciosDelPaso());
      const abiertoPaso = grupoAbierto(gruposPaso);
      // Dentro de una categoría, los números son los de esa lista.
      const servicios = abiertoPaso ? abiertoPaso.services : serviciosDelPaso();
      // Toque en la lista: id estable del servicio ("svc:<id>"). Escrito a mano: número(s) de la lista.
      const porId = texto.match(/^svc:(.+)$/);
      let elegidos;
      if (porId) {
        const s = serviciosDelPaso().find((x) => String(x.id) === porId[1]);
        if (!s) return responder(prefijo(`Esa opción ya no está disponible.`, mensajeServicios(context)), conversation);
        elegidos = [s];
      } else {
        // En la lista de categorías un número es una categoría (ya resuelto arriba).
        const indices = gruposPaso && !abiertoPaso ? null : parsearIndices(texto, servicios.length);
        if (indices) {
          elegidos = indices.map((i) => servicios[i]);
        } else {
          // "Cambiar de barbero" cuando venía con uno nombrado: se quita la preferencia.
          if (conversation.preferredStaffId && OTRO_PROFESIONAL.test(texto)) {
            conversation = await updateConversation(negocioId, phone, { ...SIN_PREFERENCIA });
            return responder(prefijo(`Listo, elige primero ${context.terms.g('service', 'el', 'la')} ${context.terms.tl('service')} y después con quién.`, mensajeServicios(context)), conversation);
          }
          // "el Luis" / "con Luis": agendar con ese profesional.
          const nombradoAqui = ES_PREGUNTA.test(texto) ? null : profesionalNombrado(context.profesionales, texto);
          if (nombradoAqui && !conversation.preferredStaffId) return agendarCon(nombradoAqui);
          // Una pregunta ("¿cuánto demora el tinte?") se responde, no se toma como elección.
          if (ES_PREGUNTA.test(texto)) return sinEntenderEnPaso(mensajeServicios(context));
          // Nombre escrito: "barba" elige Barba (no "Corte + Barba"); "corte" con dos
          // servicios posibles pregunta cuál, solo con esos.
          // El nombre se busca en todos (no solo en la categoría abierta).
          const exacto = servicioExacto(texto, serviciosDelPaso());
          const porNombre = exacto ? null : buscarServicios(texto, serviciosDelPaso());
          if (exacto) elegidos = [exacto];
          else if (porNombre?.tipo === 'coincidencias' && porNombre.servicios.length === 1) elegidos = porNombre.servicios;
          else if (porNombre?.tipo === 'coincidencias') return responder(mensajeCualServicio(porNombre.servicios), conversation);
          else return sinEntenderEnPaso(mensajeServicios(context));
        }
      }
      if (profesionalesPara(context, elegidos.map((s) => s.id)).length === 0) {
        const { tl, g } = context.terms;
        return responder(prefijo(`${g('professional', 'Ningún', 'Ninguna')} ${tl('professional')} realiza ${g('service', 'todos esos', 'todas esas')} ${tl('services')} ${g('service', 'juntos', 'juntas')}. Elige de nuevo.\n\n`, mensajeServicios(context)), conversation);
      }
      conversation = await updateConversation(negocioId, phone, { selectedServices: elegidos.map(aServicioCita) });
      return irAProfesionales();
    }

    case 'choosing_extra_service': {
      const navCat = await navegarCategorias(texto, serviciosExtraCompatibles());
      if (navCat) return navCat;
      const servicios = serviciosOfrecidos(context);
      const gruposExtra = gruposDe(serviciosExtraCompatibles());
      const abiertoExtra = grupoAbierto(gruposExtra);
      const porId = texto.match(/^svc:(.+)$/);
      const idx = parseInt(texto, 10) - 1;
      // Con categorías, el número es la posición dentro de la categoría abierta.
      const buscado = porId ? porId[1] : gruposExtra ? abiertoExtra?.services[idx]?.id : servicios[idx]?.id;
      const extra = serviciosExtraCompatibles().find((s) => String(s.id) === String(buscado));
      if (!extra) return sinEntenderEnPaso(mensajeServiciosExtra());

      conversation = await updateConversation(negocioId, phone, {
        selectedServices: [...serviciosDe(conversation), aServicioCita(extra)],
      });
      return irAProfesionales();
    }

    case 'choosing_staff': {
      const pros = (conversation.staffOptionsIds || [])
        .map((id) => context.profesionales.find((p) => p.id === id))
        .filter(Boolean);
      if (/^agregar$/i.test(texto) && serviciosExtraCompatibles().length > 0) {
        conversation = await updateConversation(negocioId, phone, { currentFlow: 'choosing_extra_service' });
        return responder(mensajeServiciosExtra(), conversation);
      }
      // "No sé quién es": tarjetas con foto, de a FOTOS_POR_TANDA.
      if (/^fotos$|no s[eé] qui[eé]n/i.test(texto) || /^masfotos$/i.test(texto)) {
        const pagina = /^masfotos$/i.test(texto) ? (Number(conversation.photoPage) || 0) + 1 : 0;
        conversation = await updateConversation(negocioId, phone, { photoPage: pagina });
        return mostrarFotos(pros, pagina);
      }
      if (/^lista$/i.test(texto)) {
        return responder(mensajeProfesionales(pros), conversation);
      }
      const idx = parseInt(texto, 10) - 1;
      const opciones = opcionesCualquiera(pros, context.terms);
      // Número de la lista o nombre escrito ("con Ignacio").
      const profesional = pros[idx] || (/^\d+$/.test(texto) ? null : profesionalNombrado(pros, texto));
      const cualquiera = profesional ? null : (opciones[idx - pros.length] || (opciones.length === 1 && CUALQUIERA.test(texto) ? opciones[0] : null));
      if (!profesional && !cualquiera) return sinEntenderEnPaso(mensajeProfesionales(pros));

      const selectedStaff = profesional
        ? { id: profesional.id, name: profesional.name, branch: profesional.branch || '' }
        : { id: PENDING_ID, name: cualquiera.label, branch: cualquiera.branch, candidateIds: cualquiera.candidateIds };

      conversation = await updateConversation(negocioId, phone, { selectedStaff });
      return ofrecerHorarios();
    }

    case 'choosing_date': {
      const dias = conversation.dateOptionsCache || [];
      const idx = parseInt(texto, 10) - 1;
      const dia = dias[idx];
      if (!dia) return sinEntenderEnPaso(mensajeFechas(dias));

      const slots = await slotsParaFecha(context, prosElegidos(context, conversation), dia.id, totalDuracion(conversation));
      if (slots.length === 0) {
        return responder(prefijo(`No hay horarios libres ese día.\n\n`, mensajeFechas(dias)), conversation);
      }

      conversation = await updateConversation(negocioId, phone, {
        currentFlow: 'choosing_time',
        selectedDate: dia.id,
        availableSlotsCache: slots,
      });
      return responder(mensajeHoras(slots, dia.id), conversation);
    }

    case 'choosing_time': {
      // "en la tarde", "en la noche", "temprano": solo los horarios de esa parte del día.
      const franja = franjaDelDia(texto);
      if (franja && !horaEscrita(texto)) {
        const todas = conversation.availableSlotsCache || [];
        const enFranja = todas.filter((h) => franja.desde <= h && h < franja.hasta);
        if (enFranja.length === 0) {
          return responder(prefijo(`No quedan horarios ${franja.nombre} ese día. Estos son los disponibles:`, mensajeHoras(todas, conversation.selectedDate)), conversation);
        }
        return responder(mensajeHorasDe(todas, enFranja, conversation.selectedDate, franja.nombre), conversation);
      }
      if (/^otrodia$/i.test(texto) || (OTRA_FECHA.test(texto) && !horaEscrita(texto))) {
        const dias = diasParaConversacion(context, conversation);
        conversation = await updateConversation(negocioId, phone, { currentFlow: 'choosing_date', dateOptionsCache: dias });
        return responder(mensajeFechas(dias), conversation);
      }
      const slots = conversation.availableSlotsCache || [];
      const tocada = leerIdHora(texto);
      // Número de la lista (lo que manda la lista) u hora escrita ("10:30", "a las 3").
      // Antes "10:30" se leía como la opción 10 de la lista.
      const escrita = tocada || /^\d{1,2}$/.test(texto) ? null : horaEscrita(texto, slots);
      let hora = escrita ? (slots.includes(escrita) ? escrita : null) : (/^\d{1,2}$/.test(texto) ? slots[parseInt(texto, 10) - 1] : null);
      // Tocó una fila: trae su propio día y hora, aunque sea de una lista anterior.
      if (tocada) {
        if (tocada.staffId !== String(conversation.selectedStaff?.id || '')) {
          return responder(prefijo('Esa opción era de un mensaje anterior 🙂 Elige aquí:', mensajeHoras(slots, conversation.selectedDate)), conversation);
        }
        const mismoDia = tocada.fecha === conversation.selectedDate;
        const libres = mismoDia
          ? slots
          : tocada.fecha < isoLocal(ahoraNegocio())
            ? []
            : await slotsParaFecha(context, prosElegidos(context, conversation), tocada.fecha, totalDuracion(conversation));
        if (!mismoDia && libres.length) {
          conversation = await updateConversation(negocioId, phone, {
            currentFlow: 'choosing_time', selectedDate: tocada.fecha, availableSlotsCache: libres,
          });
        }
        if (!libres.includes(tocada.hora)) {
          return responder(prefijo('Esa hora ya no está libre. Estos son los horarios disponibles:', mensajeHoras(conversation.availableSlotsCache || [], conversation.selectedDate)), conversation);
        }
        hora = tocada.hora;
      }
      if (!hora && escrita) {
        return responder(prefijo('Esa hora no está libre. Estos son los horarios disponibles:', mensajeHoras(slots, conversation.selectedDate)), conversation);
      }
      if (!hora) return sinEntenderEnPaso(mensajeHoras(slots, conversation.selectedDate));

            // Reprogramando: no se pide nombre, se confirma el cambio.
            if (conversation.rescheduleCitaId) {
              conversation = await updateConversation(negocioId, phone, { currentFlow: 'confirming_reschedule', selectedTime: hora });
              return responder(mensajeResumenReprogramar(conversation), conversation);
            }

      // Cliente ya conocido (reservó antes por WhatsApp o está en Clientes): no se pregunta el nombre.
      const nombreConocido = await nombreDelCliente();
      if (nombreConocido) {
        conversation = await updateConversation(negocioId, phone, {
          currentFlow: 'confirming',
          selectedTime: hora,
          clientName: nombreConocido,
        });
        return mostrarResumen();
      }

      conversation = await updateConversation(negocioId, phone, {
        currentFlow: 'awaiting_name',
        selectedTime: hora,
      });
      return responder('¿A nombre de quién hago la reserva?', conversation);
    }

    case 'awaiting_name': {
      const nombre = limpiarNombre(texto);
      if (!nombreValido(nombre)) {
        return responder('Escribe tu nombre para la reserva (ej: Juan Pérez).', conversation);
      }

      conversation = await updateConversation(negocioId, phone, {
        currentFlow: 'confirming',
        clientName: nombre,
      });
      return mostrarResumen();
    }

    case 'confirming': {
      if (/^1$|confirmar|^si$|^sí$/i.test(texto)) {
        return confirmarReserva();
      }
      if (/^nombre$|cambiar nombre/i.test(texto)) {
        conversation = await updateConversation(negocioId, phone, { currentFlow: 'awaiting_name' });
        return responder('¿A nombre de quién hago la reserva?', conversation);
      }
      if (/^2$/i.test(texto)) {
        conversation = await resetConversation(negocioId, phone);
        return responder('Reserva cancelada. Escribe cuando quieras volver a empezar.', conversation);
      }
      return sinEntenderEnPaso(mensajeResumen(conversation));
    }

        
    
    // ── Formulario del negocio (peluquería canina: datos de la mascota) ──

    case 'confirming_pet': {
      const oferta = conversation.intakeOffer;
      if (oferta && /^misma$|^1$|^s[ií]\b/i.test(texto)) {
        conversation = await updateConversation(negocioId, phone, { intakeValues: oferta, intakeOffer: null });
        return siguientePreguntaIntake();
      }
      if (/^otra$|^2$|^no\b|otra mascota/i.test(texto) || !oferta) {
        conversation = await updateConversation(negocioId, phone, { intakeValues: null, intakeOffer: null });
        return siguientePreguntaIntake();
      }
      return responder(prefijo(voz.noEntendi(), mensajeOfertaMascota(oferta)), conversation);
    }

    case 'collecting_intake': {
      const campo = campoActual();
      if (!campo) return siguientePreguntaIntake();
      const valores = { ...(conversation.intakeValues || {}) };
      const quiereOmitir = /^omitir$|^no s[eé]$|^no (lo )?recuerdo$|^no tengo$|^saltar$/i.test(texto);

      if (quiereOmitir && campo.required) {
        return responder(prefijo('Este dato es necesario para la reserva.', preguntaIntake(campo, valores)), conversation);
      }
      if (quiereOmitir) {
        valores[campo.key] = null; // preguntado y omitido
      } else if (campo.type === 'image') {
        if (!media) {
          return responder(prefijo('Envíame la foto como imagen 📷', preguntaIntake(campo, valores)), conversation);
        }
        if (!puedeDescargar(media, mediaAuth)) {
          logger.warn(`[assistantEngine] Foto sin link descargable (${negocioId})`);
          return responder(prefijo('No pude recibir la foto por este medio.', preguntaIntake(campo, valores)), conversation);
        }
        try {
          valores[campo.key] = await guardarFotoDeWhatsApp(media, { auth: mediaAuth });
        } catch (err) {
          logger.warn('[assistantEngine] Foto de la mascota falló:', err.message);
          return responder(prefijo('No pude guardar esa foto. Prueba con otra imagen (JPG o PNG).', preguntaIntake(campo, valores)), conversation);
        }
      } else {
        const v = cleanFieldValue(campo, texto, { hoyIso: isoLocal(ahoraNegocio()) });
        if (v === null) {
          return responder(prefijo(ayudaCampo(campo), preguntaIntake(campo, valores)), conversation);
        }
        valores[campo.key] = v;
      }
      conversation = await updateConversation(negocioId, phone, { intakeValues: valores });
      return siguientePreguntaIntake();
    }

        case 'confirming_reschedule': {
          if (/^1$|confirmar|^s[ií]$/i.test(texto)) return confirmarReprogramacion();
          if (/^2$/.test(texto)) {
            conversation = await resetConversation(negocioId, phone);
            return responder(`Listo, no cambié nada. Tu ${context.terms.tl('appointment')} sigue como estaba ✅`, conversation);
          }
          return sinEntenderEnPaso(mensajeResumenReprogramar(conversation));
        }
    
    default: {
      conversation = await resetConversation(negocioId, phone);
      return responder(await bienvenida(), conversation);
    }
  }

  // ── Acciones ──

  async function confirmarReserva() {
    const conv = conversation;
    const services = serviciosDe(conv);
    const esPendiente = conv.selectedStaff?.id === PENDING_ID;
    let cita;
    try {
      const clientId = await upsertClientFromPhone({
        negocioId,
        phone,
        name: conv.clientName,
        date: conv.selectedDate,
        serviceName: services[0]?.serviceName,
      });
      const datos = {
        negocioId,
        date: conv.selectedDate,
        time: conv.selectedTime,
        serviceDuration: totalDuracion(conv),
        services,
        clientName: conv.clientName,
        clientPhone: phone,
        clientId,
        paymentMethod: 'Por definir',
        bookedBy: 'assistant',
        intake: intakeParaCita(conv),
        // Anticipos por QR: la cita queda "por confirmar" hasta que el dueño verifica el pago.
        anticipo: context.anticipo || null,
      };
      cita = esPendiente
        ? await createPendingAppointment({ ...datos, branch: conv.selectedStaff.branch || '', candidateIds: conv.selectedStaff.candidateIds })
        : await createAppointment({ ...datos, professionalId: conv.selectedStaff.id, branch: conv.selectedStaff.branch || '' });
      olvidarDia(negocioId, datos.date);
    } catch (err) {
      olvidarDia(negocioId, datos.date);
      logger.warn('[assistantEngine] crear cita falló:', err.message);
      return ofrecerHorarios('Ese horario ya no está disponible.');
    }

    let conQuien = '';
    if (esPendiente) {
      const r = await procesarPendiente(negocioId, cita);
      const asignado = r?.professionalId && context.profesionales.find((p) => p.id === r.professionalId);
      conQuien = asignado ? ` con ${asignado.name}` : '';
    } else {
      avisarNuevaCita(negocioId, cita);
      conQuien = ` con ${conv.selectedStaff.name}`;
    }

    // Con anticipo: tarjeta con el QR en vez de "confirmada".
    if (cita.deposit) {
      conversation = await resetConversation(negocioId, phone);
      return conEvento('reserva', mensajeAnticipo(cita, conQuien), conversation);
    }

    const { t, tl, g } = context.terms;
    const notaPendiente = esPendiente && !conQuien ? `\nEn breve el negocio te asignará ${g('professional', 'un', 'una')} ${tl('professional')}.` : '';
    conversation = await resetConversation(negocioId, phone);
    // metricEvent: lo usa el webhook para las métricas de Super Admin (no cambia la respuesta).
    return conEvento('reserva', `✅ ${t('appointment')} ${g('appointment', 'confirmado', 'confirmada')} para ${fechaLegible(cita.date)} (${cita.date}) a las ${cita.time}${conQuien}. ${voz.gracias()}${notaPendiente}${voz.despedida() ? `\n\n${voz.despedida()}` : ''}`, conversation);
  }

  // ── Anticipos por QR ──

  // ¿Esta reserva pide anticipo? (algún servicio que no esté en las excepciones)
  function pideAnticipo(conv) {
    const cfg = context.anticipo;
    if (!cfg || conv.rescheduleCitaId) return false;
    const excl = new Set(cfg.excludedServiceIds || []);
    return serviciosDe(conv).some((s) => !excl.has(String(s.serviceId)));
  }

  // Con anticipo no hay botón "Confirmar": la reserva queda guardada "por
  // confirmar" y el resumen ya llega con el QR y el monto.
  async function mostrarResumen() {
    if (pideAnticipo(conversation)) return confirmarReserva();
    return responder(mensajeResumen(conversation), conversation);
  }

  function mensajeAnticipo(cita, conQuien) {
    const cfg = context.anticipo || {};
    const d = cita.deposit;
    const { tl } = context.terms;
    const precio = Number(cita.price) > 0 ? `\nPrecio: Bs ${cita.price}` : '';
    const resumen = `Tu ${tl('appointment')}:\n${cita.serviceName}${conQuien}\n${fechaLegible(cita.date)} (${cita.date}) a las ${cita.time}${precio}\nA nombre de: ${cita.clientName}`;
    const pedir = voz.anticipo('pedir', { monto: `Bs ${d.amount}`, metodo: d.method && !/^qr$/i.test(d.method) ? ` (${d.method})` : '', minutos: cfg.minutes || 5 });
    const cuerpo = `${resumen}\n\n${pedir}${cfg.instructions ? `\n${cfg.instructions}` : ''}\n\n${voz.anticipo('comprobante')}`;
    return {
      text: `${cuerpo}\n\nQR: ${cfg.qrImage}\n(Escribe "cancelar reserva" si no la quieres)`,
      interactive: {
        type: 'button',
        header: { type: 'image', image: { link: cfg.qrImage } },
        body: { text: recortar(cuerpo, 1024) },
        action: { buttons: [{ type: 'reply', reply: { id: `anticipo_cancelar|${cita.id}`, title: 'Cancelar reserva' } }] },
      },
    };
  }

  async function recibirComprobante(cita, archivo) {
    try {
      const guardado = await guardarComprobante(archivo, { auth: mediaAuth });
      await reportPaid(negocioId, cita.id, { receipt: guardado || { url: null, type: /pdf/i.test(archivo?.mimeType || '') ? 'pdf' : 'image' }, waPhone: phone });
      return responder(voz.anticipo('recibido'), conversation);
    } catch (err) {
      if (err instanceof AnticipoError && err.code === 'EXPIRED') {
        return responder('Se acabó el tiempo para pagar el anticipo y el horario se liberó. Escribe «hablar con alguien» si ya pagaste.', conversation);
      }
      logger.warn('[assistantEngine] comprobante:', err.message);
      return responder('No pude registrar el comprobante. Intenta enviarlo de nuevo en un momento.', conversation);
    }
  }

  // Aviso del link sin comprobante: si la reserva espera el anticipo, se guarda
  // desde qué WhatsApp escribió (para avisarle al confirmar) y se le pide la
  // foto. Si ya no lo espera, se le dice cómo quedó. null = no es de una reserva.
  async function responderAvisoDeAnticipo() {
    const { tl, g } = context.terms;
    const esperando = await findAwaitingByPhone(negocioId, phone).catch(() => null);
    if (esperando) {
      try {
        await reportPaid(negocioId, esperando.id, { waPhone: phone });
      } catch (err) {
        logger.warn('[assistantEngine] aviso del link:', err.message);
      }
      return responder(voz.anticipo('avisado'), conversation);
    }
    const ultima = await findLatestDepositByPhone(negocioId, phone).catch(() => null);
    if (!ultima) return null;
    const estado = ultima.deposit?.status;
    if (estado === 'paid') {
      return responder(`Tu anticipo ya está confirmado: tu ${tl('appointment')} está ${g('appointment', 'confirmado', 'confirmada')} ✅`, conversation);
    }
    if (estado === 'expired' || estado === 'rejected') {
      return responder('Esa reserva ya no está activa. Si ya pagaste, escribe «hablar con alguien» y el equipo te ayuda.', conversation);
    }
    return null;
  }

  async function accionAnticipo(tipo, citaId) {
    const { tl, g } = context.terms;
    try {
      if (tipo === 'cancelar') {
        await cancelByClient(negocioId, citaId, phone);
        return responder(`Listo, cancelé tu reserva. Escribe «agendar» si quieres elegir otro horario.`, conversation);
      }
      const snap = await db.collection('negocios').doc(negocioId).collection('citas').doc(citaId).get();
      if (!snap.exists || !mismoTelefono(snap.data().clientPhone, phone)) return responder('No encontré esa reserva. Escribe «menu» para ver tus opciones.', conversation);
      await reportPaid(negocioId, citaId, { waPhone: phone });
      return responder(voz.anticipo('avisado'), conversation);
    } catch (err) {
      if (err instanceof AnticipoError) {
        if (err.code === 'EXPIRED') return responder('Se acabó el tiempo para pagar el anticipo y el horario se liberó. Escribe «agendar» para reservar de nuevo. Si ya pagaste, escribe «hablar con alguien».', conversation);
        const c = (await db.collection('negocios').doc(negocioId).collection('citas').doc(citaId).get()).data();
        if (c?.deposit?.status === 'paid') return responder(`Tu anticipo ya está confirmado: tu ${tl('appointment')} está ${g('appointment', 'confirmado', 'confirmada')} ✅`, conversation);
        return responder(`Esa reserva ya no está activa. Escribe «agendar» para reservar.`, conversation);
      }
      logger.warn('[assistantEngine] anticipo:', err.message);
      return responder('No pude registrar eso ahora. Intenta de nuevo en un momento.', conversation);
    }
  }

  function aServicioCita(s) {
    return { serviceId: s.id, serviceName: s.name, price: s.price, duration: duracionServicio(s) };
  }

  // Servicios que todavía se pueden sumar: no elegidos y con al menos un
  // profesional que haga TODOS (los elegidos + este).
  function serviciosExtraCompatibles() {
    if (conversation.rescheduleCitaId) return []; // al reprogramar no se cambian los servicios
    const elegidosIds = serviciosDe(conversation).map((s) => s.serviceId);
    return serviciosOfrecidos(context).filter(
      (s) => !elegidosIds.includes(s.id) && profesionalesPara(context, [...elegidosIds, s.id]).length > 0
    );
  }

  async function irAProfesionales() {
    // Peluquería canina: primero los datos de la mascota, después el profesional.
    if (necesitaIntake()) return iniciarIntake('staff');
    const todos = profesionalesPara(context, serviciosDe(conversation).map((s) => s.serviceId));
    // "Otro profesional hoy": sin el que ya no tenía lugar (si queda alguien).
    const sinExcluido = todos.filter((p) => p.id !== conversation.excludeStaffId);
    const pros = sinExcluido.length ? sinExcluido : todos;

    // El cliente nombró a un profesional al empezar: si hace estos servicios, va directo con él.
    const preferido = pros.find((p) => p.id === conversation.preferredStaffId);
    if (preferido) {
      conversation = await updateConversation(negocioId, phone, {
        selectedStaff: { id: preferido.id, name: preferido.name, branch: preferido.branch || '' },
      });
      return ofrecerHorarios(`Te atenderá ${preferido.name}.`);
    }

    // Un solo profesional posible y nada más que agregar: se elige solo.
    if (pros.length === 1 && serviciosExtraCompatibles().length === 0) {
      const p = pros[0];
      conversation = await updateConversation(negocioId, phone, {
        selectedStaff: { id: p.id, name: p.name, branch: p.branch || '' },
      });
      return ofrecerHorarios(`Te atenderá ${p.name}.`);
    }

    conversation = await updateConversation(negocioId, phone, {
      currentFlow: 'choosing_staff',
      staffOptionsIds: pros.map((p) => p.id),
    });
    return responder(mensajeProfesionales(pros), conversation);
  }

  // Horarios del primer día con lugar (hoy, o el siguiente si hoy ya no hay),
  // con la opción "Otro día" al final.
  async function ofrecerHorarios(aviso = '') {
    // Caminos que saltan el paso de profesional (repetir cita, profesional
    // nombrado): los datos de la mascota se piden antes de los horarios.
    if (necesitaIntake()) return iniciarIntake('times', aviso);
    const pros = prosElegidos(context, conversation);
    const duracion = totalDuracion(conversation);
    const hoy = isoLocal(ahoraNegocio());

    // "Otro día" (profesional sin lugar hoy): lista de días, sin hoy.
    if (conversation.pickDate) {
      const dias = diasParaConversacion(context, conversation).filter((d) => d.id !== hoy);
      if (dias.length) {
        conversation = await updateConversation(negocioId, phone, { currentFlow: 'choosing_date', dateOptionsCache: dias, pickDate: false });
        const msg = mensajeFechas(dias);
        return responder(aviso ? prefijo(aviso, msg) : msg, conversation);
      }
    }

    for (const dia of diasParaConversacion(context, conversation)) {
      const slots = await slotsParaFecha(context, pros, dia.id, duracion);
      if (slots.length === 0) continue;
      // Los horarios ya no son de hoy: decirlo, salvo que el cliente ya lo sepa.
      const avisoHoy = dia.id !== hoy && !conversation.todayNoticeShown
        ? (conversation.selectedStaff?.id && conversation.selectedStaff.id !== PENDING_ID
          ? `Hoy ya no hay horarios libres con ${conversation.selectedStaff.name}.`
          : 'Hoy ya no tenemos horarios libres.')
        : '';
      conversation = await updateConversation(negocioId, phone, {
        currentFlow: 'choosing_time',
        selectedDate: dia.id,
        availableSlotsCache: slots,
        pickDate: false,
      });
      const msg = mensajeHoras(slots, dia.id);
      const avisos = [aviso, avisoHoy].filter(Boolean).join(' ');
      return responder(avisos ? prefijo(avisos, msg) : msg, conversation);
    }
    // Sin lugar en los próximos días: volver a elegir profesional.
    const opciones = profesionalesPara(context, serviciosDe(conversation).map((s) => s.serviceId));
    const quien = conversation.selectedStaff?.name || `${context.terms.g('professional', 'Ese', 'Esa')} ${context.terms.tl('professional')}`;
    conversation = await updateConversation(negocioId, phone, {
      currentFlow: 'choosing_staff',
      staffOptionsIds: opciones.map((p) => p.id),
    });
    return responder(
      prefijo(`${aviso ? `${aviso} ` : ''}${quien} no tiene horarios libres en los próximos días.`, mensajeProfesionales(opciones)),
      conversation
    );
  }

  // Última cita del cliente (cualquier canal) que todavía se puede repetir:
  // servicios ofrecidos y profesional activo que los hace.
  async function buscarCitaParaRepetir() {
    try {
      const snap = await db.collection('negocios').doc(negocioId).collection('citas')
        .where('clientPhone', 'in', variantesTelefono(String(phone).replace(/\D/g, '')))
        .get();
      const ultima = snap.docs
        .map((d) => d.data())
        // Los registros de servicio (Nexus Control) no se ofrecen para repetir.
        .filter((c) => c.status !== 'cancelled' && c.origin !== 'registro' && c.professionalId && c.professionalId !== PENDING_ID)
        .sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`))[0];
      if (!ultima) return null;

      const ids = (Array.isArray(ultima.services) && ultima.services.length
        ? ultima.services.map((x) => x?.serviceId)
        : [ultima.serviceId]).filter(Boolean);
      const ofrecidos = serviciosOfrecidos(context);
      const servicios = ids.map((id) => ofrecidos.find((x) => x.id === id));
      const pro = context.profesionales.find((p) => p.id === ultima.professionalId);
      if (!servicios.length || servicios.some((x) => !x) || !pro || !professionalCanDo(pro, ids)) return null;

      return {
        services: servicios.map(aServicioCita),
        staff: { id: pro.id, name: pro.name, branch: pro.branch || '' },
      };
    } catch (err) {
      logger.warn('[assistantEngine] buscarCitaParaRepetir falló:', err.message);
      return null;
    }
  }

  async function repetirUltimaCita() {
    const r = conversation.repeatOption;
    conversation = await updateConversation(negocioId, phone, {
      selectedServices: r.services,
      selectedStaff: r.staff,
    });
    return ofrecerHorarios();
  }

  // ── Formulario del negocio (bookingFormModel) ──
  // Mismos campos, etiquetas y obligatorios que el link público. Las
  // respuestas quedan en conversation.intakeValues (null = omitido) y se
  // guardan en la cita como `intake`, validadas igual que en publicBooking.

  function camposIntake() {
    return activeFields(context.bookingForm);
  }

  function necesitaIntake() {
    return camposIntake().length > 0 && !conversation.intakeDone && !conversation.rescheduleCitaId;
  }

  function campoActual() {
    return camposIntake().find((f) => f.key === conversation.intakeField) || null;
  }

  function preguntaIntake(campo, valores = {}) {
    const pregunta = askFor(campo, valores);
    const omitir = campo.required ? [] : [{ id: 'omitir', title: 'Omitir' }];
    if (campo.type === 'select') {
      const opciones = (campo.options || []).map((o) => ({ id: o, title: o }));
      if (opciones.length + omitir.length <= 3) {
        return menuBotones({ texto: `${pregunta}\n\n${campo.options.join(' / ')}`, cuerpo: pregunta, botones: [...opciones, ...omitir] });
      }
      return menuLista({ texto: `${pregunta}\n\n${campo.options.join(' / ')}`, cuerpo: pregunta, boton: 'Elegir', items: opciones, fijas: omitir });
    }
    if (omitir.length) {
      const extra = campo.type === 'date' ? ' Si no lo recuerdas, toca Omitir.' : '';
      return menuBotones({ texto: `${pregunta}${extra}\n\n(Escribe "omitir" para saltar)`, cuerpo: `${pregunta}${extra}`, botones: omitir });
    }
    return pregunta;
  }

  function ayudaCampo(campo) {
    switch (campo.type) {
      case 'select': return `Elige una opción: ${(campo.options || []).join(', ')}.`;
      case 'age': return 'Escribe la edad con número, por ejemplo "3 años" u "8 meses".';
      case 'date': return 'Escribe la fecha como día/mes/año, por ejemplo 15/10/2026.';
      default: return 'Escríbelo con un poco más de detalle, por favor.';
    }
  }

  async function iniciarIntake(siguiente, aviso = '') {
    const anterior = await buscarUltimaMascota();
    if (anterior) {
      conversation = await updateConversation(negocioId, phone, {
        currentFlow: 'confirming_pet', intakeNext: siguiente, intakeOffer: anterior, intakeValues: null,
      });
      const msg = mensajeOfertaMascota(anterior);
      return responder(aviso ? prefijo(aviso, msg) : msg, conversation);
    }
    conversation = await updateConversation(negocioId, phone, { intakeNext: siguiente, intakeValues: null });
    return siguientePreguntaIntake(aviso);
  }

  // Pregunta el próximo campo sin respuesta; si no queda ninguno, sigue con
  // el flujo de reserva donde se había quedado.
  async function siguientePreguntaIntake(aviso = '') {
    const valores = conversation.intakeValues || {};
    const campo = camposIntake().find((f) => !(f.key in valores));
    if (campo) {
      conversation = await updateConversation(negocioId, phone, { currentFlow: 'collecting_intake', intakeField: campo.key });
      const msg = preguntaIntake(campo, valores);
      return responder(aviso ? prefijo(aviso, msg) : msg, conversation);
    }
    const siguiente = conversation.intakeNext;
    conversation = await updateConversation(negocioId, phone, { intakeDone: true, intakeField: null });
    return siguiente === 'times' ? ofrecerHorarios(aviso) : irAProfesionales();
  }

  function mensajeOfertaMascota(valores) {
    const nombre = valores.petName || 'tu mascota';
    const detalle = [valores.breed, valores.size].filter(Boolean).join(', ');
    const cuerpo = `¿La reserva es para ${nombre}${detalle ? ` (${detalle})` : ''}?`;
    return menuBotones({
      texto: `${cuerpo}\n\n1. Sí, ${nombre}\n2. Otra mascota`,
      cuerpo,
      botones: [{ id: 'misma', title: `Sí, ${nombre}` }, { id: 'otra', title: 'Otra mascota' }],
    });
  }

  // Mascota de la última cita del cliente con formulario del mismo tipo. Solo
  // los campos que el negocio pide hoy; si falta algún obligatorio, se pregunta.
  async function buscarUltimaMascota() {
    const form = context.bookingForm;
    if (!form) return null;
    try {
      const snap = await db.collection('negocios').doc(negocioId).collection('citas')
        .where('clientPhone', 'in', variantesTelefono(String(phone).replace(/\D/g, '')))
        .get();
      const ultima = snap.docs
        .map((d) => d.data())
        .filter((c) => c.status !== 'cancelled' && c.intake?.type === form.type && c.intake?.values?.petName)
        .sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`))[0];
      if (!ultima) return null;
      const out = {};
      for (const f of camposIntake()) {
        const v = cleanFieldValue(f, ultima.intake.values[f.key], { hoyIso: isoLocal(ahoraNegocio()) });
        if (v !== null) out[f.key] = v;
      }
      return out.petName ? out : null;
    } catch (err) {
      logger.warn('[assistantEngine] buscarUltimaMascota falló:', err.message);
      return null;
    }
  }

  // `intake` para createAppointment. Si la config cambió a mitad de la
  // conversación, se guarda solo lo válido (nunca bloquea la reserva).
  function intakeParaCita(conv) {
    const form = context.bookingForm;
    if (!form || !conv.intakeValues) return null;
    const r = validateIntake(form, conv.intakeValues, { hoyIso: isoLocal(ahoraNegocio()) });
    return Object.keys(r.values).length ? { type: form.type, values: r.values, labels: r.labels } : null;
  }

  function lineaMascota(conv) {
    const v = conv.intakeValues || {};
    if (!context.bookingForm || !v.petName) return '';
    const detalle = ['breed', 'size', 'age'].map((k) => formatIntakeValue(k, v[k])).filter(Boolean).join(', ');
    return `\n${context.bookingForm.adminTitle}: ${v.petName}${detalle ? ` (${detalle})` : ''}${v.photo ? ' 📷' : ''}`;
  }

  // Saludo: con nombre y "Repetir cita" si el cliente ya reservó antes.
  async function bienvenida() {
    const [nombre, repetir, proximas] = await Promise.all([
      nombreDelCliente(),
      buscarCitaParaRepetir(),
      findUpcomingCitas(negocioId, phone, ahoraNegocio()),
    ]);
    const citaOptions = proximas.map(resumenCita);
    conversation = await updateConversation(negocioId, phone, {
      repeatOption: repetir || null,
      citaOptions,
      manageCitaId: citaOptions.length === 1 ? citaOptions[0].id : null,
      greetedAt: new Date().toISOString(), // el saludo completo no se repite al rato
      welcomeMisses: 0,
    });
    // Hoy cerrado / feriado: saludo + aviso (según la personalidad) + agendar otro día.
    const cierre = cierreDeHoy(context, branch);
    if (cierre) return mensajeCerrado(nombre, cierre, citaOptions);
    if (citaOptions.length) return mensajeConCitas(nombre, citaOptions);
    return mensajeBienvenida(context, nombre, repetir);
  }

  // ── Texto libre en el inicio (sin repetir el saludo) ──

  // Servicios de la lista: si el cliente nombró a un profesional, solo los suyos.
  function serviciosDelPaso() {
    const todos = serviciosOfrecidos(context);
    const pro = context.profesionales.find((p) => p.id === conversation.preferredStaffId);
    if (!pro) return todos;
    const suyos = todos.filter((s) => professionalCanDo(pro, [s.id]));
    return suyos.length ? suyos : todos;
  }

  // ── Categorías de servicios (solo salón) ──

  // Grupos de una lista de servicios, o null si no corresponde agrupar.
  function gruposDe(servicios) {
    if (!categoriesEnabledFor(context.terms?.type)) return null;
    return groupServicesByCategory(servicios, context.businessSettings?.serviceCategories);
  }
  // Categoría abierta en el paso actual (null = se muestran las categorías).
  function grupoAbierto(grupos) {
    if (!grupos) return null;
    return grupos.find((g) => g.id === conversation.serviceCategory) || null;
  }
  function mensajeCategorias(grupos, cuerpoPrevio = '') {
    const { tl } = context.terms;
    const pregunta = `${cuerpoPrevio}¿Qué ${tl('service')} buscas? Elige una categoría.`;
    return menuLista({
      texto: `${pregunta}\n\n${listaNumerada(grupos, (g) => g.name)}`,
      cuerpo: pregunta,
      boton: cabe(`Ver ${tl('services')}`, 20, 'Ver opciones'),
      items: grupos.map((g) => ({
        id: `cat:${g.id}`,
        title: g.name,
        description: `${g.services.length} ${g.services.length === 1 ? tl('service') : tl('services')}`,
      })),
      page: paginaActual(),
    });
  }
  // Toque en una categoría, «Ver otras categorías», o el número / nombre de
  // una categoría escrito. Devuelve null si el texto no es eso.
  async function navegarCategorias(texto, base) {
    const grupos = gruposDe(base);
    if (!grupos) return null;
    const limpio = String(texto || '').trim();
    const porId = limpio.match(/^cat:(.+)$/);
    let destino;
    if (porId) {
      destino = porId[1] === 'volver' ? null : porId[1];
    } else if (/^(ver\s+)?(otras\s+)?categor[ií]as?$/i.test(limpio) || /^volver$/i.test(limpio)) {
      destino = null;
    } else {
      const porNombre = grupos.find((g) => normalizarTexto(g.name) === normalizarTexto(limpio));
      const porNumero = !grupoAbierto(grupos) && /^\d+$/.test(limpio) ? grupos[Number(limpio) - 1] : null;
      const elegido = porNombre || porNumero;
      if (!elegido) return null;
      destino = elegido.id;
    }
    // Una categoría que ya no existe (se borró o quedó vacía): vuelve a la lista.
    if (destino && !grupos.some((g) => g.id === destino)) destino = null;
    conversation = await updateConversation(negocioId, phone, { serviceCategory: destino, listPage: 0, listPageFlow: null });
    return responder(menuDelPaso(), conversation);
  }

  // "¿Se encuentra Martín?": el bot no sabe si está en el local, pero ofrece
  // agendar con él. Con un solo servicio posible, va directo a los horarios.
  async function agendarCon(pro) {
    const suyos = serviciosOfrecidos(context).filter((s) => professionalCanDo(pro, [s.id]));
    if (suyos.length === 0) return respuestaSinEntender('');
    const aviso = `Agendemos con ${pro.name}.`;
    if (suyos.length === 1) {
      conversation = await updateConversation(negocioId, phone, {
        selectedServices: [aServicioCita(suyos[0])],
        selectedStaff: { id: pro.id, name: pro.name, branch: pro.branch || '' },
        preferredStaffId: pro.id,
        welcomeMisses: 0,
      });
      return ofrecerHorarios(aviso);
    }
    // Sin horarios hoy: avisarlo antes de pedir el servicio.
    const sinLugar = await avisoSinLugarHoy(pro, suyos);
    if (sinLugar) {
      conversation = await updateConversation(negocioId, phone, {
        ...SIN_PREFERENCIA,
        currentFlow: 'pro_unavailable_today',
        selectedServices: null,
        preferredStaffId: pro.id,
        proUnavailable: sinLugar,
        todayNoticeShown: true,
        welcomeMisses: 0,
      });
      return responder(mensajeProNoDisponible(sinLugar), conversation);
    }
    conversation = await updateConversation(negocioId, phone, {
      ...SIN_PREFERENCIA,
      currentFlow: 'choosing_service',
      selectedServices: null,
      preferredStaffId: pro.id,
      welcomeMisses: 0,
    });
    return responder(prefijo(aviso, mensajeServicios(context)), conversation);
  }

  // ¿`pro` ya no tiene lugar hoy? Sin saber el servicio, se calcula con el
  // más corto que hace. Devuelve los datos del aviso o null si hoy sí tiene.
  // Si tampoco tiene lugar en los próximos días, null (sigue el flujo normal).
  async function avisoSinLugarHoy(pro, suyos) {
    const hoy = isoLocal(ahoraNegocio());
    const minDur = (lista) => Math.min(...lista.map(duracionServicio));
    if ((await slotsParaFecha(context, [pro], hoy, minDur(suyos))).length) return null;

    let proximo = null;
    for (const dia of proximosDias(context, [pro], [])) {
      if (dia.id === hoy) continue;
      const slots = await slotsParaFecha(context, [pro], dia.id, minDur(suyos));
      if (slots.length) { proximo = { fecha: dia.id, hora: slots[0] }; break; }
    }
    if (!proximo) return null;

    const otros = context.profesionales.filter((p) => p.id !== pro.id);
    const servOtros = serviciosOfrecidos(context).filter((s) => otros.some((p) => professionalCanDo(p, [s.id])));
    const otrosHoy = otros.length > 0 && servOtros.length > 0
      && (await slotsParaFecha(context, otros, hoy, minDur(servOtros))).length > 0;
    return { staffId: pro.id, staffName: pro.name, fecha: proximo.fecha, hora: proximo.hora, otrosHoy };
  }

  // Mensaje que el bot no entiende en el inicio. El saludo completo sale una
  // sola vez (30 min); después: "hola" => saludo corto, "gracias" => de nada,
  // otra cosa => "no logré entender" y, al 2.º seguido, ofrecer una persona.
  // En día cerrado nunca se ofrece «Hablar con alguien».
  async function respuestaSinEntender(textoCliente) {
    const reciente = Date.now() - (Date.parse(conversation.greetedAt || '') || 0) < CONVERSATION_TIMEOUT_MS;
    if (!reciente || /^(menu|menú|inicio|0)$/i.test(String(textoCliente).trim())) return responder(await bienvenida(), conversation);

    const cierre = cierreDeHoy(context, branch);
    const { tl } = context.terms;
    const botonesBase = cierre
      ? [{ id: '1', title: 'Agendar otro día' }, { id: 'info_servicios', title: cabe(`${mayuscula(tl('services'))} y precios`, 20, 'Precios') }]
      : [{ id: '1', title: cabe(`Agendar ${tl('appointment')}`, 20, 'Agendar') }, { id: '2', title: 'Hablar con alguien' }];
    const textoBase = cierre ? '1. Agendar para otro día\n(Escribe "precios" para ver los precios)' : '1. Agendar\n2. Hablar con alguien';

    if (ES_AGRADECIMIENTO.test(textoCliente)) {
      conversation = await updateConversation(negocioId, phone, { welcomeMisses: 0 });
      return responder(voz.deNada(), conversation);
    }

    if (esSaludo(textoCliente)) {
      conversation = await updateConversation(negocioId, phone, { welcomeMisses: 0 });
      const cuerpo = cierre
        ? `${voz.holaDeNuevo()} ${voz.cerrado(cierre)}\n${voz.cerradoPregunta()}`
        : `${voz.holaDeNuevo()} ${voz.ayuda()}`;
      const repetir = !cierre && conversation.repeatOption
        ? [{ id: 'repetir', title: cabe(`Repetir ${tl('appointment')}`, 20, 'Repetir') }]
        : [];
      return responder(menuBotones({ texto: `${cuerpo}\n\n${textoBase}`, cuerpo, botones: [...repetir, ...botonesBase] }), conversation);
    }

    const fallos = (Number(conversation.welcomeMisses) || 0) + 1;
    if (fallos >= 2) {
      conversation = await updateConversation(negocioId, phone, { welcomeMisses: 0 });
      if (cierre) {
        const cuerpo = voz.sinEquipo();
        return responder(menuBotones({ texto: `${cuerpo}\n\n${textoBase}`, cuerpo, botones: botonesBase }), conversation);
      }
      const cuerpo = voz.ofrecerPersona();
      return responder(menuBotones({
        texto: `${cuerpo}\n\n2. Sí, avisar al equipo\n1. Agendar`,
        cuerpo,
        botones: [{ id: '2', title: 'Sí, avisar al equipo' }, botonesBase[0]],
      }), conversation);
    }
    conversation = await updateConversation(negocioId, phone, { welcomeMisses: fallos });
    const cuerpo = voz.noEntiendo();
    return responder(menuBotones({ texto: `${cuerpo}\n\n${textoBase}`, cuerpo, botones: botonesBase }), conversation);
  }

  // ── Clientes que llegan desde un anuncio ──

  // Saludo + "¿Qué información te gustaría?". Si ya tiene una cita próxima se
  // usa su saludo de siempre (muestra la cita).
  async function bienvenidaAnuncio() {
    const [nombre, proximas] = await Promise.all([
      nombreDelCliente(),
      findUpcomingCitas(negocioId, phone, ahoraNegocio()),
    ]);
    if (proximas.length || cierreDeHoy(context, branch)) return bienvenida();
    conversation = await updateConversation(negocioId, phone, { currentFlow: 'welcome', fromAd: true, citaOptions: [], manageCitaId: null, greetedAt: new Date().toISOString(), welcomeMisses: 0 });
    const { tl, g } = context.terms;
    const cita = tl('appointment');
    const saludo = voz.anuncio(nombre ? nombre.split(' ')[0] : '');
    const cuerpo = `${saludo}\n${voz.preguntaInfo()}`;
    return menuBotones({
      texto: `${cuerpo}

Escribe "precios", "ubicación" o "1" para agendar ${g('appointment', 'un', 'una')} ${cita}.`,
      cuerpo,
      botones: [
        { id: 'info_servicios', title: cabe(`${mayuscula(tl('services'))} y precios`, 20, 'Precios') },
        { id: 'info_ubicacion', title: 'Ubicación y horarios' },
        { id: '1', title: cabe(`Agendar ${cita}`, 20, 'Agendar') },
      ],
    });
  }

  // «Servicios y precios»: lista interactiva de 5 en 5 con precio y duración
  // a la vista. Cada fila lleva el id del servicio y tocarla entra a agendar.
  // «Ver más» lleva la página en su id (no se guarda nada en la conversación).
  function mensajeServiciosYPrecios(page = 0, categoriaId = null) {
    const { tl, g } = context.terms;
    const ofrecidos = serviciosOfrecidos(context);
    // Salón con categorías: primero las categorías; tocar una muestra sus servicios.
    const grupos = ofrecidos.length ? gruposDe(ofrecidos) : null;
    const grupo = grupos && categoriaId ? grupos.find((x) => x.id === categoriaId) || null : null;
    if (grupos && !grupo) return mensajeCategoriasInfo(grupos, ofrecidos);
    const servicios = grupo ? grupo.services : ofrecidos;
    if (servicios.length === 0) {
      const aviso = `Por ahora no hay ${tl('services')} disponibles para reservar. Toca «Hablar con alguien» y el equipo te ayuda.`;
      return menuBotones({
        texto: aviso,
        cuerpo: aviso,
        botones: [{ id: 'info_ubicacion', title: 'Ubicación y horarios' }, { id: '2', title: 'Hablar con alguien' }],
      });
    }
    const { visibles, page: p, paginas, hayMas } = paginaServicios(servicios, page);
    const rows = visibles.map((s) => filaServicio(s, datosDeServicio(s)));
    if (hayMas) {
      const masId = grupo ? `info_cat|${grupo.id}|${p + 1}` : `info_mas|${p + 1}`;
      rows.push({ id: masId, title: cabe(`Ver más ${tl('services')} →`, 24, 'Ver más →'), description: `Página ${p + 2} de ${paginas}` });
    }
    if (grupo) rows.push({ id: 'info_servicios', title: 'Ver otras categorías', description: 'Volver a la lista' });
    rows.push({ id: 'info_ubicacion', title: '📍 Ubicación y horarios' });
    rows.push({ id: '2', title: '💬 Hablar con alguien' });

    const tocar = `Toca ${g('service', 'el', 'la')} que te interese para agendar${g('service', 'lo', 'la')}.`;
    const cuerpo = grupo
      ? (p === 0 ? `${grupo.name}: precio y duración. ${tocar}` : `${grupo.name} (página ${p + 1} de ${paginas}). ${tocar}`)
      : p === 0
        ? `¡Claro! 😊 Aquí tienes nuestros ${tl('services')} con su precio y duración. ${tocar}${resumenCombos(servicios)}`
        : `Más ${tl('services')} (página ${p + 1} de ${paginas}). ${tocar}`;
    // Respaldo corto: si el interactivo falla, nunca se manda la lista completa en texto.
    const respaldo = `No pude mostrar el menú de ${tl('services')} 😕 Escríbeme el nombre ${g('service', 'del', 'de la')} ${tl('service')} que buscas y te paso su precio, o escribe "agendar".`;
    return {
      text: respaldo,
      interactive: {
        type: 'list',
        body: { text: recortar(cuerpo, 1024) },
        action: {
          button: cabe(`Ver ${tl('services')}`, 20, 'Ver opciones'),
          sections: [{ title: recortar(mayuscula(tl('services')), 24), rows }],
        },
      },
    };
  }

  // «Servicios y precios» de un salón: lista de categorías (máx. 8 + ubicación y hablar).
  function mensajeCategoriasInfo(grupos, servicios) {
    const { tl, g } = context.terms;
    const capacidad = MAX_FILAS - 2;
    const visibles = grupos.slice(0, capacidad);
    const rows = visibles.map((x) => ({
      id: `info_cat|${x.id}|0`,
      title: recortar(x.name, 24),
      description: `${x.services.length} ${x.services.length === 1 ? tl('service') : tl('services')}`,
    }));
    rows.push({ id: 'info_ubicacion', title: '📍 Ubicación y horarios' });
    rows.push({ id: '2', title: '💬 Hablar con alguien' });
    const faltan = grupos.length > capacidad ? ` Si no ves lo que buscas, escribe el nombre ${g('service', 'del', 'de la')} ${tl('service')}.` : '';
    const cuerpo = `¡Claro! 😊 Elige una categoría para ver sus ${tl('services')} con precio y duración.${faltan}${resumenCombos(servicios)}`;
    const respaldo = `No pude mostrar el menú de ${tl('services')} 😕 Escríbeme el nombre ${g('service', 'del', 'de la')} ${tl('service')} que buscas y te paso su precio, o escribe "agendar".`;
    return {
      text: respaldo,
      interactive: {
        type: 'list',
        body: { text: recortar(cuerpo, 1024) },
        action: {
          button: cabe(`Ver ${tl('services')}`, 20, 'Ver opciones'),
          sections: [{ title: 'Categorías', rows }],
        },
      },
    };
  }

  // Una línea corta con los combos (máx. 2 nombrados) para no alargar el mensaje.
  function resumenCombos(servicios) {
    const ids = new Set(servicios.map((s) => String(s.id)));
    const combos = promosVigentes(context, branch)
      .filter((c) => c.type === 'combo' && (c.serviceIds || []).length > 1 && c.serviceIds.every((id) => ids.has(String(id))));
    if (combos.length === 0) return '';
    const nombrados = combos.slice(0, 2).map((c) => (Number(c.comboPrice) > 0 ? `${c.name} (Bs ${c.comboPrice})` : c.name));
    const resto = combos.length > 2 ? ` y ${combos.length - 2} más` : '';
    return `\n\n🎁 Combos: ${nombrados.join(', ')}${resto}.`;
  }

  // Precio y duración que se muestran al cliente: solo lo que está cargado
  // (sin precio no se muestra "Bs 0"; sin duración no se inventan 30 min).
  function datosDeServicio(s) {
    const r = getServicePriceRange(s, context.profesionales);
    const precio = Number(r.max) > 0
      ? `${formatPriceRange(r.min, r.max, { variable: r.priceVariable })}${sufijoPromo(context, s, branch)}`
      : '';
    const minutos = Number(s?.duration) || Number(s?.durationMin) || 0;
    return datosServicio({ precio, duracion: minutos > 0 ? `${minutos} min` : '' });
  }

  // El cliente tocó un servicio de «Servicios y precios» (o de una búsqueda):
  // entra a la reserva igual que si lo hubiera elegido en `choosing_service`.
  async function agendarServicioInfo(serviceId) {
    const s = serviciosOfrecidos(context).find((x) => String(x.id) === String(serviceId));
    if (!s) {
      const { tl, g } = context.terms;
      return responder(prefijo(`${g('service', 'Ese', 'Esa')} ${tl('service')} ya no está disponible.`, mensajeServiciosYPrecios(0)), conversation);
    }
    conversation = await updateConversation(negocioId, phone, {
      currentFlow: 'choosing_service', selectedServices: [aServicioCita(s)], ...SIN_PREFERENCIA,
    });
    return irAProfesionales();
  }

  // Preguntas escritas: "¿tienen alisado?", "¿cuánto cuesta un corte?".
  // Devuelve null si el texto no es una pregunta sobre servicios.
  function respuestaConsultaServicios(texto) {
    const servicios = serviciosOfrecidos(context);
    const r = buscarServicios(texto, servicios, { pideLista: pideServicios(texto) });
    if (!r) return null;
    const { tl, g } = context.terms;
    const verTodos = { id: 'info_servicios', title: cabe(`Ver ${tl('services')}`, 20, 'Ver todos') };
    const hablar = { id: '2', title: 'Hablar con alguien' };

    if (r.tipo === 'general') return mensajeServiciosYPrecios(0);

    if (r.tipo === 'sin_resultado') {
      const cuerpo = `No encontré «${r.consulta}» entre nuestros ${tl('services')}.`;
      return menuBotones({ texto: `${cuerpo}\n\nEscribe "precios" para ver ${g('service', 'todos los', 'todas las')} ${tl('services')}.`, cuerpo, botones: [verTodos, hablar] });
    }

    const encontrados = r.servicios;
    if (encontrados.length === 1) {
      const s = encontrados[0];
      const datos = datosDeServicio(s);
      // Descripción del servicio ("¿Qué incluye?" en el admin), si la tiene.
      const incluye = String(s.description || '').trim().slice(0, 300);
      const cuerpo = `Sí, tenemos *${String(s.name || '').trim()}*${datos ? `: ${datos}` : ''}.${incluye ? `\n\n${incluye}` : ''}`;
      return menuBotones({
        texto: `${cuerpo}\n\nEscribe "agendar" para reservar.`,
        cuerpo,
        botones: [{ id: `info_svc|${s.id}`, title: 'Agendar' }, verTodos, hablar],
      });
    }
    const rows = encontrados.slice(0, SERVICIOS_POR_PAGINA).map((s) => filaServicio(s, datosDeServicio(s)));
    if (encontrados.length > SERVICIOS_POR_PAGINA || encontrados.length < servicios.length) {
      rows.push({ id: 'info_servicios', title: cabe(`Ver todos ${g('service', 'los', 'las')} ${tl('services')}`, 24, 'Ver todos') });
    }
    const cuerpo = `Encontré ${encontrados.length} ${tl('services')}. Toca ${g('service', 'el', 'la')} que te interese para agendar${g('service', 'lo', 'la')}.`;
    return {
      text: `${cuerpo}\n\n${encontrados.map((s) => `• ${s.name}${datosDeServicio(s) ? ` — ${datosDeServicio(s)}` : ''}`).join('\n')}`.slice(0, 1500),
      interactive: {
        type: 'list',
        body: { text: recortar(cuerpo, 1024) },
        action: { button: cabe(`Ver ${tl('services')}`, 20, 'Ver opciones'), sections: [{ title: recortar(mayuscula(tl('services')), 24), rows }] },
      },
    };
  }

  function mensajeUbicacion() {
    const { tl, g } = context.terms;
    const cita = tl('appointment');
    const info = textoUbicacion({ sucursales: context.sucursales, businessSettings: context.businessSettings, branch });
    const botones = [
      { id: '1', title: cabe(`Agendar ${cita}`, 20, 'Agendar') },
      { id: 'info_servicios', title: cabe(`${mayuscula(tl('services'))} y precios`, 20, 'Precios') },
      { id: '2', title: 'Hablar con alguien' },
    ];
    const cuerpo = info
      ? `${info}

¿Te gustaría agendar ${g('appointment', 'un', 'una')} ${cita}?`
      : 'Todavía no tenemos la ubicación cargada aquí. Toca «Hablar con alguien» y el equipo te la pasa.';
    return menuBotones({
      texto: `${cuerpo}

1. Agendar
2. Hablar con alguien
(Escribe "precios" para ver ${g('service', 'los', 'las')} ${tl('services')})`,
      cuerpo,
      botones,
    });
  }

  // ── Cancelar / reprogramar ──

  // Lo mínimo de la cita que se guarda en la conversación.
  function resumenCita(c) {
    const pro = c.professionalId && c.professionalId !== PENDING_ID
      ? context.profesionales.find((p) => p.id === c.professionalId)
      : null;
    return {
      id: c.id,
      date: c.date,
      time: c.time,
      serviceName: c.serviceName || (c.services || []).map((x) => x.serviceName).join(' + '),
      services: Array.isArray(c.services) && c.services.length
        ? c.services.map((x) => ({ serviceId: x.serviceId, serviceName: x.serviceName, price: x.price, duration: Number(x.duration) || SERVICE_DURATION_DEFAULT }))
        : (c.serviceId ? [{ serviceId: c.serviceId, serviceName: c.serviceName, price: c.price, duration: Number(c.duration) || SERVICE_DURATION_DEFAULT }] : []),
      professionalId: c.professionalId || null,
      professionalName: pro?.name || '',
    };
  }

  function citaSeleccionada() {
    return (conversation.citaOptions || []).find((c) => c.id === conversation.manageCitaId) || null;
  }

  function puedeCambiar(cita) {
    return faltaSuficiente(cita, ahoraNegocio(), horasMinimasCambio(context));
  }

  function describirCita(c) {
    const conQuien = c.professionalName ? ` con ${c.professionalName}` : '';
    return `${fechaLegible(c.date)} a las ${c.time} · ${c.serviceName}${conQuien}`;
  }

  function avisoDemasiadoTarde() {
    const h = horasMinimasCambio(context);
    const { tl, g } = context.terms;
    return `Faltan menos de ${h} h para tu ${tl('appointment')}, así que no puedo ${g('appointment', 'cambiarlo', 'cambiarla')} por aquí. Toca «Hablar con alguien» y el equipo te ayuda.`;
  }

  async function mostrarGestionCita(cita) {
    conversation = await updateConversation(negocioId, phone, { manageCitaId: cita.id });
    const { tl } = context.terms;
    const cuerpo = `Tu ${tl('appointment')}: ${describirCita(cita)}.`;
    if (!puedeCambiar(cita)) {
      return responder(menuBotones({
        texto: `${cuerpo}\n\n${avisoDemasiadoTarde()}\n\n2. Hablar con alguien`,
        cuerpo: `${cuerpo}\n\n${avisoDemasiadoTarde()}`,
        botones: [{ id: '2', title: 'Hablar con alguien' }, { id: 'otra', title: 'Volver al menú' }],
      }), conversation);
    }
    return responder(menuBotones({
      texto: `${cuerpo}\n¿Qué deseas hacer?\n\nEscribe "reprogramar", "2" para hablar con alguien u "otra".`,
      cuerpo: `${cuerpo}\n¿Qué deseas hacer?`,
      botones: [{ id: 'cita_reprogramar', title: 'Reprogramar' }, { id: '2', title: 'Hablar con alguien' }, { id: 'otra', title: 'Volver al menú' }],
    }), conversation);
  }

  

  

  async function iniciarReprogramacion(cita) {
    if (!puedeCambiar(cita)) return mostrarGestionCita(cita);
    const { tl } = context.terms;
    if (!cita.services.length) {
      return responder(prefijo(`No pude leer ${tl('services')} de esa ${tl('appointment')}.`, mensajeBienvenida(context)), conversation);
    }
    conversation = await updateConversation(negocioId, phone, {
      rescheduleCitaId: cita.id,
      manageCitaId: cita.id,
      selectedServices: cita.services,
      selectedStaff: null,
    });
    const pros = profesionalesPara(context, cita.services.map((s) => s.serviceId));
    const aviso = `Reprogramemos tu ${tl('appointment')} (${describirCita(cita)}).`;
    if (pros.length === 0) {
      conversation = await resetConversation(negocioId, phone);
      return responder(`${aviso}\n\nAhora mismo no hay ${tl('professionals')} para ese ${tl('service')}. Toca «Hablar con alguien» o escribe "menu".`, conversation);
    }
    if (pros.length === 1) {
      const p = pros[0];
      conversation = await updateConversation(negocioId, phone, { selectedStaff: { id: p.id, name: p.name, branch: p.branch || '' } });
      return ofrecerHorarios(`${aviso} Te atenderá ${p.name}.`);
    }
    conversation = await updateConversation(negocioId, phone, {
      currentFlow: 'choosing_staff',
      staffOptionsIds: pros.map((p) => p.id),
    });
    return responder(prefijo(aviso, mensajeProfesionales(pros)), conversation);
  }

  async function confirmarReprogramacion() {
    const conv = conversation;
    const staff = conv.selectedStaff || {};
    const esCualquiera = staff.id === PENDING_ID;
    const { tl, g } = context.terms;
    let r;
    try {
      r = await rescheduleAppointment({
        negocioId,
        citaId: conv.rescheduleCitaId,
        phone,
        ahora: ahoraNegocio(),
        minHours: horasMinimasCambio(context),
        date: conv.selectedDate,
        time: conv.selectedTime,
        duration: totalDuracion(conv),
        professionalId: esCualquiera ? null : staff.id,
        candidateIds: esCualquiera ? staff.candidateIds : null,
      });
      diaCache.clear(); // cambió de día: se olvidan los días guardados (30 s como mucho)
    } catch (err) {
      logger.warn('[assistantEngine] reprogramar falló:', err.message);
      if (/disponible|pasó/i.test(err.message)) return ofrecerHorarios('Ese horario ya no está disponible.');
      conversation = await resetConversation(negocioId, phone);
      const motivo = err.message === 'DEMASIADO_TARDE' ? avisoDemasiadoTarde() : `No pude reprogramar: ${err.message}`;
      return responder(prefijo(motivo, await bienvenida()), conversation);
    }

    const { antes, despues, professionalName } = r;
    const cambios = [`Nueva fecha: ${fechaLegible(despues.date)} ${despues.time} (antes ${antes.date} ${antes.time})`];
    const cambioPro = antes.professionalId !== despues.professionalId;
    if (cambioPro) cambios.push(`${mayuscula(tl('professional'))}: ${professionalName}`);
    if (Number(antes.price) !== Number(despues.price)) cambios.push(`Precio: Bs ${antes.price} → Bs ${despues.price}`);
    sendNotification({
      tipo: 'RESERVA_MODIFICADA',
      negocioId,
      data: { clientName: despues.clientName, time: despues.time, changes: cambios },
      targetProfessionalId: despues.professionalId,
    }).catch((err) => logger.warn('[assistantEngine] Push reprogramación falló:', err.message));
    if (cambioPro && antes.professionalId && antes.professionalId !== PENDING_ID) {
      // Al profesional anterior se le avisa que ya no tiene esa cita (solo a él).
      sendNotification({
        tipo: 'RESERVA_CANCELADA',
        negocioId,
        data: { clientName: antes.clientName, time: `${antes.time} (${antes.date})` },
        targetProfessionalId: antes.professionalId,
        onlyTargetProfessional: true,
      }).catch(() => {});
    }
    for (const date of new Set([antes.date, despues.date])) {
      reevaluatePending({ negocioId, date }).catch((err) => logger.warn('[assistantEngine] reevaluatePending falló:', err.message));
    }

    conversation = await resetConversation(negocioId, phone);
    return conEvento('reprogramacion', `✅ ¡Listo! Tu ${tl('appointment')} quedó ${g('appointment', 'reprogramado', 'reprogramada')} para ${fechaLegible(despues.date)} (${despues.date}) a las ${despues.time} con ${professionalName}.`, conversation);
  }

  // Primero el nombre de Clientes (el admin lo puede corregir), después el
  // último que dio por WhatsApp. Nombres inválidos ("Hola", etc.) se ignoran.
  async function nombreDelCliente() {
    const cliente = await findClientByPhone(negocioId, phone);
    if (nombreValido(cliente?.name)) return cliente.name.trim();
    if (nombreValido(conversation.clientName)) return conversation.clientName.trim();
    return null;
  }

  function mostrarFotos(pros, pagina) {
    const conFoto = pros
      .map((p, i) => ({ p, id: String(i + 1), foto: fotoProfesional(p) }))
      .filter((x) => x.foto);
    if (conFoto.length === 0) {
      return responder(prefijo(`Todavía no hay fotos de ${context.terms.g('professional', 'los', 'las')} ${context.terms.tl('professionals')}.`, mensajeProfesionales(pros)), conversation);
    }
    const desde = pagina * FOTOS_POR_TANDA;
    const tanda = conFoto.slice(desde, desde + FOTOS_POR_TANDA);
    if (tanda.length === 0) return mostrarFotos(pros, 0);

    const tarjetas = tanda.map(({ p, id, foto }) => ({
      interactive: {
        type: 'button',
        header: { type: 'image', image: { link: foto } },
        body: { text: recortar(p.name, 1024) },
        action: { buttons: [{ type: 'reply', reply: { id, title: recortar(`Elegir a ${p.name.split(' ')[0]}`, 20) } }] },
      },
    }));
    const quedan = conFoto.length > desde + FOTOS_POR_TANDA;
    const { tl: tlF, g: gF } = context.terms;
    const tocaElegir = `Toca «Elegir» en la foto ${gF('professional', 'del', 'de la')} ${tlF('professional')} que prefieras.`;
    const cierre = menuBotones({
      texto: `${tocaElegir}${quedan ? '\nEscribe "masfotos" para ver más.' : ''}\nEscribe "lista" para volver a la lista.`,
      cuerpo: tocaElegir,
      botones: [
        ...(quedan ? [{ id: 'masfotos', title: 'Ver más fotos' }] : []),
        { id: 'lista', title: 'Volver a la lista' },
      ],
    });
    return responder(cierre, conversation, tarjetas);
  }

  // ── Texto que el paso no entendió ──
  // Antes de decir "no entendí": ¿quiere volver atrás o pregunta algo? Si no,
  // se cuenta el intento; al segundo seguido en el mismo paso se ofrece salida.
  async function sinEntenderEnPaso(mensajePaso) {
    const flujo = conversation.currentFlow;
    const { tl } = context.terms;

    if (['choosing_date', 'choosing_time'].includes(flujo) && OTRO_PROFESIONAL.test(texto)) {
      return cambiarProfesional(mensajePaso);
    }
    // "Me equivoqué, quiero barba": cambia el servicio directo.
    if (['choosing_extra_service', 'choosing_staff', 'choosing_date', 'choosing_time'].includes(flujo)
      && /quiero|quisiera|mejor|prefiero|en vez|era|equivoqu|cambi/i.test(texto)) {
      const nuevo = servicioExacto(texto, serviciosOfrecidos(context));
      const yaElegidos = serviciosDe(conversation).map((x) => String(x.serviceId));
      if (nuevo && !yaElegidos.includes(String(nuevo.id)) && profesionalesPara(context, [nuevo.id]).length > 0) {
        conversation = await updateConversation(negocioId, phone, {
          selectedServices: [aServicioCita(nuevo)], selectedStaff: null, ...SIN_PREFERENCIA,
        });
        return conAvisoDelante(await irAProfesionales(), `Listo, cambié a ${String(nuevo.name || '').trim()}.`);
      }
    }
    if (['choosing_extra_service', 'choosing_staff', 'choosing_date', 'choosing_time'].includes(flujo) && OTRO_SERVICIO.test(texto)) {
      conversation = await updateConversation(negocioId, phone, {
        currentFlow: 'choosing_service', selectedServices: null, selectedStaff: null, ...SIN_PREFERENCIA,
      });
      return responder(mensajeServicios(context), conversation);
    }

    // "gracias", "ok": no es un error, se vuelve a mostrar el paso.
    if (/^(muchas\s+)?(gracias|grax)[\s!.]*$/i.test(texto)) return responder(prefijo(voz.deNada(), mensajePaso), conversation);
    if (ASIENTE.test(texto)) return responder(mensajePaso, conversation);

    // Eligiendo profesional y habla de la hora: primero el profesional.
    if (flujo === 'choosing_staff' && HABLA_DE_HORA.test(texto) && !ES_PREGUNTA.test(texto)) {
      return responder(prefijo(`Primero elige con quién y después aparecen los horarios.`, mensajePaso), conversation);
    }

    if (PASOS_CON_CONSULTA.has(flujo)) {
      const info = infoEnReserva(texto);
      if (info) return responder(prefijo(`${info}\n\nSeguimos con tu ${tl('appointment')}:`, mensajePaso), conversation);
      // Pregunta que el asistente no sabe responder ("¿aceptan QR?"): se deriva, sin contar como error.
      if (ES_PREGUNTA.test(texto) || /\b(pagar|pago|qr|tarjeta|transferencia|efectivo|estacionamiento|parqueo)\b/i.test(texto)) {
        const derivar = cierreDeHoy(context, branch)
          ? 'Esa consulta la responde el equipo cuando volvamos a atender.'
          : 'Esa consulta la responde el equipo. Si quieres, escribe "persona" y te paso con alguien.';
        return responder(prefijo(`${derivar}\n\nSeguimos con tu ${tl('appointment')}:`, mensajePaso), conversation);
      }
    }

    const fallos = (conversation.stepMissesFlow === flujo ? Number(conversation.stepMisses) || 0 : 0) + 1;
    if (fallos < 2) {
      conversation = await updateConversation(negocioId, phone, { stepMisses: fallos, stepMissesFlow: flujo });
      return responder(prefijo(`${voz.noEntendi()} \n\n`, mensajePaso), conversation);
    }

    conversation = await updateConversation(negocioId, phone, { stepMisses: 0, stepMissesFlow: flujo });
    const conEquipo = !cierreDeHoy(context, branch);
    const cuerpo = conEquipo
      ? `${voz.noEntendi()} Puedes ver las opciones otra vez, hablar con una persona o empezar de nuevo.`
      : `${voz.noEntendi()} Puedes ver las opciones otra vez o empezar de nuevo.`;
    return responder(menuBotones({
      texto: `${cuerpo}\n\nEscribe "opciones", ${conEquipo ? '"persona" o ' : ''}"menu".`,
      cuerpo,
      botones: [
        { id: 'ver_opciones', title: 'Ver opciones' },
        ...(conEquipo ? [{ id: 'hablar_persona', title: 'Hablar con alguien' }] : []),
        { id: 'menu', title: 'Empezar de nuevo' },
      ],
    }), conversation);
  }

  // "Otro barbero" mientras elige día u hora: vuelve a la lista de profesionales sin el actual.
  async function cambiarProfesional(mensajePaso) {
    const actual = conversation.selectedStaff?.id;
    const todos = profesionalesPara(context, serviciosDe(conversation).map((s) => s.serviceId));
    const otros = todos.filter((p) => p.id !== actual);
    if (actual && actual !== PENDING_ID && otros.length === 0) {
      const { tl } = context.terms;
      return responder(prefijo(`Por ahora solo ${conversation.selectedStaff.name} realiza ${tl(serviciosDe(conversation).length > 1 ? 'services' : 'service')} así.\n\n`, mensajePaso), conversation);
    }
    conversation = await updateConversation(negocioId, phone, {
      selectedStaff: null,
      ...SIN_PREFERENCIA,
      excludeStaffId: actual && actual !== PENDING_ID ? actual : null,
    });
    return irAProfesionales();
  }

  // Respuesta corta a una pregunta hecha a mitad de la reserva (ubicación,
  // horarios de atención, precios, "¿hacen barba?"). null si no es una pregunta.
  function infoEnReserva(t) {
    if (pideUbicacion(t) && !/otr[oa]s? hora|m[aá]s hora/i.test(t)) {
      return textoUbicacion({ sucursales: context.sucursales, businessSettings: context.businessSettings, branch })
        || 'Todavía no tenemos la ubicación cargada aquí.';
    }
    const servicios = serviciosOfrecidos(context);
    const r = buscarServicios(t, servicios, { pideLista: pideServicios(t) });
    if (!r) return null;
    const { tl, g } = context.terms;
    const linea = (s) => {
      const d = datosDeServicio(s);
      return `• ${String(s.name || '').trim()}${d ? ` — ${d}` : ''}`;
    };
    // "¿Cuánto me sale?" ya con servicio elegido: el precio de lo elegido, no la lista.
    const elegidos = serviciosDe(conversation)
      .map((x) => servicios.find((s) => String(s.id) === String(x.serviceId)))
      .filter(Boolean);
    if (r.tipo === 'general' && elegidos.length && !/servicios|lista|cat[aá]logo|precios|todos/i.test(t)) {
      const conPro = conversation.selectedStaff?.id
        ? precioServicios(context, serviciosDe(conversation), prosElegidos(context, conversation), {
          date: conversation.selectedDate, branch: conversation.selectedStaff?.branch || branch || '',
        })
        : '';
      if (conPro) return `${nombresServicios(conversation)}: ${conPro}.`;
      return elegidos.map(linea).join('\n');
    }
    if (r.tipo === 'general') {
      const lineas = servicios.slice(0, 8).map(linea);
      if (servicios.length > 8) lineas.push(`… y ${servicios.length - 8} más.`);
      return `${g('service', 'Nuestros', 'Nuestras')} ${tl('services')}:\n${lineas.join('\n')}`;
    }
    // A mitad de la reserva solo si pregunta claramente por un servicio ("¿hacen alisado?").
    if (r.tipo === 'sin_resultado' && !/\b(tienen|hacen|ofrecen|realizan)\b/i.test(t)) return null;
    if (r.tipo === 'sin_resultado') return `No encontré «${r.consulta}» entre ${g('service', 'nuestros', 'nuestras')} ${tl('services')}.`;

    const encontrados = r.servicios;
    let respuesta;
    if (encontrados.length === 1) {
      const d = datosDeServicio(encontrados[0]);
      respuesta = `Sí, tenemos *${String(encontrados[0].name || '').trim()}*${d ? `: ${d}` : ''}.`;
    } else {
      respuesta = `Esto encontré:\n${encontrados.slice(0, 6).map(linea).join('\n')}`;
    }
    // Eligiendo profesional: se puede sumar a la reserva con "agregar".
    if (conversation.currentFlow === 'choosing_staff') {
      const extras = new Set(serviciosExtraCompatibles().map((s) => String(s.id)));
      if (encontrados.some((s) => extras.has(String(s.id)))) {
        respuesta += `\nSi quieres sumarlo a tu ${tl('appointment')}, escribe "agregar".`;
      }
    }
    return respuesta;
  }

  // Varios servicios posibles para lo escrito ("corte"): solo esos, para elegir.
  function mensajeCualServicio(candidatos) {
    const { tl, g } = context.terms;
    const pregunta = `¿Cuál de ${g('service', 'estos', 'estas')} ${tl('services')}?`;
    return menuLista({
      texto: `${pregunta}\n\n${candidatos.map((s) => `• ${s.name} - ${precioServicio(s, context.profesionales)}`).join('\n')}\n\n(Escribe el nombre completo)`,
      cuerpo: pregunta,
      boton: cabe(`Ver ${tl('services')}`, 20, 'Ver opciones'),
      items: candidatos.map((s) => ({ id: `svc:${s.id}`, title: s.name, description: `${precioServicio(s, context.profesionales)} · ${duracionServicio(s)} min`.slice(0, 72) })),
    });
  }

  // "Atrás": vuelve un paso. null si en ese paso no aplica.
  async function pasoAtras() {
    const flujo = conversation.currentFlow;
    if (flujo === 'choosing_service') {
      conversation = await resetConversation(negocioId, phone);
      return responder(await bienvenida(), conversation);
    }
    if (flujo === 'choosing_staff' || flujo === 'choosing_extra_service' || flujo === 'pro_unavailable_today') {
      conversation = await updateConversation(negocioId, phone, {
        currentFlow: 'choosing_service', selectedServices: null, selectedStaff: null, ...SIN_PREFERENCIA,
      });
      return responder(mensajeServicios(context), conversation);
    }
    if (flujo === 'choosing_date' || flujo === 'choosing_time') {
      const pros = (conversation.staffOptionsIds || [])
        .map((id) => context.profesionales.find((p) => p.id === id)).filter(Boolean);
      if (pros.length > 1) {
        conversation = await updateConversation(negocioId, phone, { currentFlow: 'choosing_staff', selectedStaff: null, photoPage: 0 });
        return responder(mensajeProfesionales(pros), conversation);
      }
      conversation = await updateConversation(negocioId, phone, {
        currentFlow: 'choosing_service', selectedServices: null, selectedStaff: null, ...SIN_PREFERENCIA,
      });
      return responder(mensajeServicios(context), conversation);
    }
    if ((flujo === 'confirming' || flujo === 'awaiting_name') && (conversation.availableSlotsCache || []).length) {
      conversation = await updateConversation(negocioId, phone, { currentFlow: 'choosing_time', selectedTime: null });
      return responder(mensajeHoras(conversation.availableSlotsCache, conversation.selectedDate), conversation);
    }
    return null;
  }

  async function hablarConAlguien() {
    // Día cerrado: nadie del equipo puede responder, no se pasa a una persona.
    const cierre = cierreDeHoy(context, branch);
    if (cierre) {
      const { tl } = context.terms;
      const cuerpo = voz.sinEquipo(); // directo, sin repetir que hoy está cerrado
      return responder(menuBotones({
        texto: `${cuerpo}\n\n1. Agendar para otro día`,
        cuerpo,
        botones: [
          { id: '1', title: 'Agendar otro día' },
          { id: 'info_servicios', title: cabe(`${mayuscula(tl('services'))} y precios`, 20, 'Precios') },
        ],
      }), conversation);
    }
    avisarContacto(negocioId, phone, conversation.clientName);
    conversation = await updateConversation(negocioId, phone, {
      currentFlow: 'human',
      humanUntil: new Date(Date.now() + HUMAN_HANDOFF_MS).toISOString(),
    });
    return conEvento('humano', `${voz.humano()}\n\n(Si quieres volver al asistente, escribe "menu".)`, conversation);
  }

  // ── Mensajes ──

  function paginaActual(conv = conversation) {
    return conv.listPageFlow === conv.currentFlow ? Number(conv.listPage) || 0 : 0;
  }

    // Respuesta a fotos/archivos sin texto: en el inicio, opciones para seguir;
    // a mitad de una reserva, el menú del paso en curso.
    // `conPregunta`: solo con fotos. El aviso de audios/archivos ya le pide
    // que escriba su consulta, así que no se agrega "¿En qué te ayudo?".
    async function menuTrasArchivos(aviso, { conPregunta = true } = {}) {
      if (conversation.currentFlow !== 'welcome') return prefijo(aviso, await menuActual());
      const { tl } = context.terms;
      const cuerpo = conPregunta ? `${aviso}\n\n${voz.ayuda()}` : aviso;
      return menuBotones({
        texto: `${cuerpo}\n\n1. Agendar\n2. Hablar con alguien\n(Escribe "precios" para ver ${tl('services')} y precios)`,
        cuerpo,
        botones: [
          { id: '1', title: cabe(`Agendar ${tl('appointment')}`, 20, 'Agendar') },
          { id: 'info_servicios', title: cabe(`${mayuscula(tl('services'))} y precios`, 20, 'Precios') },
          { id: '2', title: 'Hablar con alguien' },
        ],
      });
    }

    // Menú del paso actual, también para pasos de confirmación (mensaje viejo tocado).
    async function menuActual() {
      switch (conversation.currentFlow) {
        case 'welcome':
          return bienvenida();
        case 'confirming':
          return mensajeResumen(conversation);
        
        case 'confirming_reschedule':
          return mensajeResumenReprogramar(conversation);
        case 'awaiting_name':
          return '¿A nombre de quién hago la reserva?';
        case 'confirming_pet':
          return conversation.intakeOffer ? mensajeOfertaMascota(conversation.intakeOffer) : menuDelPaso();
        case 'collecting_intake':
          return campoActual() ? preguntaIntake(campoActual(), conversation.intakeValues || {}) : menuDelPaso();
        default:
          return menuDelPaso();
      }
    }

  // Vuelve a armar la lista del paso actual (para "Más opciones").
  function menuDelPaso() {
    switch (conversation.currentFlow) {
      case 'choosing_service':
        return mensajeServicios(context);
      case 'choosing_extra_service':
        return mensajeServiciosExtra();
      case 'choosing_staff':
        return mensajeProfesionales(
          (conversation.staffOptionsIds || []).map((id) => context.profesionales.find((p) => p.id === id)).filter(Boolean)
        );
      case 'choosing_date':
        return mensajeFechas(conversation.dateOptionsCache || []);
      case 'choosing_time':
        return mensajeHoras(conversation.availableSlotsCache || [], conversation.selectedDate);
      case 'pro_unavailable_today':
        return mensajeProNoDisponible(conversation.proUnavailable || {});
      default:
        return mensajeBienvenida(context);
    }
  }

  function mensajeBienvenida(ctx, nombre = null, repetir = null) {
    const { tl, g } = ctx.terms;
    const cita = tl('appointment');
    const intro = voz.bienvenida(nombre ? nombre.split(' ')[0] : '');
    if (repetir) {
      const ultima = `${repetir.services.map((x) => String(x.serviceName || '').trim()).join(' + ')} con ${String(repetir.staff.name || '').trim()}`;
      const cuerpo = `${intro} ${voz.ayuda()}\n\n¿Repetimos tu ${g('appointment', 'último', 'última')} ${cita}?\n${ultima}`;
      return menuBotones({
        texto: `${cuerpo}\n\nEscribe "repetir", 1 para agendar ${g('appointment', 'otro', 'otra')} ${cita} o 2 para hablar con alguien.`,
        cuerpo,
        botones: [{ id: 'repetir', title: cabe(`Repetir ${cita}`, 20, 'Repetir') }, { id: '1', title: cabe(`Agendar ${cita}`, 20, 'Agendar') }, { id: '2', title: 'Hablar con alguien' }],
      });
    }
    const cuerpo = `${intro} ${voz.ayuda()}`;
    return menuBotones({
      texto: `${intro}\n\n1. Agendar ${g('appointment', 'un', 'una')} ${cita}\n2. Hablar con alguien`,
      cuerpo,
      botones: [{ id: '1', title: cabe(`Agendar ${cita}`, 20, 'Agendar') }, { id: '2', title: 'Hablar con alguien' }],
    });
  }
  // Hoy cerrado / feriado. Sin «Hablar con alguien»: no hay quién responda.
  function mensajeCerrado(nombre, cierre, citas = []) {
    const { tl, g } = context.terms;
    const saludo = voz.saludo(nombre ? nombre.split(' ')[0] : '');
    let lineaCitas = '';
    const botones = [];
    if (citas.length === 1) {
      lineaCitas = `\n\nTienes ${g('appointment', 'un', 'una')} ${tl('appointment')} ${describirCita(citas[0])}.`;
      if (puedeCambiar(citas[0])) botones.push({ id: 'cita_reprogramar', title: 'Reprogramar' });
    } else if (citas.length > 1) {
      lineaCitas = `\n\nTienes ${citas.length} ${tl('appointments')} ${g('appointment', 'próximos', 'próximas')}. Escribe "reprogramar" si quieres cambiar alguna.`;
    }
    botones.push({ id: '1', title: 'Agendar otro día' });
    botones.push({ id: 'info_servicios', title: cabe(`${mayuscula(tl('services'))} y precios`, 20, 'Precios') });
    if (botones.length < 3) botones.push({ id: 'info_ubicacion', title: 'Ubicación y horarios' });
    const cuerpo = `${saludo}\n\n${voz.cerrado(cierre)}${lineaCitas}\n${voz.cerradoPregunta()}`;
    return menuBotones({
      texto: `${cuerpo}\n\n1. Agendar para otro día\n(Escribe "precios" o "ubicación" para más información)`,
      cuerpo,
      botones,
    });
  }

  function mensajeServicios(ctx) {
    const { tl } = ctx.terms;
    const todos = serviciosDelPaso();
    if (todos.length === 0) return `Por ahora no hay ${tl('services')} disponibles para reservar.`;
    // Salón con categorías: primero la categoría, después sus servicios.
    const grupos = gruposDe(todos);
    const abierto = grupoAbierto(grupos);
    if (grupos && !abierto) return mensajeCategorias(grupos);
    const servicios = abierto ? abierto.services : todos;
    const lista = listaNumerada(servicios, (s) => `${s.name} - ${precioServicio(s, context.profesionales)}${sufijoPromo(context, s, branch)}`);
    const pregunta = abierto ? `${abierto.name}: ¿qué ${tl('service')} deseas?` : `¿Qué ${tl('service')} deseas?`;
    return menuLista({
      texto: `${pregunta}\n\n${lista}${abierto ? '\n\n(Escribe "categorías" para ver las demás)' : ''}`,
      cuerpo: pregunta,
      ...(abierto ? { fijas: [VOLVER_CATEGORIAS] } : {}),
      boton: cabe(`Ver ${tl('services')}`, 20, 'Ver opciones'),
      items: servicios.map((s) => ({ id: `svc:${s.id}`, title: s.name, description: `${precioServicio(s, context.profesionales)} · ${duracionServicio(s)} min${sufijoPromo(context, s, branch)}`.slice(0, 72) })),
      page: paginaActual(),
    });
  }
  // Solo los que se pueden sumar; el id es la posición en la lista completa de servicios.
  function mensajeServiciosExtra() {
    const { tl } = context.terms;
    const todos = serviciosOfrecidos(context);
    const compatibles = serviciosExtraCompatibles();
    const grupos = gruposDe(compatibles);
    const abierto = grupoAbierto(grupos);
    if (grupos && !abierto) return mensajeCategorias(grupos, `Elegiste: ${nombresServicios(conversation)}.\n`);
    const extras = abierto ? abierto.services : compatibles;
    // Dentro de una categoría se numera desde 1 (el motor lo lee igual).
    const numero = (s, i) => (abierto ? i + 1 : todos.indexOf(s) + 1);
    return menuLista({
      texto: `¿Qué ${tl('service')} agregas?\n\n${extras.map((s, i) => `${numero(s, i)}. ${s.name} - ${precioServicio(s, context.profesionales)}${sufijoPromo(context, s, branch)}`).join('\n')}`,
      cuerpo: `Elegiste: ${nombresServicios(conversation)}.\n${abierto ? `${abierto.name}: ` : ''}¿Qué ${tl('service')} agregas?`,
      ...(abierto ? { fijas: [VOLVER_CATEGORIAS] } : {}),
      boton: cabe(`Ver ${tl('services')}`, 20, 'Ver opciones'),
      items: extras.map((s) => ({ id: `svc:${s.id}`, title: s.name, description: `${precioServicio(s, context.profesionales)} · ${duracionServicio(s)} min${sufijoPromo(context, s, branch)}`.slice(0, 72) })),
      page: paginaActual(),
    });
  }
  function mensajeProfesionales(pros) {
    const { tl, g } = context.terms;
    const opciones = opcionesCualquiera(pros, context.terms);
    const elegidos = serviciosDe(conversation);
    const precioDe = (lista) => precioServicios(context, elegidos, lista);
    const items = [
      ...pros.map((p) => {
        const precio = precioDe([p]);
        return { title: p.name, ...(precio ? { description: precio, precio } : {}) };
      }),
      ...opciones.map((o) => {
        const precio = precioDe(o.candidateIds.map((id) => pros.find((p) => p.id === id)).filter(Boolean));
        return { title: o.label, description: precio ? `El primero disponible · ${precio}` : 'El primero disponible', ...(precio ? { precio } : {}) };
      }),
    ];
    const puedeAgregar = serviciosExtraCompatibles().length > 0;
    const elegido = nombresServicios(conversation);
    const titulo = `${elegido ? `Elegiste: ${elegido}.\n` : ''}¿Con quién deseas atenderte?`;
    return menuLista({
      texto: `${titulo}\n\n${listaNumerada(items, (i) => (i.precio ? `${i.title} - ${i.precio}` : i.title))}${puedeAgregar ? `\n\n(Escribe "agregar" para sumar ${g('service', 'otro', 'otra')} ${tl('service')})` : ''}`,
      cuerpo: titulo,
      boton: cabe(`Ver ${tl('professionals')}`, 20, 'Ver opciones'),
      items,
      fijas: [
        ...(pros.some((p) => fotoProfesional(p)) ? [{
          id: 'fotos',
          title: '📷 No sé quién es',
          description: `Ver fotos de ${g('professional', 'los', 'las')} ${tl('professionals')}`,
        }] : []),
        ...(puedeAgregar ? [{
          id: 'agregar',
          title: cabe(`➕ Agregar ${tl('service')}`, 24, '➕ Agregar otro'),
          description: `Sumar ${g('service', 'otro', 'otra')} ${tl('service')} a ${g('appointment', 'este', 'esta')} ${tl('appointment')}`,
        }] : []),
      ],
      page: paginaActual(),
    });
  }
  function mensajeProNoDisponible(info) {
    const { tl, g } = context.terms;
    const nombre = info.staffName || `${g('professional', 'Ese', 'Esa')} ${tl('professional')}`;
    const primerNombre = String(nombre).split(' ')[0];
    const cuando = info.fecha ? fechaLegible(info.fecha) : '';
    const proximo = cuando
      ? ` Su próximo espacio es ${cuando === 'mañana' ? 'mañana' : `el ${cuando}`}${info.hora ? ` desde las ${info.hora}` : ''}.`
      : '';
    const cuerpo = `${nombre} ya no tiene horarios libres hoy.${proximo}`;
    const otroHoy = `${g('professional', 'Otro', 'Otra')} ${tl('professional')} hoy`;
    const botones = [
      { id: 'conpro', title: cabe(`Agendar con ${primerNombre}`, 20, 'Agendar igual') },
      ...(info.otrosHoy ? [{ id: 'otrohoy', title: cabe(otroHoy, 20, 'Otra persona hoy') }] : []),
      { id: 'otrodia', title: '📅 Otro día' },
    ];
    const texto = `${cuerpo}\n\n${botones.map((b, i) => `${i + 1}. ${b.title}`).join('\n')}`;
    return menuBotones({ texto, cuerpo, botones });
  }
  function mensajeFechas(dias) {
    return menuLista({
      texto: `¿Qué día?\n\n${listaNumerada(dias, (d) => d.label)}`,
      cuerpo: '¿Qué día?',
      boton: 'Ver días',
      items: dias.map((d) => ({ title: d.label })),
      page: paginaActual(),
    });
  }
  // Id de una fila de horarios: día, hora y profesional. Antes era la posición en
  // la lista, y al tocar una lista anterior se reservaba otra hora de otro día.
  function idHora(fecha, hora) {
    return fecha ? `h:${fecha}:${hora}:${conversation.selectedStaff?.id || ''}` : undefined;
  }
  // Algunas horas de la lista (ej. solo la tarde).
  function mensajeHorasDe(todas, visibles, fecha, nombre) {
    const dia = fecha ? fechaLegible(fecha) : '';
    const titulo = `Horarios ${nombre} para ${dia}:`;
    return menuLista({
      texto: `${titulo}\n\n${visibles.map((h) => `${todas.indexOf(h) + 1}. ${h}`).join('\n')}\n\n(Escribe "otro dia" para elegir otra fecha)`,
      cuerpo: titulo,
      boton: 'Ver horarios',
      items: visibles.map((h) => ({ id: idHora(fecha, h), title: h })),
      fijas: [{ id: 'otrodia', title: '📅 Otro día' }],
      etiquetaMas: 'Más horarios →',
    });
  }
  function mensajeHoras(slots, fecha) {
    const dia = fecha ? fechaLegible(fecha) : '';
    const staff = conversation.selectedStaff;
    const conQuien = staff?.id && staff.id !== PENDING_ID ? ` con ${staff.name}` : '';
    const titulo = `Horarios para ${dia}${conQuien}:`;
    return menuLista({
      texto: `${titulo}\n\n${listaNumerada(slots, (h) => h)}\n\n(Escribe "otro dia" para elegir otra fecha)`,
      cuerpo: titulo,
      boton: 'Ver horarios',
      items: slots.map((h) => ({ id: idHora(fecha, h), title: h })),
      fijas: [{ id: 'otrodia', title: '📅 Otro día' }],
      etiquetaMas: 'Más horarios →',
      page: paginaActual(),
    });
  }
  function mensajeResumen(conv) {
    const precio = precioServicios(context, serviciosDe(conv), prosElegidos(context, conv), {
      date: conv.selectedDate, branch: conv.selectedStaff?.branch || branch || '',
    });
    const lineaPrecio = precio ? `\nPrecio: ${precio}${conv.selectedStaff?.id === PENDING_ID && /–/.test(precio) ? ` (según quién te atienda)` : ''}` : '';
    const resumen = `Confirma tu ${context.terms.tl('appointment')}:\n${nombresServicios(conv)} con ${conv.selectedStaff.name}\n${fechaLegible(conv.selectedDate)} (${conv.selectedDate}) a las ${conv.selectedTime}${lineaPrecio}${lineaMascota(conv)}\nA nombre de: ${conv.clientName}`;
    return menuBotones({
      texto: `${resumen}\n\n1. Confirmar\n2. Cancelar\n(Escribe "nombre" para cambiar el nombre)`,
      cuerpo: resumen,
      botones: [{ id: '1', title: 'Confirmar' }, { id: 'nombre', title: 'Cambiar nombre' }, { id: '2', title: 'Cancelar' }],
    });
  }

function mensajeConCitas(nombre, citas) {
  const { tl, g } = context.terms;
  const saludo = voz.saludo(nombre ? nombre.split(' ')[0] : '');
  if (citas.length === 1) {
    const c = citas[0];
    const cuerpo = `${saludo}\n\nTienes ${g('appointment', 'un', 'una')} ${tl('appointment')} ${describirCita(c)}.`;
    if (!puedeCambiar(c)) {
      return menuBotones({
        texto: `${cuerpo}\n\n1. Agendar ${g('appointment', 'otro', 'otra')}\n2. Hablar con alguien`,
        cuerpo: `${cuerpo}\n\n${avisoDemasiadoTarde()}`,
        botones: [{ id: '1', title: cabe(`Agendar ${tl('appointment')}`, 20, 'Agendar') }, { id: '2', title: 'Hablar con alguien' }],
      });
    }
    return menuBotones({
      texto: `${cuerpo}\n¿Qué deseas hacer?\n\nEscribe "reprogramar", "1" para agendar ${g('appointment', 'otro', 'otra')} o "2" para hablar con alguien.`,
      cuerpo: `${cuerpo}\n¿Qué deseas hacer?`,
      botones: [{ id: 'cita_reprogramar', title: 'Reprogramar' }, { id: '1', title: cabe(`Agendar ${g('appointment', 'otro', 'otra')}`, 20, 'Agendar') }, { id: '2', title: 'Hablar con alguien' }],
    });
  }
  const cuerpo = `${saludo}\n\nTienes ${citas.length} ${tl('appointments')} ${g('appointment', 'próximos', 'próximas')}. Elige una para reprogramarla, o elige otra opción.`;
  return menuLista({
    texto: `${cuerpo}\n\n${citas.map((c, i) => `cita_${i + 1}. ${describirCita(c)}`).join('\n')}\n1. Agendar\n2. Hablar con alguien`,
    cuerpo,
    boton: 'Ver opciones',
    items: citas.map((c, i) => ({
      id: `cita_${i + 1}`,
      title: `${mayuscula(fechaLegible(c.date))} ${c.time}`,
      description: `${c.serviceName}${c.professionalName ? ` · ${c.professionalName}` : ''}`,
    })),
    fijas: [
      { id: '1', title: cabe(`📅 Agendar ${tl('appointment')}`, 24, '📅 Agendar') },
      { id: '2', title: '💬 Hablar con alguien' },
    ],
  });
}

function mensajeResumenReprogramar(conv) {
  const { tl } = context.terms;
  const anterior = citaSeleccionada();
  const staff = conv.selectedStaff || {};
  const conQuien = staff.id && staff.id !== PENDING_ID ? ` con ${staff.name}` : '';
    // Si cambia el profesional, el precio pasa a ser el del nuevo: se avisa.
    const cambiaPro = !!anterior && staff.id && staff.id !== anterior.professionalId;
    // Con otro día puede entrar o salir una promoción: se recalcula también.
    const cambiaDia = !!anterior && conv.selectedDate && conv.selectedDate !== anterior.date;
    const precioNuevo = (cambiaPro || cambiaDia) ? precioServicios(context, serviciosDe(conv), prosElegidos(context, conv), {
      date: conv.selectedDate, branch: staff.branch || anterior?.branch || branch || '',
    }) : null;
    const precioAntes = anterior ? formatPriceRange(anterior.services.reduce((acc, s) => acc + (Number(s.price) || 0), 0)) : null;
    const lineaPrecio = precioNuevo && precioNuevo !== precioAntes ? `\nPrecio: ${precioNuevo}${precioAntes ? ` (antes ${precioAntes})` : ''}` : '';
    const resumen = `Confirma el cambio de tu ${tl('appointment')}:\n${anterior ? `Antes: ${fechaLegible(anterior.date)} ${anterior.time}\n` : ''}Ahora: ${fechaLegible(conv.selectedDate)} (${conv.selectedDate}) a las ${conv.selectedTime}${conQuien}\n${nombresServicios(conv)}${lineaPrecio}`;
  return menuBotones({
    texto: `${resumen}\n\n1. Confirmar\n2. No cambiar`,
    cuerpo: resumen,
    botones: [{ id: '1', title: 'Confirmar cambio' }, { id: '2', title: 'No cambiar' }],
  });
}
}

function listaNumerada(items, getLabel) {
  return items.map((it, i) => `${i + 1}. ${getLabel(it)}`).join('\n');
}

// ───────────────────────── Mensajes interactivos ─────────────────────────
// Cada mensaje tiene `text` (respaldo / ruta de prueba) y, si aplica,
// `interactive` (botones o lista de WhatsApp). Los IDs de las opciones son
// los mismos números que se escribirían a mano ("1", "2", ...), así el motor
// entiende igual un toque en la lista que un número escrito.

const MAX_FILAS = 10; // límite de Meta por lista

const recortar = (str, max) => {
  const t = String(str ?? '');
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

// `fijas`: filas que van siempre al final de cada página (ej. "Otro día").
function menuLista({ texto, cuerpo, boton, items, fijas = [], etiquetaMas = 'Más opciones →', page = 0 }) {
  if (!items.length) return { text: texto };
  const capacidad = MAX_FILAS - fijas.length;
  const paginar = items.length > capacidad;
  const porPagina = paginar ? capacidad - 1 : capacidad;
  const paginas = paginar ? Math.ceil(items.length / porPagina) : 1;
  const p = ((page % paginas) + paginas) % paginas;
  const desde = paginar ? p * porPagina : 0;
  const visibles = paginar ? items.slice(desde, desde + porPagina) : items;

  const rows = visibles.map((it, i) => ({
    id: it.id ?? String(desde + i + 1),
    title: recortar(it.title, 24),
    ...(it.description ? { description: recortar(it.description, 72) } : {}),
  }));
  if (paginar) {
    rows.push({ id: 'mas', title: recortar(etiquetaMas, 24), description: `Página ${p + 1} de ${paginas}` });
  }
  fijas.forEach((f) => rows.push({ id: f.id, title: recortar(f.title, 24), ...(f.description ? { description: recortar(f.description, 72) } : {}) }));

  return {
    text: texto,
    interactive: {
      type: 'list',
      body: { text: recortar(cuerpo, 1024) },
      action: { button: recortar(boton, 20), sections: [{ title: 'Opciones', rows }] },
    },
  };
}

function menuBotones({ texto, cuerpo, botones }) {
  return {
    text: texto,
    interactive: {
      type: 'button',
      body: { text: recortar(cuerpo, 1024) },
      action: {
        buttons: botones.slice(0, 3).map((b) => ({ type: 'reply', reply: { id: b.id, title: recortar(b.title, 20) } })),
      },
    },
  };
}

// Antepone un aviso ("No entendí.", etc.) tanto al texto como al cuerpo interactivo.
function prefijo(aviso, mensaje) {
  const m = typeof mensaje === 'string' ? { text: mensaje } : mensaje;
  const a = aviso.trim();
  return {
    text: `${a}\n\n${m.text}`,
    ...(m.interactive
      ? { interactive: { ...m.interactive, body: { text: recortar(`${a}\n\n${m.interactive.body.text}`, 1024) } } }
      : {}),
  };
}

// `previos`: mensajes que se mandan antes del principal (ej. tarjetas con foto).
// Antepone el paso actual a los ids de botones y filas ("choosing_time|3").
function marcarIds(interactive, flow) {
  if (!interactive || !flow) return interactive;
  const marca = (id) => `${flow}|${id}`;
  const action = interactive.action || {};
  if (Array.isArray(action.buttons)) {
    return { ...interactive, action: { ...action, buttons: action.buttons.map((b) => ({ ...b, reply: { ...b.reply, id: marca(b.reply.id) } })) } };
  }
  if (Array.isArray(action.sections)) {
    return { ...interactive, action: { ...action, sections: action.sections.map((sec) => ({ ...sec, rows: sec.rows.map((r) => ({ ...r, id: marca(r.id) })) })) } };
  }
  return interactive;
}

// Igual que responder, con `metricEvent` para las métricas de Super Admin
// ('reserva' | 'reprogramacion' | 'humano'). El webhook lo lee; WhatsApp no lo ve.
function conEvento(metricEvent, mensaje, conversation) {
  return { ...responder(mensaje, conversation), metricEvent };
}

function responder(mensaje, conversation, previos = []) {
  const flow = conversation?.currentFlow;
  previos = previos.map((p) => ({ ...p, interactive: marcarIds(p.interactive, flow) }));
  if (mensaje && typeof mensaje === 'object') {
    return { replyText: mensaje.text, interactive: marcarIds(mensaje.interactive, flow), preMessages: previos, conversation };
  }
  return { replyText: mensaje, interactive: null, preMessages: previos, conversation };
}
