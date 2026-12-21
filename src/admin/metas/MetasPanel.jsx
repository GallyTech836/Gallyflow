// MetasPanel.jsx — Metas y bonos en la pestaña Comisiones del Admin
// (capacidad `metasBonos`).
//
//  - La barra de cada profesional va en su tarjeta de Comisiones (MetaInline);
//    arriba queda un panel corto con «Configurar» y bonos de periodos anteriores.
//  - «Configurar metas»: meta por profesional o para todo el equipo. Se guarda
//    en profesionales/{id}.meta (el profesional la ve en su app).
//  - «Pagar bono»: lo registra el backend (en efectivo sale de la caja).
//
// Lecturas: el avance lo calcula el backend con una sola consulta para todo el
// equipo y lo guarda 2 min. Se pide al abrir la pestaña, al guardar y al pagar.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { doc, writeBatch } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { Button, Modal, Field, Input, Select, ChoiceChips, Badge } from '../../shared/ui';
import CommissionPayModal from '../cash/CommissionPayModal';
import { getTeamMetas, payBono, avisarMetas } from '../../shared/metas/metasApi';
import { normalizeMeta, formatMetaValue } from '../../shared/metas/metaModel';

const bs = (n) => `Bs ${Number(n || 0).toLocaleString('es-BO', { maximumFractionDigits: 2 })}`;
const TODOS = '__todos__';
const VACIA = { enabled: true, type: 'clientes', period: 'mes', target: '', bonus: '', serviceIds: [] };

function formDe(meta) {
  const m = normalizeMeta(meta);
  return m ? { ...m, target: String(m.target), bonus: String(m.bonus || '') } : { ...VACIA };
}

/**
 * Avance del equipo (GET /metas/equipo). Lo usa AdminApp para mostrar la
 * barra de cada profesional en su tarjeta de Comisiones y el panel de arriba.
 * -> { data, error, byPro: Map(proId -> item), reload(fresh) }
 */
export function useTeamMetas(enabled) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const reload = useCallback(async (fresh = false) => {
    const r = await getTeamMetas(fresh);
    if (r.ok) { setData(r.data); setError(''); } else setError(r.error);
  }, []);
  useEffect(() => { if (enabled) reload(); }, [enabled, reload]);
  const byPro = useMemo(() => new Map((data?.items || []).map((it) => [it.professionalId, it])), [data]);
  return { data, error, byPro, reload };
}

/** "Corte, Barba" si la meta cuenta solo algunos servicios; null si cuentan todos. */
export function serviciosQueCuentan(meta, services = []) {
  const ids = meta?.serviceIds || [];
  if (!ids.length) return null;
  const nombres = ids.map((id) => services.find((s) => String(s.id) === String(id))?.name).filter(Boolean);
  return nombres.length ? nombres.join(', ') : `${ids.length} servicios`;
}

/** Barra de la meta dentro de la tarjeta del profesional: "4 / 250 servicios". */
export function MetaInline({ item, onPay, services = [] }) {
  if (!item) return <span className="text-xs text-nexus-text-muted">Sin meta</span>;
  const cumplida = item.progress.met;
  const { meta, progress } = item;
  const actual = meta.type === 'monto' ? formatMetaValue(meta, progress.value) : progress.value;
  const solo = serviciosQueCuentan(meta, services);
  return (
    <span className="block min-w-[10rem] space-y-1.5">
      <span className="flex items-baseline justify-between gap-2 text-xs">
        <span className="truncate text-nexus-text-secondary"><span className="nx-num font-semibold text-nexus-text">{actual}</span> / {formatMetaValue(meta, meta.target)}{solo ? ` · solo ${solo}` : ''}</span>
        <span className={`nx-num shrink-0 font-bold ${cumplida ? 'text-nexus-success-text' : 'text-nexus-text-secondary'}`}>
          {cumplida ? '✓' : `${item.progress.pct}%`}
        </span>
      </span>
      <span className="block h-2 overflow-hidden rounded-full bg-nexus-primary-soft">
        <span className={`block h-full rounded-full ${cumplida ? 'bg-nexus-success' : 'bg-nexus-primary'}`} style={{ width: `${item.progress.pct}%` }} />
      </span>
      {cumplida && item.bonus && !item.bonus.paid && (
        <Button size="sm" fullWidth onClick={() => onPay?.({ ...item.bonus, branch: item.branch })}>Pagar bono {bs(item.bonus.amount)}</Button>
      )}
      {cumplida && item.bonus?.paid && <Badge tone="success">Bono pagado</Badge>}
    </span>
  );
}

/**
 * Panel corto de arriba: título, total por pagar, «Configurar» y bonos de
 * periodos anteriores. La barra de cada profesional va en su tarjeta (MetaInline).
 * `pagando` / `setPagando`: bono que se está pagando (lo abre también MetaInline).
 */
export default function MetasPanel({ negocioId, team, professionals = [], services = [], branches = [], paymentMethods = [], onToast, pagando, setPagando }) {
  const [configOpen, setConfigOpen] = useState(false);
  const activos = useMemo(() => professionals.filter((p) => p && p.active !== false), [professionals]);
  const { data, error, reload } = team;

  const items = data?.items || [];
  const idsActuales = new Set(items.map((i) => i.bonus?.id).filter(Boolean));
  const anteriores = (data?.pendingBonuses || []).filter((b) => !idsActuales.has(b.id));

  return (
    <div className="rounded-2xl border border-nexus-border bg-nexus-surface px-4 py-3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <span className="block text-sm font-bold text-nexus-text">Metas y bonos</span>
          <span className="block truncate text-xs text-nexus-text-muted">
            {error || (!data ? 'Cargando…' : items.length === 0 ? 'Sin metas todavía' : data.pendingBonusesTotal > 0 ? `Por pagar: ${bs(data.pendingBonusesTotal)}` : `${items.length} con meta`)}
          </span>
        </div>
        <Button size="sm" variant="secondary" onClick={() => setConfigOpen(true)}>Configurar</Button>
      </div>

      {anteriores.length > 0 && (
        <ul className="mt-3 space-y-2 border-t border-nexus-border pt-3">
          {anteriores.map((b) => (
            <li key={b.id} className="flex items-center justify-between gap-3 text-sm">
              <span className="min-w-0 truncate text-nexus-text">{b.professionalName} · {b.periodLabel}</span>
              <Button size="sm" onClick={() => setPagando({ ...b, branch: activos.find((p) => p.id === b.professionalId)?.branch || '' })}>
                Pagar {bs(b.amount)}
              </Button>
            </li>
          ))}
        </ul>
      )}

      {configOpen && (
        <MetaConfigModal
          professionals={activos}
          services={services}
          onClose={() => setConfigOpen(false)}
          onSave={async (ids, meta) => {
            // Aviso a cada profesional: meta nueva, o cambiada (solo si cambió algo).
            const nueva = normalizeMeta(meta);
            const changes = nueva ? ids.map((id) => {
              const antes = normalizeMeta(activos.find((p) => p.id === id)?.meta);
              if (!antes) return { professionalId: id, kind: 'nueva' };
              return JSON.stringify(antes) === JSON.stringify(nueva) ? null : { professionalId: id, kind: 'cambio' };
            }).filter(Boolean) : [];
            const batch = writeBatch(db);
            ids.forEach((id) => batch.update(doc(db, 'negocios', negocioId, 'profesionales', id), { meta }));
            await batch.commit();
            if (changes.length) avisarMetas(changes);
            onToast?.(meta.enabled ? 'Meta guardada' : 'Meta quitada');
            setConfigOpen(false);
            reload(true);
          }}
        />
      )}

      {pagando && (
        <CommissionPayModal
          title="Pagar bono"
          amountLabel="Bono"
          professional={{ id: pagando.professionalId, name: pagando.professionalName }}
          amount={pagando.amount}
          periodLabel={`Meta ${pagando.periodLabel}`}
          paymentMethods={paymentMethods}
          onPay={(method) => payBono({ bonoId: pagando.id, method, branchId: branches.find((b) => b?.name === pagando.branch)?.id || null })}
          onClose={() => { setPagando(null); reload(true); }}
        />
      )}
    </div>
  );
}

function MetaConfigModal({ professionals, services, onClose, onSave }) {
  const [quien, setQuien] = useState(professionals.length === 1 ? professionals[0].id : TODOS);
  const inicial = quien === TODOS ? (professionals.find((p) => normalizeMeta(p.meta))?.meta) : professionals.find((p) => p.id === quien)?.meta;
  const [form, setForm] = useState(() => formDe(inicial));
  const [algunos, setAlgunos] = useState(() => (formDe(inicial).serviceIds || []).length > 0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const cambiarQuien = (id) => {
    setQuien(id);
    const m = id === TODOS ? null : professionals.find((p) => p.id === id)?.meta;
    const f = formDe(m);
    setForm(f);
    setAlgunos((f.serviceIds || []).length > 0);
    setError('');
  };

  const conMeta = professionals.filter((p) => normalizeMeta(p.meta)).length;
  const yaTiene = quien !== TODOS && normalizeMeta(professionals.find((p) => p.id === quien)?.meta);

  async function guardar(activar = true) {
    if (busy) return;
    setError('');
    const ids = quien === TODOS ? professionals.map((p) => p.id) : [quien];
    if (!ids.length) return setError('No hay profesionales activos.');
    let meta;
    if (!activar) {
      meta = { enabled: false };
    } else {
      meta = normalizeMeta({ ...form, serviceIds: algunos ? form.serviceIds : [] });
      if (!meta) return setError(form.type === 'monto' ? 'Escribe la meta en Bs.' : 'Escribe la meta.');
      if (algunos && meta.serviceIds.length === 0) return setError('Elige al menos un servicio.');
    }
    setBusy(true);
    try {
      await onSave(ids, meta);
    } catch (err) {
      setError(`No se pudo guardar: ${err.message}`);
      setBusy(false);
    }
  }

  const unidad = form.type === 'monto' ? 'Bs' : form.type;

  return (
    <Modal
      open
      onClose={onClose}
      title="Meta y bono"
      size="md"
      footer={(
        <>
          {yaTiene && <Button variant="secondary" onClick={() => guardar(false)} disabled={busy}>Quitar meta</Button>}
          <Button variant="secondary" onClick={onClose}>Cancelar</Button>
          <Button onClick={() => guardar(true)} disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</Button>
        </>
      )}
    >
      <div className="space-y-4">
        <Field label="Para quién">
          <Select value={quien} onChange={(e) => cambiarQuien(e.target.value)}>
            {professionals.length > 1 && <option value={TODOS}>Todo el equipo ({professionals.length})</option>}
            {professionals.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        {quien === TODOS && conMeta > 0 && (
          <p className="-mt-2 text-xs text-nexus-warning-text">Reemplaza las {conMeta} metas actuales.</p>
        )}

        <Field label="Qué se mide" hint={form.type === 'clientes' ? 'Corte + Barba cuenta 1' : form.type === 'servicios' ? 'Corte + Barba cuenta 2' : undefined}>
          <ChoiceChips
            value={form.type}
            onChange={(v) => set('type', v)}
            options={[{ value: 'clientes', label: 'Clientes' }, { value: 'servicios', label: 'Servicios' }, { value: 'monto', label: 'Monto (Bs)' }]}
          />
        </Field>

        <Field label="Periodo">
          <ChoiceChips value={form.period} onChange={(v) => set('period', v)} options={[{ value: 'semana', label: 'Semanal' }, { value: 'mes', label: 'Mensual' }]} />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label={`Meta (${unidad})`}>
            <Input type="number" inputMode="decimal" min="1" value={form.target} onChange={(e) => set('target', e.target.value)} placeholder={form.type === 'monto' ? '5000' : '200'} />
          </Field>
          <Field label="Bono (Bs)">
            <Input type="number" inputMode="decimal" min="0" value={form.bonus} onChange={(e) => set('bonus', e.target.value)} placeholder="100" />
          </Field>
        </div>

        <Field label="Cuentan">
          <ChoiceChips value={algunos ? 'algunos' : 'todos'} onChange={(v) => setAlgunos(v === 'algunos')} options={[{ value: 'todos', label: 'Todos' }, { value: 'algunos', label: 'Solo algunos' }]} />
        </Field>
        {algunos && (
          <div className="max-h-48 space-y-1 overflow-y-auto rounded-xl border border-nexus-border p-2">
            {services.map((s) => {
              const checked = (form.serviceIds || []).includes(String(s.id));
              return (
                <label key={s.id} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm hover:bg-nexus-surface-hover">
                  <input
                    type="checkbox"
                    className="h-4 w-4 shrink-0 accent-nexus-primary"
                    checked={checked}
                    onChange={(e) => set('serviceIds', e.target.checked
                      ? [...(form.serviceIds || []), String(s.id)]
                      : (form.serviceIds || []).filter((x) => x !== String(s.id)))}
                  />
                  <span className="text-nexus-text">{s.name}</span>
                </label>
              );
            })}
          </div>
        )}

        {error && <p className="text-sm text-nexus-error-text">{error}</p>}
      </div>
    </Modal>
  );
}
