// metricas.routes.js — Recibe los conteos de lecturas que mandan las apps
// (src/firebase/firestoreMedido.js) y cada 5 min escribe el top en los logs:
//   [lecturas-app] 5 min: 840 | admin:clientes@negocioX 300, staff:vivo:citas@negocioY 90, ...
// No toca Firestore. Se apaga con MEDIDOR_LECTURAS_APP=false (responde 410 y
// las apps dejan de enviar).
import express from 'express';
import { logger } from '../utils/logger.js';

const router = express.Router();
const EVERY_MS = 5 * 60 * 1000;
const MAX_ETIQUETAS = 400;

let counts = new Map();
let total = 0;
let envios = 0;

const apagado = () => String(process.env.MEDIDOR_LECTURAS_APP || '').toLowerCase() === 'false';

router.post('/metricas/lecturas-app', express.text({ type: '*/*', limit: '16kb' }), (req, res) => {
  if (apagado()) return res.status(410).end();
  try {
    const data = JSON.parse(typeof req.body === 'string' ? req.body : '{}');
    const items = data && typeof data.items === 'object' ? data.items : {};
    let n = 0;
    for (const [k, v] of Object.entries(items).slice(0, 80)) {
      const val = Math.min(Math.max(Math.floor(Number(v) || 0), 0), 100000);
      if (!val) continue;
      const key = String(k).slice(0, 120);
      if (!counts.has(key) && counts.size >= MAX_ETIQUETAS) continue;
      counts.set(key, (counts.get(key) || 0) + val);
      n += val;
    }
    total += n;
    envios += 1;
  } catch { /* cuerpo inválido: se ignora */ }
  res.status(204).end();
});

if (!apagado()) {
  setInterval(() => {
    if (!total) return;
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => `${k} ${v}`).join(', ');
    logger.info(`[lecturas-app] 5 min: ${total} (${envios} envíos) | ${top}`);
    // Total por negocio (todas las apps y colecciones juntas).
    const porNegocio = new Map();
    for (const [k, v] of counts) {
      const neg = k.includes('@') ? k.split('@').pop() : '(sin negocio)';
      porNegocio.set(neg, (porNegocio.get(neg) || 0) + v);
    }
    const negTop = [...porNegocio.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => `${k} ${v}`).join(', ');
    logger.info(`[lecturas-app] por negocio: ${negTop}`);
    counts = new Map();
    total = 0;
    envios = 0;
  }, EVERY_MS).unref?.();
}

export default router;
