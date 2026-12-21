// metasApi.js — Metas y bonos (backend en Railway).
//   getMyMeta()            el profesional: su meta, avance y bonos por cobrar
//   getTeamMetas(fresh)    el admin: avance del equipo y bonos por pagar
//   payBono({...})         el admin paga un bono
// El negocio y el profesional salen del token; nunca se mandan.
// Todas devuelven { ok, error?, data? }.

import { sessionHeaders } from '../session/sessionStore';

const BASE_URL = 'https://gallyflow-production.up.railway.app/api';

async function request(method, path, { body, query } = {}) {
  const qs = query ? `?${new URLSearchParams(query)}` : '';
  try {
    const res = await fetch(`${BASE_URL}${path}${qs}`, {
      method,
      headers: await sessionHeaders(),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (!res.ok) return { ok: false, error: data?.error || 'No se pudo completar la operación.', code: data?.code };
    return { ok: true, data };
  } catch {
    return { ok: false, error: 'Sin conexión. Revisa tu internet e inténtalo de nuevo.' };
  }
}

export const getMyMeta = () => request('GET', '/staff/meta');
export const getTeamMetas = (fresh = false) => request('GET', '/metas/equipo', fresh ? { query: { fresh: '1' } } : {});
/** changes: [{ professionalId, kind: 'nueva' | 'cambio' }] */
export const avisarMetas = (changes) => request('POST', '/metas/avisos', { body: { changes } });
export const payBono = ({ bonoId, method, branchId = null }) =>
  request('POST', `/metas/bonos/${encodeURIComponent(bonoId)}/pay`, { body: { method, branchId } });
