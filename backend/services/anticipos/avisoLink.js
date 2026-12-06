// avisoLink.js — Mensaje que arma el link público al tocar "Ya pagué: enviar comprobante"
// (src/client/DepositStep.jsx): "Hola, soy X. Pagué el anticipo de Bs 50 de mi cita
// del ... Te envío el comprobante."
//
// Lo usan la cola de WhatsApp (espera el comprobante antes de responder) y el
// asistente (responde pidiendo el comprobante si no llegó).

const AVISO = /pagu[eé]\s+el\s+anticipo\b[\s\S]*comprobante/i;

export const esAvisoDeAnticipo = (texto) => AVISO.test(String(texto || ''));

/** Cuánto se espera la foto/PDF del comprobante tras ese mensaje. ASSISTANT_RECEIPT_WAIT_MS=0 lo desactiva. */
export function receiptWaitMs() {
  const crudo = process.env.ASSISTANT_RECEIPT_WAIT_MS;
  const v = Number(crudo);
  return crudo !== undefined && crudo !== '' && Number.isFinite(v) && v >= 0 ? v : 60 * 1000;
}

const soloDigitos = (v) => String(v || '').replace(/[^0-9]/g, '');

/**
 * Mismo teléfono aunque uno venga con código de país o con espacios:
 * "59178143747" (WhatsApp) y "+591 7814 3747" (escrito en el link) coinciden.
 * Se comparan los últimos 8 dígitos, igual que clientRecord.js.
 */
export function mismoTelefono(a, b) {
  const da = soloDigitos(a);
  const dbb = soloDigitos(b);
  if (!da || !dbb) return false;
  if (da === dbb) return true;
  return da.length >= 8 && dbb.length >= 8 && da.slice(-8) === dbb.slice(-8);
}
