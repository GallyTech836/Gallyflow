// MetasPanel.jsx — Metas y bonos en la pestaña Comisiones del Admin
// (capacidad `metasBonos`).
//
//  - Avance de cada profesional con meta y bonos ganados por pagar.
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
import Avatar from '../../shared/avatar/Avatar';
import CommissionPayModal from '../cash/CommissionPayModal';
import { getTeamMetas, payBono } from '../../shared/metas/metasApi';
import { normalizeMeta, formatMetaValue } from '../../shared/metas/metaModel';

const bs = (n) => `Bs ${Number(n || 0).toLocaleString('es-BO', { maximumFractionDigits: 2 })}`;
const TODOS = '__todos__';
const VACIA = { enabled: true, type: 'servicios', period: 'mes', target: '', bonus: '', serviceIds: [] };

function formDe(meta) {
  const m = normalizeMeta(meta);
  return m ? { ...m, target: String(m.target), bonus: String(m.bonus || '') } : { ...VACIA };
}

export default function MetasPanel({ negocioId, professionals = [], services = [], branches = [], paymentMethods = [], onToast }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [configOpen, setConfigOpen] = useState(false);
  const [pagando, setPagando] = useState(null); // bono

  const activos = useMemo(() => professionals.filter((p) => p && p.active !== false), [professionals]);

  const cargar = useCallback(async (fresh = false) => {
    const r = await getTeamMetas(fresh);
    if (r.ok) { setData(r.data); setError(''); } else setError(r.error);
  }, []);
  useEffect(() => { cargar(); }, [cargar]);

  const items = data?.items || [];
  const idsActuales = new Set(items.map((i) => i.bonus?.id).filter(Boolean));
  const anteriores = (data?.pendingBonuses || []).filter((b) => !idsActuales.has(b.id));

  return (
    <div className="rounded-2xl border border-nexus-border bg-nexus-surface p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-base font-bold text-nexus-text">Metas y bonos</h3>
          <p className="text-sm text-nexus-text-secondary">
            {data?.pendingBonusesTotal > 0 ? `Bonos por pagar: ${bs(data.pendingBonusesTotal)}` : 'Avance del periodo de cada profesional.'}
          </p>
        </div>
        <Button size="sm" variant="secondary" onClick={() => setConfigOpen(true)}>Configurar metas</Button>
      </div>

      {error && <p className="mt-3 text-sm text-nexus-error-text">{error}</p>}
      {!data && !error && <p className="mt-3 text-sm text-nexus-text-muted">Cargando…</p>}

      {data && items.length === 0 && (
        <p className="mt-3 text-sm text-nexus-text-muted">Ningún profesional tiene meta todavía. Toca «Configurar metas» para crear una.</p>
      )}

      {items.length > 0 && (
        <ul className="mt-3 divide-y divide-nexus-border">
          {items.map((it) => {
            const pro = activos.find((p) => p.id === it.professionalId);
            const cumplida = it.progress.met;
            return (
              <li key={it.professionalId} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                <span className="flex min-w-0 flex-1 basis-40 items-center gap-2.5">
                  <Avatar src={pro?.avatar} name={it.name} className="h-9 w-9 shrink-0 rounded-full border border-nexus-border object-cover" textClassName="text-xs" />
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-nexus-text">{it.name}</span>
                    <span className="block truncate text-xs text-nexus-text-muted">{it.progressText} · {it.period.label}</span>
                  </span>
                </span>
                <span className="order-3 basis-full sm:order-none sm:flex-1 sm:basis-48">
                  <span className="block h-2.5 overflow-hidden rounded-full bg-nexus-primary-soft">
                    <span className={`block h-full rounded-full ${cumplida ? 'bg-nexus-success' : 'bg-nexus-primary'}`} style={{ width: `${it.progress.pct}%` }} />
                  </span>
                </span>
                <span className="flex shrink-0 items-center justify-end gap-2 sm:w-40">
                  {cumplida && it.bonus && !it.bonus.paid && (
                    <Button size="sm" onClick={() => setPagando({ ...it.bonus, branch: it.branch })}>Pagar {bs(it.bonus.amount)}</Button>
                  )}
                  {cumplida && it.bonus?.paid && <Badge tone="success">Bono pagado</Badge>}
                  {cumplida && !it.bonus && <Badge tone="success">Cumplida</Badge>}
                  {!cumplida && <span className="nx-num text-sm font-bold text-nexus-text-secondary">{it.progress.pct}%</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {anteriores.length > 0 && (
        <div className="mt-4 border-t border-nexus-border pt-3">
          <p className="text-xs font-bold uppercase tracking-wide text-nexus-text-muted">Bonos de periodos anteriores</p>
          <ul className="mt-2 space-y-2">
            {anteriores.map((b) => (
              <li key={b.id} className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 truncate text-nexus-text">{b.professionalName} · meta {b.periodLabel}</span>
                <Button size="sm" onClick={() => setPagando({ ...b, branch: activos.find((p) => p.id === b.professionalId)?.branch || '' })}>
                  Pagar {bs(b.amount)}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {configOpen && (
        <MetaConfigModal
          professionals={activos}
          services={services}
          onClose={() => setConfigOpen(false)}
          onSave={async (ids, meta) => {
            const batch = writeBatch(db);
            ids.forEach((id) => batch.update(doc(db, 'negocios', negocioId, 'profesionales', id), { meta }));
            await batch.commit();
            onToast?.(meta.enabled ? 'Meta guardada' : 'Meta desactivada');
            setConfigOpen(false);
            cargar(true);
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
          onClose={() => { setPagando(null); cargar(true); }}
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
      if (!meta) return setError(form.type === 'monto' ? 'Escribe la meta en Bs.' : 'Escribe cuántos servicios son la meta.');
      if (algunos && meta.serviceIds.length === 0) return setError('Elige al menos un servicio, o deja «Todos».');
    }
    setBusy(true);
    try {
      await onSave(ids, meta);
    } catch (err) {
      setError(`No se pudo guardar: ${err.message}`);
      setBusy(false);
    }
  }

  const unidad = form.type === 'monto' ? 'Bs' : 'servicios';
  const vista = normalizeMeta({ ...form, serviceIds: [] });

  return (
    <Modal
      open
      onClose={onClose}
      title="Meta y bono"
      description="El profesional ve su avance en la app y el bono se suma a lo que cobra."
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
          <p className="-mt-2 text-xs text-nexus-warning-text">Reemplaza la meta de los {conMeta} que ya tienen una.</p>
        )}

        <Field label="Qué se mide">
          <ChoiceChips
            value={form.type}
            onChange={(v) => set('type', v)}
            options={[{ value: 'servicios', label: 'Cantidad de servicios' }, { value: 'monto', label: 'Monto vendido (Bs)' }]}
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

        <Field label="Servicios que cuentan">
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

        {vista && (
          <p className="rounded-xl bg-nexus-primary-soft px-3 py-2.5 text-sm text-nexus-text-secondary">
            {form.period === 'mes' ? 'Cada mes' : 'Cada semana'}, al llegar a <b className="text-nexus-text">{formatMetaValue(vista, vista.target)}</b>
            {vista.bonus > 0 ? <> gana un bono de <b className="text-nexus-text">{bs(vista.bonus)}</b>.</> : ' se marca como cumplida (sin bono).'}
          </p>
        )}

        {error && <p className="text-sm text-nexus-error-text">{error}</p>}
      </div>
    </Modal>
  );
}
