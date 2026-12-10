// PuntoEquilibrio.jsx — Analítica: cuánto hay que vender este mes para cubrir
// los gastos fijos (los que se repiten cada mes, más Alquiler, Sueldos y
// Servicios). Meta = gastos fijos ÷ lo que queda de cada venta después de
// comisiones y costo de los productos vendidos. Lo calcula el backend
// (/api/finanzas/equilibrio). Siempre es el mes en curso, no sigue al selector.

import { useEffect, useState } from 'react';
import { Card, Badge, Button } from '../../shared/ui';
import { bs } from './finanzasFormat';
import { getEquilibrio } from './finanzasApi';

export default function PuntoEquilibrio({ financeToken = null, onFinanceExpired, onOpenFinanzas }) {
  const [data, setData] = useState(null);
  const [hidden, setHidden] = useState(false);
  const [showCalc, setShowCalc] = useState(false);
  const [error, setError] = useState(null);
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    let vivo = true;
    setError(null);
    getEquilibrio(financeToken).then((r) => {
      if (!vivo) return;
      if (r.status === 401) { onFinanceExpired?.(); return; }
      if (r.status === 403 || r.status === 404) { setHidden(true); return; } // sin permiso o plan sin Finanzas: no se muestra
      if (!r.ok) { setError(r.data?.error || (r.status ? `Error ${r.status}` : 'Sin conexión con el servidor')); return; }
      setData(r.data);
    });
    return () => { vivo = false; };
  }, [financeToken, onFinanceExpired, intento]);

  if (hidden) return null;

  const mes = data?.label ? data.label.charAt(0).toUpperCase() + data.label.slice(1) : '';
  const header = (badge) => (
    <div className="mb-1 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h3 className="text-base font-semibold text-nexus-text">Punto de equilibrio{mes ? ` · ${mes}` : ''}</h3>
        <p className="text-sm text-nexus-text-secondary">Cuánto vender en el mes para no perder.</p>
      </div>
      {badge}
    </div>
  );

  if (error && !data) {
    return (
      <Card>
        {header(null)}
        <p className="mt-2 text-sm text-nexus-text-secondary">No se pudo calcular ahora ({error}).</p>
        <Button variant="secondary" size="sm" className="mt-3" onClick={() => setIntento((n) => n + 1)}>Reintentar</Button>
      </Card>
    );
  }

  if (!data) {
    return <Card>{header(null)}<div className="mt-3 h-16 animate-pulse rounded-lg bg-nexus-surface-hover" /></Card>;
  }

  if (!(data.fijos > 0)) {
    return (
      <Card>
        {header(null)}
        <p className="mt-2 text-sm text-nexus-text-secondary">Registra tus gastos fijos (alquiler, sueldos…) para calcularlo.</p>
        {onOpenFinanzas && <Button variant="secondary" size="sm" className="mt-3" onClick={onOpenFinanzas}>Ir a Gastos</Button>}
      </Card>
    );
  }

  const { vendido, meta, fijos, ratio, cubierto, daysLeft, comisiones = 0, costoVendido = 0 } = data;
  const sinMargen = meta === null;
  const escala = Math.max(meta ? meta * 1.2 : 0, vendido, 1);
  const fillW = Math.min(100, (vendido / escala) * 100);
  const markL = meta ? Math.min(100, (meta / escala) * 100) : null;
  const falta = meta ? Math.max(0, meta - vendido) : 0;
  const per100 = ratio !== null ? (ratio * 100).toFixed(2).replace('.', ',') : null;
  const usoMesPasado = !!data.usaMesPasado;
  const queda = Math.round((vendido - comisiones - costoVendido) * 100) / 100;

  let estado;
  if (sinMargen) {
    estado = ratio === null
      ? <p className="text-sm text-nexus-text-secondary">Todavía no hay ventas este mes para calcularlo.</p>
      : <p className="text-sm font-semibold text-nexus-error-text">Con este margen no alcanzas a cubrir los fijos.</p>;
  } else if (cubierto) {
    estado = <p className="text-sm font-semibold text-nexus-success-text">Gastos fijos cubiertos.</p>;
  } else {
    estado = <p className="text-sm text-nexus-text">Faltan <b className="nx-num">{bs(falta)}</b>.</p>;
  }

  const badge = cubierto
    ? <Badge tone="success">Cubierto</Badge>
    : <Badge>{daysLeft > 0 ? `Quedan ${daysLeft} ${daysLeft === 1 ? 'día' : 'días'}` : 'Último día'}</Badge>;

  return (
    <Card>
      {header(badge)}
      <div className="mt-3 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-nexus-text-secondary">Vendido</p>
          <p className="nx-num text-3xl font-bold text-nexus-text">{bs(vendido)}</p>
        </div>
        <div className="text-right">
          <p className="text-xs font-medium text-nexus-text-secondary">Meta del mes</p>
          <p className="nx-num text-3xl font-bold text-nexus-text-muted">{meta ? bs(meta) : '—'}</p>
          <p className="text-xs text-nexus-text-secondary">Gastos fijos {bs(fijos)}</p>
        </div>
      </div>
      <div
        className="relative mt-3 h-3 rounded-full bg-nexus-surface-hover"
        role="img"
        aria-label={meta ? `Vendido ${bs(vendido)} de una meta de ${bs(meta)}` : `Vendido ${bs(vendido)}`}
      >
        <div className={`h-full rounded-full ${cubierto ? 'bg-nexus-success' : 'bg-nexus-primary'}`} style={{ width: `${fillW}%` }} />
        {markL !== null && <div className="absolute -top-1 h-5 w-0.5 rounded bg-nexus-text" style={{ left: `calc(${markL}% - 1px)` }} aria-hidden="true" />}
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        {estado}
        {ratio !== null && (
          <button type="button" className="text-sm font-medium text-nexus-text underline underline-offset-2 cursor-pointer" onClick={() => setShowCalc(!showCalc)} aria-expanded={showCalc}>
            {showCalc ? 'Ocultar' : '¿Cómo se calcula?'}
          </button>
        )}
      </div>
      {showCalc && ratio !== null && (
        <div className="mt-3 flex max-w-md flex-col gap-1.5 rounded-lg border border-nexus-border bg-nexus-background p-3 text-sm">
          {!usoMesPasado && (
            <>
              <div className="flex justify-between gap-3"><span className="text-nexus-text-secondary">Vendido</span><span className="nx-num font-semibold text-nexus-text">{bs(vendido)}</span></div>
              <div className="flex justify-between gap-3"><span className="text-nexus-text-secondary">− Comisiones</span><span className="nx-num font-semibold text-nexus-text">{bs(comisiones)}</span></div>
              {costoVendido > 0 && <div className="flex justify-between gap-3"><span className="text-nexus-text-secondary">− Costo de productos vendidos</span><span className="nx-num font-semibold text-nexus-text">{bs(costoVendido)}</span></div>}
              <div className="flex justify-between gap-3 border-b border-nexus-border pb-1.5"><span className="text-nexus-text-secondary">= Te queda para gastos fijos</span><span className="nx-num font-semibold text-nexus-text">{bs(queda)}</span></div>
            </>
          )}
          <div className="flex justify-between gap-3"><span className="text-nexus-text-secondary">De cada Bs 100 vendidos quedan</span><span className="nx-num font-semibold text-nexus-text">Bs {per100}</span></div>
          <div className="flex justify-between gap-3"><span className="text-nexus-text-secondary">Gastos fijos del mes</span><span className="nx-num font-semibold text-nexus-text">{bs(fijos)}</span></div>
          {meta && (
            <div className="flex justify-between gap-3 border-t border-nexus-border pt-1.5"><span className="font-semibold text-nexus-text">Meta ({bs(fijos)} ÷ {ratio.toFixed(3).replace('.', ',')})</span><span className="nx-num font-semibold text-nexus-text">{bs(meta)}</span></div>
          )}
          {usoMesPasado && <p className="text-xs text-nexus-text-muted">Todavía hay pocos datos este mes: usa el margen del mes pasado.</p>}
        </div>
      )}
    </Card>
  );
}
