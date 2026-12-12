// personalidad.js
//
// Personalidad del asistente de WhatsApp (assistantConfig.personalidad).
// Copia intencional en src/shared/assistant/personalidad.js (la usa la vista
// previa del Admin). Si cambias una, cambia la otra: tests/personalidad.test.js
// verifica que sean iguales.
//
// Funciones puras, sin Firebase. La personalidad SOLO cambia cómo habla el
// bot (saludos, despedidas, trato tú/usted, emojis). Nunca cambia botones,
// opciones, horarios, precios ni el flujo de reserva.
//
// Forma guardada en Firestore (todo opcional; sin nada = como siempre):
//   assistantConfig.personalidad = {
//     tono: 'amigable' | 'formal' | 'profesional' | 'cercano' | 'entusiasta' | 'breve',
//     emojis: true | false | null,   // null/ausente = lo que trae el tono
//     saludo: '',                    // saludo propio; {nombre} y {negocio} opcionales
//     despedida: '',                 // texto extra al confirmar una cita
//   }
//
// Días cerrados / feriados (businessSettings.closedDays): cada tono tiene su
// forma de avisar que hoy no se atiende (cerrado / cerradoPregunta / sinEquipo).
//
// Anticipos por QR: cada tono tiene sus frases para pedir el anticipo, recibir
// el comprobante y avisar al cliente cuando el dueño confirma, rechaza o vence.

export const TONO_POR_DEFECTO = 'amigable';
const MAX_TEXTO = 300;

// h = hora del negocio (0-23), para "Buenos días / tardes / noches".
function saludoPorHora(h) {
  if (h < 12) return 'Buenos días';
  if (h < 19) return 'Buenas tardes';
  return 'Buenas noches';
}
const conNombre = (base, nombre, signo = '') => `${base}${nombre ? ` ${nombre}` : ''}${signo}`;

export const TONOS = {
  amigable: {
    label: 'Amigable',
    descripcion: 'Cálido y cercano, trata de «tú». Es el estilo de siempre.',
    trato: 'tu',
    emojis: true,
    saludo: ({ nombre }) => conNombre('Hola', nombre, ' 👋'),
    presentacion: ({ negocio }) => `Soy el asistente de ${negocio}.`,
    ayuda: '¿En qué te ayudo?',
    gracias: '¡Gracias!',
    noEntendi: 'No entendí.',
    anuncio: ({ negocio }) => `Gracias por escribir a ${negocio}.`,
    preguntaInfo: '¿Qué información te gustaría?',
    humano: 'Listo, le avisé al equipo. Una persona te responderá por aquí en breve. 🙌',
    noEntiendo: 'Disculpa, soy un asistente automático y no logré entender tu mensaje. ¿Qué deseas hacer?',
    holaDeNuevo: '¡Hola de nuevo! 👋',
    ofrecerPersona: 'Parece que tu consulta es para el equipo. ¿Quieres que le avise a una persona?',
    deNada: '¡Con gusto! 😊',
    cerrado: ({ vuelve }) => `Hoy no estamos atendiendo 🙏${vuelve ? ` Volvemos ${vuelve}.` : ''}`,
    cerradoYa: ({ vuelve }) => `Por hoy ya no estamos atendiendo 🙏${vuelve ? ` Volvemos ${vuelve}.` : ''}`,
    cerradoPregunta: '¿Quieres agendar para otro día?',
    sinEquipo: 'Hoy no hay nadie del equipo para responderte por aquí, pero puedo ayudarte a agendar para otro día.',
    archivos: 'Todavía no puedo escuchar audios ni abrir archivos. ¿Me escribes tu consulta?',
    anticipo: {
      pedir: ({ monto, metodo, minutos }) => `Para confirmar, paga el anticipo de *${monto}* con este QR${metodo}. Tienes ${minutos} minutos.`,
      comprobante: 'Después envíame por aquí la foto o el PDF del comprobante 🧾',
      recibido: 'Recibí tu comprobante 🙌\nEl negocio lo revisará y te confirmo por aquí.',
      avisado: '¡Gracias! Le avisé al negocio 🙌\nEnvíame por aquí la foto o el PDF del comprobante para que lo revise. Apenas lo confirme, te escribo.',
      confirmado: ({ monto, cuando }) => `✅ Recibimos tu anticipo${monto}. Tu reserva del ${cuando} quedó confirmada. ¡Te esperamos!`,
      rechazado: ({ monto, cuando }) => `El negocio verificó que no se pagó correctamente el anticipo${monto}, así que tu reserva del ${cuando} se canceló. Si crees que es un error, escribe «hablar con alguien».`,
      vencido: ({ cuando }) => `Se acabó el tiempo para pagar el anticipo y tu reserva del ${cuando} se liberó. Escribe «agendar» para reservar de nuevo.`,
    },
  },
  formal: {
    label: 'Formal',
    descripcion: 'Respetuoso y cortés, trata de «usted». Sin emojis.',
    trato: 'usted',
    emojis: false,
    saludo: ({ nombre, hora }) => (nombre ? `${saludoPorHora(hora)}, ${nombre}.` : `${saludoPorHora(hora)}.`),
    presentacion: ({ negocio }) => `Le saluda el asistente virtual de ${negocio}.`,
    ayuda: '¿En qué puedo ayudarle?',
    gracias: 'Muchas gracias por su preferencia.',
    noEntendi: 'Disculpe, no comprendí su respuesta.',
    anuncio: ({ negocio }) => `Gracias por comunicarse con ${negocio}.`,
    preguntaInfo: '¿Qué información desea conocer?',
    humano: 'Con gusto. Ya informé a nuestro equipo y una persona le atenderá por este medio en breve.',
    noEntiendo: 'Disculpe, soy un asistente automático y no logré entender su mensaje. ¿Qué desea hacer?',
    holaDeNuevo: 'Hola nuevamente.',
    ofrecerPersona: 'Parece que su consulta es para nuestro equipo. ¿Desea que le avise a una persona?',
    deNada: 'Con mucho gusto.',
    cerrado: ({ vuelve }) => `Le informamos que hoy no estamos atendiendo.${vuelve ? ` Retomamos la atención ${vuelve}.` : ''}`,
    cerradoYa: ({ vuelve }) => `Le informamos que por hoy ya no estamos atendiendo.${vuelve ? ` Retomamos la atención ${vuelve}.` : ''}`,
    cerradoPregunta: '¿Desea agendar para otro día?',
    sinEquipo: 'Hoy no contamos con personal para atenderle por este medio, pero con gusto puedo ayudarle a agendar para otro día.',
    archivos: 'Por el momento no puedo escuchar audios ni abrir archivos. ¿Podría escribirme su consulta?',
    anticipo: {
      pedir: ({ monto, metodo, minutos }) => `Para confirmar su reserva, le pedimos pagar el anticipo de *${monto}* mediante este QR${metodo}. Dispone de ${minutos} minutos.`,
      comprobante: 'Luego, por favor, envíenos por este medio la foto o el PDF del comprobante.',
      recibido: 'Hemos recibido su comprobante. El negocio lo revisará y le confirmaremos por este medio.',
      avisado: 'Muchas gracias, ya informamos al negocio. Por favor, envíenos por este medio la foto o el PDF del comprobante para su revisión. Le confirmaremos en cuanto sea aprobado.',
      confirmado: ({ monto, cuando }) => `Hemos recibido su anticipo${monto}. Su reserva del ${cuando} quedó confirmada. Le esperamos.`,
      rechazado: ({ monto, cuando }) => `Le informamos que el negocio verificó que no se realizó correctamente el pago del anticipo${monto}, por lo que su reserva del ${cuando} fue cancelada. Si considera que es un error, escriba «hablar con alguien».`,
      vencido: ({ cuando }) => `El tiempo para pagar el anticipo concluyó y su reserva del ${cuando} fue liberada. Escriba «agendar» para reservar nuevamente.`,
    },
  },
  profesional: {
    label: 'Profesional',
    descripcion: 'Claro y directo, con pocos emojis. Trata de «tú».',
    trato: 'tu',
    emojis: true,
    saludo: ({ nombre }) => conNombre('Hola', nombre, '.'),
    presentacion: ({ negocio }) => `Te escribe el asistente de reservas de ${negocio}.`,
    ayuda: '¿Cómo podemos ayudarte?',
    gracias: 'Te esperamos.',
    noEntendi: 'No pude entender tu respuesta.',
    anuncio: ({ negocio }) => `Gracias por contactar a ${negocio}.`,
    preguntaInfo: '¿Qué información necesitas?',
    humano: 'Listo, avisé al equipo. Una persona te responderá por aquí en breve.',
    noEntiendo: 'Soy un asistente automático y no pude entender tu mensaje. ¿Qué deseas hacer?',
    holaDeNuevo: 'Hola de nuevo.',
    ofrecerPersona: 'Tu consulta parece ser para el equipo. ¿Quieres que le avisemos a una persona?',
    deNada: 'Con gusto.',
    cerrado: ({ vuelve }) => `Hoy no tenemos atención.${vuelve ? ` Volvemos a atender ${vuelve}.` : ''}`,
    cerradoYa: ({ vuelve }) => `Por hoy ya terminó nuestra atención.${vuelve ? ` Volvemos a atender ${vuelve}.` : ''}`,
    cerradoPregunta: '¿Quieres reservar para otro día?',
    sinEquipo: 'Hoy el equipo no está disponible por aquí. Puedo ayudarte a reservar para otro día.',
    archivos: 'Por ahora no puedo escuchar audios ni abrir archivos. Escríbenos tu consulta, por favor.',
    anticipo: {
      pedir: ({ monto, metodo, minutos }) => `Para confirmar, paga el anticipo de *${monto}* con este QR${metodo}. Tienes ${minutos} minutos.`,
      comprobante: 'Luego envía por aquí la foto o el PDF del comprobante.',
      recibido: 'Recibimos tu comprobante. El negocio lo revisará y te confirmaremos por aquí.',
      avisado: 'Gracias, avisamos al negocio. Envía por aquí la foto o el PDF del comprobante para revisarlo. Te confirmamos apenas se apruebe.',
      confirmado: ({ monto, cuando }) => `✅ Anticipo${monto} recibido. Tu reserva del ${cuando} está confirmada. Te esperamos.`,
      rechazado: ({ monto, cuando }) => `El negocio verificó que no se pagó correctamente el anticipo${monto}. Tu reserva del ${cuando} se canceló. Si crees que es un error, escribe «hablar con alguien».`,
      vencido: ({ cuando }) => `Venció el tiempo para pagar el anticipo y tu reserva del ${cuando} se liberó. Escribe «agendar» para reservar otra vez.`,
    },
  },
  cercano: {
    label: 'Cercano',
    descripcion: 'Relajado y juvenil, como un amigo. Usa más emojis.',
    trato: 'tu',
    emojis: true,
    saludo: ({ nombre }) => conNombre('¡Hola', nombre, '! 😄'),
    presentacion: ({ negocio }) => `Aquí el asistente de ${negocio} 🙌`,
    ayuda: '¿Qué hacemos hoy?',
    gracias: '¡Nos vemos pronto! 🙌',
    noEntendi: 'Ups, no te entendí 😅',
    anuncio: ({ negocio }) => `¡Qué bueno que escribiste a ${negocio}! 🙌`,
    preguntaInfo: '¿Qué te gustaría saber?',
    humano: '¡Hecho! Ya le avisé al equipo y alguien te escribe por aquí en un ratito 🙌',
    noEntiendo: 'Ups 😅 soy un asistente automático y no te entendí. ¿Qué hacemos?',
    holaDeNuevo: '¡Hola otra vez! 😄',
    ofrecerPersona: 'Creo que eso es para el equipo 🙌 ¿Le aviso a alguien?',
    deNada: '¡De nada! 🙌',
    cerrado: ({ vuelve }) => `¡Hoy estamos cerrados! 😴${vuelve ? ` Volvemos ${vuelve}.` : ''}`,
    cerradoYa: ({ vuelve }) => `¡Por hoy ya cerramos! 😴${vuelve ? ` Volvemos ${vuelve}.` : ''}`,
    cerradoPregunta: '¿Te agendo para otro día?',
    sinEquipo: 'Hoy no hay nadie del equipo por aquí 😅 pero te puedo agendar para otro día.',
    archivos: 'Ups, todavía no puedo escuchar audios ni abrir archivos 😅 ¿Me lo escribes?',
    anticipo: {
      pedir: ({ monto, metodo, minutos }) => `Para dejar todo listo, paga el anticipo de *${monto}* con este QR${metodo} 💸 Tienes ${minutos} minutos.`,
      comprobante: 'Y me pasas por aquí la foto o el PDF del comprobante 🧾',
      recibido: '¡Recibido! 🙌 El negocio revisa tu comprobante y te aviso por aquí.',
      avisado: '¡Genial! Ya le avisé al negocio 🙌 Pásame por aquí la foto o el PDF del comprobante para que lo revisen. Apenas lo confirmen, te escribo.',
      confirmado: ({ monto, cuando }) => `✅ ¡Listo! Llegó tu anticipo${monto}. Tu reserva del ${cuando} quedó confirmada. ¡Nos vemos! 🙌`,
      rechazado: ({ monto, cuando }) => `Ups 😅 el negocio verificó que no se pagó correctamente el anticipo${monto}, así que tu reserva del ${cuando} se canceló. Si crees que es un error, escribe «hablar con alguien».`,
      vencido: ({ cuando }) => `Se acabó el tiempo para pagar el anticipo ⏰ y tu reserva del ${cuando} se liberó. Escribe «agendar» y buscamos otro horario.`,
    },
  },
  entusiasta: {
    label: 'Entusiasta',
    descripcion: 'Alegre y con mucha energía, ideal para promociones.',
    trato: 'tu',
    emojis: true,
    saludo: ({ nombre }) => conNombre('¡Hola', nombre, '! 🎉'),
    presentacion: ({ negocio }) => `¡Qué gusto saludarte! Soy el asistente de ${negocio} ✨`,
    ayuda: '¿En qué te puedo ayudar hoy?',
    gracias: '¡Te esperamos con muchas ganas! ✨',
    noEntendi: '¡Uy! No logré entenderte 🙈',
    anuncio: ({ negocio }) => `¡Gracias por escribir a ${negocio}! ✨`,
    preguntaInfo: '¿Qué te gustaría conocer?',
    humano: '¡Perfecto! Ya avisé al equipo y una persona te responderá por aquí muy pronto 🙌',
    noEntiendo: '¡Uy! 🙈 Soy un asistente automático y no logré entenderte. ¿Qué te gustaría hacer?',
    holaDeNuevo: '¡Hola de nuevo! 🎉',
    ofrecerPersona: '¡Parece que tu consulta es para el equipo! ✨ ¿Quieres que le avise a una persona?',
    deNada: '¡Con mucho gusto! ✨',
    cerrado: ({ vuelve }) => `¡Hoy nos tomamos el día! 🎈${vuelve ? ` Volvemos ${vuelve} con todo ✨` : ''}`,
    cerradoYa: ({ vuelve }) => `¡Por hoy ya cerramos! 🎈${vuelve ? ` Volvemos ${vuelve} con todo ✨` : ''}`,
    cerradoPregunta: '¿Te gustaría agendar para otro día?',
    sinEquipo: 'Hoy el equipo está descansando 😊 pero yo te ayudo a agendar para otro día ✨',
    archivos: '¡Uy! Todavía no puedo escuchar audios ni abrir archivos 🙈 ¿Me escribes tu consulta?',
    anticipo: {
      pedir: ({ monto, metodo, minutos }) => `¡Ya casi! ✨ Para confirmar, paga el anticipo de *${monto}* con este QR${metodo}. Tienes ${minutos} minutos.`,
      comprobante: 'Después envíame por aquí la foto o el PDF del comprobante 🧾',
      recibido: '¡Recibí tu comprobante! 🙌 El negocio lo revisará y te confirmo por aquí muy pronto ✨',
      avisado: '¡Gracias! Ya le avisé al negocio 🙌 Envíame por aquí la foto o el PDF del comprobante para que lo revise. ¡Apenas lo confirme, te escribo! ✨',
      confirmado: ({ monto, cuando }) => `✅ ¡Recibimos tu anticipo${monto}! Tu reserva del ${cuando} quedó confirmada. ¡Te esperamos con muchas ganas! ✨`,
      rechazado: ({ monto, cuando }) => `¡Uy! 🙈 El negocio verificó que no se pagó correctamente el anticipo${monto}, así que tu reserva del ${cuando} se canceló. Si crees que es un error, escribe «hablar con alguien».`,
      vencido: ({ cuando }) => `¡Uy! 🙈 Se acabó el tiempo para pagar el anticipo y tu reserva del ${cuando} se liberó. Escribe «agendar» y reservamos de nuevo ✨`,
    },
  },
  breve: {
    label: 'Breve',
    descripcion: 'Mensajes cortos y al grano, sin emojis.',
    trato: 'tu',
    emojis: false,
    saludo: ({ nombre }) => conNombre('Hola', nombre, '.'),
    presentacion: ({ negocio }) => `Reservas de ${negocio}.`,
    ayuda: '¿Qué necesitas?',
    gracias: 'Gracias.',
    noEntendi: 'No entendí.',
    anuncio: ({ negocio }) => `Reservas de ${negocio}.`,
    preguntaInfo: '¿Qué quieres saber?',
    humano: 'Listo, avisé al equipo. Te responderán por aquí.',
    noEntiendo: 'Soy un asistente automático, no entendí. ¿Qué necesitas?',
    holaDeNuevo: 'Hola de nuevo.',
    ofrecerPersona: '¿Te paso con una persona del equipo?',
    deNada: 'De nada.',
    cerrado: ({ vuelve }) => `Hoy cerrado.${vuelve ? ` Abrimos ${vuelve}.` : ''}`,
    cerradoYa: ({ vuelve }) => `Hoy ya cerrado.${vuelve ? ` Abrimos ${vuelve}.` : ''}`,
    cerradoPregunta: '¿Agendas para otro día?',
    sinEquipo: 'Hoy no hay atención del equipo. Puedo agendarte para otro día.',
    archivos: 'No puedo escuchar audios ni abrir archivos. Escríbeme.',
    anticipo: {
      pedir: ({ monto, metodo, minutos }) => `Paga el anticipo de *${monto}* con este QR${metodo}. Tienes ${minutos} minutos.`,
      comprobante: 'Luego envía aquí la foto o el PDF del comprobante.',
      recibido: 'Comprobante recibido. Te confirmo cuando el negocio lo revise.',
      avisado: 'Avisé al negocio. Envía aquí la foto o el PDF del comprobante.',
      confirmado: ({ monto, cuando }) => `Anticipo${monto} recibido. Reserva del ${cuando} confirmada.`,
      rechazado: ({ monto, cuando }) => `Anticipo${monto} no pagado correctamente, según verificó el negocio. Reserva del ${cuando} cancelada. Si es un error, escribe «hablar con alguien».`,
      vencido: ({ cuando }) => `Venció el tiempo del anticipo. Reserva del ${cuando} liberada. Escribe «agendar» para reservar.`,
    },
  },
};

export const LISTA_TONOS = Object.entries(TONOS).map(([id, t]) => ({ id, label: t.label, descripcion: t.descripcion }));

function limpiarTexto(v) {
  return typeof v === 'string' ? v.trim().slice(0, MAX_TEXTO) : '';
}

/** Normaliza lo guardado en Firestore. Sin datos => tono amigable, como siempre. */
export function normalizarPersonalidad(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const tono = TONOS[r.tono] ? r.tono : TONO_POR_DEFECTO;
  return {
    tono,
    emojis: typeof r.emojis === 'boolean' ? r.emojis : null,
    saludo: limpiarTexto(r.saludo),
    despedida: limpiarTexto(r.despedida),
  };
}

function rellenar(texto, { nombre, negocio }) {
  // Sin nombre se quita también la coma o el espacio que lo acompaña.
  const conNombreRe = nombre ? /\{nombre\}/gi : /\s*,?\s*\{nombre\}/gi;
  return texto
    .replace(conNombreRe, nombre || '')
    .replace(/\{negocio\}/gi, negocio || '')
    .replace(/\s+([,.!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

// ── tú → usted (solo frases fijas del asistente) ──
// Se aplica al texto que escribe el bot. Lista cerrada y con límites de
// palabra para no tocar nombres de servicios o de personas.
const A_USTED = [
  [/¿Con quién deseas atenderte\?/g, '¿Con quién desea atenderse?'],
  [/según quién te atienda/g, 'según quién le atienda'],
  [/\bte atenderá\b/g, 'le atenderá'],
  [/\bTe atenderá\b/g, 'Le atenderá'],
  [/\bte responderá\b/g, 'le responderá'],
  [/\bte ayuda\b/g, 'le ayuda'],
  [/\bte ayudo\b/g, 'le ayudo'],
  [/\bte asignará\b/g, 'le asignará'],
  [/\bte gustaría\b/g, 'le gustaría'],
  [/\bTe gustaría\b/g, 'Le gustaría'],
  [/\bte la pasa\b/g, 'se la pasa'],
  [/\bdeseas\b/g, 'desea'],
  [/\bquieres\b/g, 'quiere'],
  [/\bpuedes\b/g, 'puede'],
  [/\bElegiste\b/g, 'Eligió'],
  [/\bPuedes\b/g, 'Puede'],
  [/\bQuieres\b/g, 'Quiere'],
  [/\bagregas\b/g, 'agrega'],
  [/\bagendas\b/g, 'agenda'],
  [/\btienes\b/g, 'tiene'],
  [/\bTienes\b/g, 'Tiene'],
  [/\bprefieras\b/g, 'prefiera'],
  [/\belijas\b/g, 'elija'],
  [/\bEscribe\b/g, 'Escriba'],
  [/\bEscríbeme\b/g, 'Escríbame'],
  [/\bescríbeme\b/g, 'escríbame'],
  [/\bte interese\b/g, 'le interese'],
  [/\bte paso\b/g, 'le paso'],
  [/\bbuscas\b/g, 'busca'],
  [/\bescribe\b/g, 'escriba'],
  [/\bToca\b/g, 'Toque'],
  [/\btoca\b/g, 'toque'],
  [/\bElige\b/g, 'Elija'],
  [/\belige\b/g, 'elija'],
  [/\bConfirma\b/g, 'Confirme'],
  [/\bReprogramemos tu\b/g, 'Reprogramemos su'],
  [/\btu\b/g, 'su'],
  [/\bTu\b/g, 'Su'],
  [/\btus\b/g, 'sus'],
  [/\bTus\b/g, 'Sus'],
  [/\bcontigo\b/g, 'con usted'],
];

export function aUsted(texto) {
  if (!texto) return texto;
  return A_USTED.reduce((t, [re, rep]) => t.replace(re, rep), String(texto));
}

const EMOJI = /(\p{Extended_Pictographic}|\p{Regional_Indicator})(️|‍(\p{Extended_Pictographic}))*/gu;
export function quitarEmojis(texto) {
  if (!texto) return texto;
  return String(texto)
    .replace(EMOJI, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[ \t]+/gm, '')
    .trim();
}

/**
 * "Voz" del asistente para un negocio: frases de cada momento y el
 * post-proceso (usted / sin emojis) del mensaje final.
 */
export function crearVoz(rawPersonalidad, { negocio = '', hora = 12 } = {}) {
  const p = normalizarPersonalidad(rawPersonalidad);
  const t = TONOS[p.tono];
  const usaEmojis = p.emojis === null ? t.emojis : p.emojis;
  const usted = t.trato === 'usted';

  const frase = (s) => {
    let out = s;
    if (usted) out = aUsted(out);
    if (!usaEmojis) out = quitarEmojis(out);
    return out;
  };

  return {
    tono: p.tono,
    usted,
    usaEmojis,
    config: p,
    /** Primera línea de la bienvenida (saludo propio si existe). */
    bienvenida(nombre) {
      if (p.saludo) return frase(rellenar(p.saludo, { nombre, negocio }));
      return frase(`${t.saludo({ nombre, hora })} ${t.presentacion({ negocio })}`);
    },
    /** Saludo corto (sin presentación) para mensajes con citas. */
    saludo(nombre) {
      if (p.saludo) return frase(rellenar(p.saludo, { nombre, negocio }));
      return frase(`${t.saludo({ nombre, hora })} ${t.presentacion({ negocio })}`);
    },
    ayuda: () => frase(t.ayuda),
    gracias: () => frase(t.gracias),
    noEntendi: () => frase(t.noEntendi),
    anuncio(nombre) {
      if (p.saludo) return frase(rellenar(p.saludo, { nombre, negocio }));
      return frase(`${t.saludo({ nombre, hora })} ${t.anuncio({ negocio })}`);
    },
    preguntaInfo: () => frase(t.preguntaInfo),
    humano: () => frase(t.humano),
    /**
     * Día cerrado / feriado: "Hoy no estamos atendiendo 🙏 Volvemos mañana."
     * `vuelve` = "mañana" / "el lunes". El motivo (Feriado, Vacaciones...) no se le dice al cliente.
     * `ya` = día con horario especial que ya terminó: "Por hoy ya no estamos atendiendo".
     */
    cerrado: ({ vuelve = '', ya = false } = {}) => frase((ya ? t.cerradoYa : t.cerrado)({ vuelve })),
    cerradoPregunta: () => frase(t.cerradoPregunta),
    /** Mensaje que no se entendió (sin repetir el saludo). */
    noEntiendo: () => frase(t.noEntiendo),
    /** "Hola" repetido al rato: saludo corto, sin presentación. */
    holaDeNuevo: () => frase(t.holaDeNuevo),
    /** Tras varios mensajes no entendidos: ofrecer pasar con una persona. */
    ofrecerPersona: () => frase(t.ofrecerPersona),
    /** Respuesta a "gracias", "ok"... */
    deNada: () => frase(t.deNada),
    sinEquipo: () => frase(t.sinEquipo),
    /** Audios, videos y documentos que el bot todavía no puede leer. */
    archivos: () => frase(t.archivos),
    /** Anticipos por QR: pedir, comprobante, recibido, avisado, confirmado, rechazado, vencido. */
    anticipo(clave, datos = {}) {
      const f = t.anticipo[clave];
      return f ? frase(typeof f === 'function' ? f(datos) : f) : '';
    },
    despedida: () => (p.despedida ? frase(rellenar(p.despedida, { nombre: '', negocio })) : ''),
    /** Post-proceso de TODO lo que envía el bot. */
    texto: (s) => (typeof s === 'string' ? frase(s) : s),
    titulo: (s) => (typeof s === 'string' && !usaEmojis ? quitarEmojis(s) : s),
  };
}

/** Aplica la voz a una respuesta del motor ({ replyText, interactive, preMessages }). */
export function aplicarVoz(resultado, voz) {
  if (!resultado || !voz) return resultado;
  const inter = (i) => {
    if (!i) return i;
    const out = JSON.parse(JSON.stringify(i));
    if (out.body?.text) out.body.text = voz.texto(out.body.text);
    for (const b of out.action?.buttons || []) if (b.reply?.title) b.reply.title = voz.titulo(b.reply.title);
    for (const sec of out.action?.sections || []) {
      for (const r of sec.rows || []) {
        if (r.title) r.title = voz.titulo(r.title);
        if (r.description) r.description = voz.usted ? voz.titulo(aUsted(r.description)) : voz.titulo(r.description);
      }
    }
    return out;
  };
  return {
    ...resultado,
    replyText: voz.texto(resultado.replyText),
    interactive: inter(resultado.interactive),
    preMessages: (resultado.preMessages || []).map((pm) => ({ ...pm, interactive: inter(pm.interactive) })),
  };
}
