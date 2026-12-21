// MetaProgressCard.jsx — Tarjeta de la meta del periodo (app del profesional).
// Recibe la respuesta de GET /staff/meta ({ meta, period, progress, bonus }).

import { formatMetaValue, fechaCortaMeta } from './metaModel';

const bs = (n) => `Bs ${Number(n || 0).toLocaleString('es-BO', { maximumFractionDigits: 2 })}`;

function textoFalta(period) {
  if (!period) return '';
  if (period.daysLeft === 0) return 'último día';
  return period.daysLeft === 1 ? '1 día' : `${period.daysLeft} días`;
}

export default function MetaProgressCard({ data, services = [] }) {
  const { meta, period, progress, bonus } = data || {};
  if (!meta || !progress) return null;
  const cumplida = progress.met;
  const pagado = bonus?.paid === true;

  return (
    <div className={`rounded-2xl border p-4 ${cumplida ? 'border-nexus-success/40 bg-nexus-success-bg' : 'border-nexus-border bg-nexus-surface'}`}>
      <span className="block text-xs font-bold uppercase tracking-wide text-nexus-text-muted">
        Meta · {period?.label}{meta.untilDate ? ` · hasta ${fechaCortaMeta(meta.untilDate)}` : ''}
      </span>
      {meta.serviceIds?.length > 0 && (
        <span className="block truncate text-xs text-nexus-text-muted">
          Solo {meta.serviceIds.map((id) => services.find((s) => String(s.id) === String(id))?.name).filter(Boolean).join(', ') || 'algunos servicios'}
        </span>
      )}
      <span className="mt-1 block text-lg font-bold text-nexus-text">
        <span className="nx-num">{meta.type === 'monto' ? bs(progress.value) : progress.value}</span>
        <span className="text-nexus-text-muted"> / </span>
        <span className="nx-num">{formatMetaValue(meta, meta.target)}</span>
      </span>

      <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-nexus-primary-soft" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.pct}>
        <div className={`h-full rounded-full transition-all ${cumplida ? 'bg-nexus-success' : 'bg-nexus-primary'}`} style={{ width: `${progress.pct}%` }} />
      </div>

      <div className="mt-2.5 flex items-center justify-between gap-3 text-xs">
        <span className={`rounded-full px-2 py-0.5 font-bold ${cumplida ? 'bg-nexus-surface text-nexus-success-text' : 'bg-nexus-primary-soft text-nexus-text-secondary'}`}>
          {cumplida ? '✓ Cumplida' : `${progress.pct}%`}
        </span>
        {meta.bonus > 0 && <span className="font-semibold text-nexus-text-secondary">Bono: <span className="nx-num">{bs(bonus?.amount ?? meta.bonus)}</span></span>}
      </div>

      <p className={`mt-2 text-xs ${cumplida ? 'text-nexus-success-text' : 'text-nexus-text-secondary'}`}>
        {!cumplida && `Faltan ${formatMetaValue(meta, progress.remaining)} · ${textoFalta(period)}`}
        {cumplida && meta.bonus > 0 && (pagado ? 'Bono cobrado' : 'Bono por cobrar')}
        {cumplida && !(meta.bonus > 0) && 'Meta cumplida'}
      </p>
    </div>
  );
}
