// services/providers/oneSignalProvider.js
//
// Único archivo que sabe cómo hablar con la REST API de OneSignal.

import { resolveDevice } from '../../config/onesignal.js';
import { PUBLIC_APP_URL } from '../../config/app.js';

/**
 * @param {string} oneSignalId - Subscription ID del dispositivo destino.
 * @param {{ titulo: string, cuerpo: string }} mensaje
 */
export async function send(oneSignalId, mensaje, url, extra = {}) {
  // "staff:<id>" = dispositivo de la app Nexus Staff (otra app de OneSignal).
  const { config: oneSignalConfig, id } = resolveDevice(oneSignalId);
  if (!oneSignalConfig.restApiKey) {
    throw new Error('[oneSignalProvider] Falta la REST API key de OneSignal para este dispositivo.');
  }
  const body = {
    app_id: oneSignalConfig.appId,
    include_subscription_ids: [id],
    headings: { en: mensaje.titulo },
    contents: { en: mensaje.cuerpo },
    // Logo de Nexus: ícono de la notificación y silueta blanca en la barra de Android.
    chrome_web_icon: `${PUBLIC_APP_URL}/icon-256.png`,
    firefox_icon: `${PUBLIC_APP_URL}/icon-256.png`,
    chrome_web_badge: `${PUBLIC_APP_URL}/badge-96-v2.png`,
  };

  if (url) {
    body.url = url;
  }
  // Datos para la app (ej. { nx: 'cita', citaId }): permiten quitar el aviso
  // de la bandeja cuando la cita ya se vio en la agenda.
  if (extra.data && typeof extra.data === 'object') {
    body.data = extra.data;
  }

  const response = await fetch(`${oneSignalConfig.apiUrl}?c=push`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Key ${oneSignalConfig.restApiKey}`,
    },
    body: JSON.stringify(body),
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(`[oneSignalProvider] OneSignal respondió ${response.status}: ${JSON.stringify(data.errors || data)}`);
  }

  if (!data.id) {
    throw new Error(`[oneSignalProvider] OneSignal no despachó el mensaje: ${JSON.stringify(data.errors || 'sin detalle')}`);
  }

  return data;
}