// conversationState.js
//
// CRUD del estado de conversación del Assistant Engine. Una conversación
// por (negocioId, phone) — mismo teléfono que escribe siempre retoma su
// conversación activa en vez de crear una nueva cada vez.

import { db } from '../../config/firebase.js';

const DEFAULT_STATE = {
  status: 'active',
  currentFlow: 'welcome',
  selectedService: null,
  selectedServices: null,
  humanUntil: null,
  listPage: 0,
  listPageFlow: null,
  // Salón: categoría abierta en la lista de servicios (null = lista de categorías).
  serviceCategory: null,
  photoPage: 0,
  selectedStaff: null,
  selectedDate: null,
  selectedTime: null,
  // Cancelar / reprogramar
  citaOptions: null,
  manageCitaId: null,
  rescheduleCitaId: null,
  // Mensajes seguidos que el bot no entendió en el inicio (al 2.º ofrece una persona)
  welcomeMisses: 0,
  // Profesional que el cliente nombró ("¿Se encuentra Martín?"): se agenda con él
  preferredStaffId: null,
  // Profesional nombrado sin horarios hoy: datos del aviso, profesional a
  // excluir ("Otro profesional hoy"), elegir día en vez de ir al primero
  // libre ("Otro día") y si el cliente ya sabe que hoy no hay lugar.
  proUnavailable: null,
  excludeStaffId: null,
  pickDate: false,
  todayNoticeShown: false,
  // Formulario del negocio (peluquería canina): respuestas, campo en curso,
  // a dónde sigue al terminar ('staff' | 'times') y mascota anterior ofrecida.
  intakeValues: null,
  intakeDone: false,
  intakeField: null,
  intakeNext: null,
  intakeOffer: null,
};

function conversationsRef(negocioId) {
  return db.collection('negocios').doc(negocioId).collection('assistantConversations');
}

export async function getOrCreateConversation(negocioId, phone) {
  const ref = conversationsRef(negocioId).doc(phone);
  const snap = await ref.get();

  if (snap.exists) {
    return { id: snap.id, ...snap.data() };
  }

  const nueva = {
    ...DEFAULT_STATE,
    phone,
    negocioId,
    updatedAt: new Date().toISOString(),
  };
  await ref.set(nueva);
  return { id: phone, ...nueva };
}

export async function updateConversation(negocioId, phone, cambios) {
  const ref = conversationsRef(negocioId).doc(phone);
  // Al cambiar de paso (o re-entrar a uno), la lista vuelve a la página 1.
  const reiniciaPagina = 'currentFlow' in cambios && !('listPage' in cambios) ? { listPage: 0, listPageFlow: null } : {};
  // Al cambiar de paso, la lista de servicios vuelve a mostrar las categorías.
  const reiniciaCategoria = 'currentFlow' in cambios && !('serviceCategory' in cambios) ? { serviceCategory: null } : {};
  const datos = { ...cambios, ...reiniciaPagina, ...reiniciaCategoria, updatedAt: new Date().toISOString() };
  await ref.set(datos, { merge: true });
  const snap = await ref.get();
  return { id: snap.id, ...snap.data() };
}

export async function resetConversation(negocioId, phone) {
  return updateConversation(negocioId, phone, { ...DEFAULT_STATE });
}