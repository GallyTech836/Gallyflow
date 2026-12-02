// graph.js — URL base de la Graph API de Meta (sin Firebase, para poder
// usarla en módulos que se prueban sin mocks).
//
// v20.0 venció el 24/09/2026 (Meta la redirigía sola a la más antigua vigente).
// Se puede cambiar sin tocar código con WHATSAPP_GRAPH_VERSION en Railway.
export const GRAPH_VERSION = process.env.WHATSAPP_GRAPH_VERSION || 'v26.0';
export const GRAPH_URL = `https://graph.facebook.com/${GRAPH_VERSION}`;
