// mcpServer.js
//
// Servidor MCP mínimo (JSON-RPC 2.0 sobre HTTP, sin estado) para el conector
// personalizado de Claude. Sin dependencias: responde siempre JSON, que es una
// de las dos formas válidas de "Streamable HTTP".
//
// Herramientas:
//   opciones_registro           → valores permitidos del formulario (sin escribir nada)
//   validar_solicitud_registro  → valida y muestra cómo quedaría (sin escribir nada)
//   crear_solicitud_registro    → guarda una solicitud PENDIENTE en solicitudesRegistro
//
// Igual que el formulario público: no crea negocios ni usuarios. La solicitud
// se aprueba a mano en Super Admin → Solicitudes.

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
export const SERVER_INFO = { name: 'nexus-registro', title: 'Nexus · Solicitudes de registro', version: '1.0.0' };

const INSTRUCTIONS = [
  'Crea solicitudes de registro de negocios en Nexus, iguales a las del formulario público (nexusbo.vercel.app/registro).',
  'Flujo: 1) opciones_registro para ver valores permitidos; 2) armar los datos con lo que dio el usuario, sin inventar lo que falta (preguntar);',
  '3) validar_solicitud_registro y mostrar al usuario el resumen; 4) solo después de que el usuario confirme, crear_solicitud_registro.',
  'La solicitud queda pendiente; el negocio se crea al aprobarla en Super Admin.',
].join(' ');

const DIA = { type: 'string', enum: ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'] };
const HORA = { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', description: 'HH:MM (24 h)' };

const DATA_SCHEMA = {
  type: 'object',
  description: 'Mismos campos que envía public/registro.html. Los tempId son identificadores internos libres (ej. "b1", "t1", "p1").',
  properties: {
    negocio: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        businessType: { type: 'string', description: 'Clave de opciones_registro.tiposDeNegocio (ej. "barberia")' },
        ownerName: { type: 'string' },
        phone: { type: 'string', description: 'Solo se guardan los dígitos' },
        city: { type: 'string' },
        ownerEmail: { type: 'string', description: 'Correo con el que el dueño entrará al Admin' },
      },
      required: ['name', 'businessType', 'ownerName', 'phone', 'city', 'ownerEmail'],
    },
    heroConfig: {
      type: 'object',
      properties: {
        slogan: { type: 'string' },
        logo: { type: 'string', description: 'Solo URLs de res.cloudinary.com; si no, se ignora' },
        cover: { type: 'string', description: 'Solo URLs de res.cloudinary.com; si no, se ignora' },
      },
    },
    businessSettings: {
      type: 'object',
      properties: {
        schedule: {
          type: 'array',
          description: 'Un elemento por día. Días que falten quedan abiertos 09:00–19:00.',
          items: { type: 'object', properties: { day: DIA, status: { type: 'string', enum: ['Disponible', 'Cerrado'] }, start: HORA, end: HORA }, required: ['day', 'status'] },
        },
        minAdvanceMinutes: { type: 'number', description: 'Anticipación mínima para reservar, en minutos' },
        paymentMethods: { type: 'array', items: { type: 'string' } },
      },
    },
    sucursales: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          tempId: { type: 'string' }, name: { type: 'string' }, address: { type: 'string' }, phone: { type: 'string' },
          schedule: { type: 'string', description: 'Texto libre, ej. "Lunes a Sábado, 09:00 - 19:00"' },
          mapsUrl: { type: 'string', description: 'Enlace https de Google Maps' },
        },
        required: ['tempId', 'name', 'address'],
      },
    },
    servicios: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          tempId: { type: 'string' }, name: { type: 'string' },
          price: { type: 'number', description: 'Bs. Con priceVariable es el precio "Desde"' },
          priceVariable: { type: 'boolean', description: 'true cuando el precio es «desde»' }, featured: { type: 'boolean' },
          categoria: { type: 'string', description: 'Solo salón de belleza: nombre de la categoría (ej. "Cortes", "Uñas"). Las categorías se crean en el orden en que aparecen. Máx. 20, hasta 30 caracteres. En otros tipos se ignora.' },
          duration: { type: 'number', description: 'Minutos, entero de 5 a 480 (ej. 10, 35, 210, 240)' },
          availableDays: { type: 'array', items: DIA },
        },
        required: ['tempId', 'name', 'price', 'duration', 'availableDays'],
      },
    },
    profesionales: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          tempId: { type: 'string' }, firstName: { type: 'string' }, lastName: { type: 'string', description: 'Opcional' },
          branch: { type: 'string', description: 'Nombre EXACTO de una de las sucursales' },
          active: { type: 'boolean' },
          services: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                serviceId: { type: 'string', description: 'tempId del servicio' },
                customPrice: { type: ['number', 'null'], description: 'Precio propio del profesional; null = precio del servicio' },
                commissionEnabled: { type: 'boolean' },
                type: { type: 'string', enum: ['%', 'Bs'] },
                value: { type: 'number', description: 'Comisión (40 por defecto)' },
              },
              required: ['serviceId'],
            },
          },
          availability: {
            type: 'array',
            description: 'Un elemento por día. Días que falten quedan disponibles 09:00–19:00.',
            items: { type: 'object', properties: { day: DIA, status: { type: 'string', enum: ['Disponible', 'Descanso'] }, start: HORA, end: HORA }, required: ['day', 'status'] },
          },
        },
        required: ['tempId', 'firstName', 'branch', 'services'],
      },
    },
  },
  required: ['negocio', 'businessSettings', 'sucursales', 'servicios', 'profesionales'],
};

export const TOOLS = [
  {
    name: 'opciones_registro',
    title: 'Opciones del formulario de registro',
    description: 'Devuelve los tipos de negocio, días, duraciones, métodos de pago por defecto y límites que acepta el formulario de registro de Nexus. No escribe nada.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'validar_solicitud_registro',
    title: 'Validar solicitud de registro',
    description: 'Valida los datos con las mismas reglas del formulario público y devuelve los errores y el resumen de cómo quedaría la solicitud. No escribe nada. Úsala antes de crear y muestra el resumen al usuario.',
    inputSchema: { type: 'object', properties: { data: DATA_SCHEMA }, required: ['data'] },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'crear_solicitud_registro',
    title: 'Crear solicitud de registro',
    description: 'Guarda una solicitud de registro PENDIENTE en Nexus (la misma que deja el formulario público). No crea el negocio: se aprueba en Super Admin → Solicitudes. Llamar solo después de que el usuario confirme el resumen de validar_solicitud_registro.',
    inputSchema: { type: 'object', properties: { data: DATA_SCHEMA }, required: ['data'] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
];

/** Resumen legible de una solicitud ya normalizada por sanitizeRegistro. */
export function resumenSolicitud(data) {
  const n = data.negocio;
  const horario = data.businessSettings.schedule
    .map((d) => `${d.day}: ${d.status === 'Cerrado' ? 'cerrado' : `${d.start}–${d.end}`}`).join(' · ');
  const nombreSvc = Object.fromEntries(data.servicios.map((s) => [s.tempId, s.name]));
  return [
    `Negocio: ${n.name} (${n.businessType}) — ${n.city}`,
    `Propietario: ${n.ownerName} · Tel. ${n.phone} · ${n.ownerEmail}`,
    data.heroConfig.slogan ? `Eslogan: ${data.heroConfig.slogan}` : null,
    `Horario: ${horario}`,
    `Anticipación mínima: ${data.businessSettings.minAdvanceMinutes} min · Pagos: ${data.businessSettings.paymentMethods.join(', ')}`,
    `Sucursales (${data.sucursales.length}):`,
    ...data.sucursales.map((s) => `  - ${s.name}: ${s.address}${s.phone ? ` · ${s.phone}` : ''}`),
    `Servicios (${data.servicios.length}):`,
    ...lineasServicios(data.servicios),
    `Profesionales (${data.profesionales.length}):`,
    ...data.profesionales.map((p) => `  - ${`${p.firstName} ${p.lastName || ""}`.trim()}${p.active ? '' : ' (inactivo)'} · ${p.branch} · ${p.services.map((a) => nombreSvc[a.serviceId] + (a.customPrice !== null ? ` (Bs ${a.customPrice})` : '')).join(', ')}`),
  ].filter(Boolean).join('\n');
}

function lineasServicios(servicios) {
  const linea = (s, sangria) => `${sangria}- ${s.name}: ${s.priceVariable ? 'desde ' : ''}Bs ${s.price} · ${s.duration} min · ${s.availableDays.length === 7 ? 'todos los días' : s.availableDays.join(', ')}`;
  const cats = [];
  for (const s of servicios) if (s.categoria && !cats.includes(s.categoria)) cats.push(s.categoria);
  if (!cats.length) return servicios.map((s) => linea(s, '  '));
  const sinCat = servicios.filter((s) => !s.categoria);
  return [
    ...cats.flatMap((c) => [`  ${c}:`, ...servicios.filter((s) => s.categoria === c).map((s) => linea(s, '    '))]),
    ...(sinCat.length ? ['  Otros (sin categoría):', ...sinCat.map((s) => linea(s, '    '))] : []),
  ];
}

const textResult = (text, extra = {}) => ({ content: [{ type: 'text', text }], ...extra });

/**
 * Crea el despachador JSON-RPC.
 * deps: { sanitizeRegistro, saveSolicitud, RegistroError, opciones, logger }
 */
export function createMcpServer(deps) {
  const { sanitizeRegistro, saveSolicitud, RegistroError, opciones, logger = console } = deps;

  async function callTool(name, args = {}) {
    if (name === 'opciones_registro') {
      return textResult(JSON.stringify(opciones, null, 2));
    }
    if (name === 'validar_solicitud_registro') {
      const { data, errors } = sanitizeRegistro(args.data);
      if (errors.length) return textResult(`La solicitud tiene errores:\n- ${errors.join('\n- ')}`, { isError: true });
      return textResult(`Válida. Así quedaría:\n\n${resumenSolicitud(data)}`);
    }
    if (name === 'crear_solicitud_registro') {
      try {
        const { id } = await saveSolicitud(args.data, { ip: 'conector-claude', userAgent: 'Claude (conector MCP)' });
        const { data } = sanitizeRegistro(args.data);
        logger.info?.(`[mcp] Solicitud creada por el conector: ${id}`);
        return textResult(`Solicitud creada (ID ${id}), pendiente de aprobación en Super Admin → Solicitudes.\n\n${resumenSolicitud(data)}`);
      } catch (err) {
        if (err instanceof RegistroError) {
          const lista = err.errors?.length ? err.errors : [err.message];
          return textResult(`No se creó la solicitud:\n- ${lista.join('\n- ')}`, { isError: true });
        }
        logger.error?.('[mcp] Error creando solicitud:', err.message);
        return textResult('No se pudo guardar la solicitud por un error del servidor. No quedó nada guardado.', { isError: true });
      }
    }
    return null;
  }

  async function handleMessage(msg) {
    const isRequest = msg && msg.jsonrpc === '2.0' && typeof msg.method === 'string';
    if (!isRequest) {
      // Respuestas del cliente o basura: nada que contestar.
      if (msg && (msg.result !== undefined || msg.error !== undefined)) return null;
      return { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Invalid Request' } };
    }
    const hasId = msg.id !== undefined && msg.id !== null;
    if (!hasId) return null; // notificación (ej. notifications/initialized)

    const ok = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
    const fail = (code, message) => ({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
    const params = msg.params && typeof msg.params === 'object' ? msg.params : {};

    switch (msg.method) {
      case 'initialize': {
        const pedido = params.protocolVersion;
        return ok({
          protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(pedido) ? pedido : SUPPORTED_PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: TOOLS });
      case 'tools/call': {
        const result = await callTool(params.name, params.arguments || {});
        return result ? ok(result) : fail(-32602, `Herramienta desconocida: ${params.name}`);
      }
      default:
        return fail(-32601, `Método no soportado: ${msg.method}`);
    }
  }

  /** Procesa el cuerpo de un POST. Devuelve null si no hay nada que responder (→ 202). */
  async function handleBody(body) {
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map(handleMessage))).filter(Boolean);
      return out.length ? out : null;
    }
    if (!body || typeof body !== 'object') return { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } };
    return handleMessage(body);
  }

  return { handleBody, handleMessage };
}
