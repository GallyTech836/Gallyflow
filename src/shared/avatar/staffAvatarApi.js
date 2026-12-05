// staffAvatarApi.js — el profesional cambia su propia foto desde su app.
// La imagen se sube a Cloudinary desde el navegador y el backend solo
// guarda la URL en negocios/{id}/profesionales/{uid}.avatar.

import { BASE_URL } from '../notifications/notificationApi';
import { sessionHeaders } from '../session/sessionStore';
import { uploadImage } from '../cloudinary/uploadImage';

export async function uploadMyAvatar(file) {
  const url = await uploadImage(file, { maxSize: 600 });
  const res = await fetch(`${BASE_URL}/staff/me/avatar`, {
    method: 'POST',
    headers: await sessionHeaders({}, { requireToken: true }),
    body: JSON.stringify({ url }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'No se pudo guardar la foto.');
  }
  return url;
}
