// receiptFile.js — Comprobante del anticipo que el cliente manda por WhatsApp
// (foto o PDF). Mismo camino que intakePhoto.js: se descarga (link de YCloud
// o id de media de Meta, whatsappMedia.js) y se sube a Cloudinary (preset sin
// firma). Si no se puede guardar, el aviso al dueño igual sale.

import { logger } from '../../utils/logger.js';
import { descargarMedia, puedeDescargarMedia } from './whatsappMedia.js';

const CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME || 'yr91yhlf';
const UPLOAD_PRESET = process.env.CLOUDINARY_UPLOAD_PRESET || 'Gallyflow';
const MAX_BYTES = 10 * 1024 * 1024;
const TIPOS = /^(image\/(jpeg|png|webp)|application\/pdf)$/;

export const esComprobante = (media) => /^(image\/|application\/pdf)/i.test(String(media?.mimeType || 'image/'));

/** -> { url, type, publicId, resourceType } o null si no se pudo guardar (nunca lanza). */
export async function guardarComprobante(media, { fetchImpl = fetch, auth = null } = {}) {
  if (!puedeDescargarMedia(media, auth)) return null;
  try {
    const { buf, tipo } = await descargarMedia(media, auth, { fetchImpl });
    if (!TIPOS.test(tipo)) throw new Error(`tipo ${tipo || '?'}`);
    if (buf.byteLength === 0 || buf.byteLength > MAX_BYTES) throw new Error('tamaño');
    const form = new FormData();
    form.append('file', new Blob([buf], { type: tipo }), tipo === 'application/pdf' ? 'comprobante.pdf' : 'comprobante.jpg');
    form.append('upload_preset', UPLOAD_PRESET);
    const up = await fetchImpl(`https://api.cloudinary.com/v1_1/${CLOUD_NAME}/auto/upload`, { method: 'POST', body: form });
    const data = await up.json().catch(() => ({}));
    if (!up.ok || !data.secure_url) throw new Error(`cloudinary ${up.status}`);
    return {
      url: data.secure_url,
      type: tipo === 'application/pdf' ? 'pdf' : 'image',
      // Para borrarlo a los 30 días (receiptCleanup.js).
      publicId: data.public_id || null,
      resourceType: data.resource_type || null,
    };
  } catch (err) {
    logger.warn('[receiptFile] no se pudo guardar el comprobante:', err.message);
    return null;
  }
}
