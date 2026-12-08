import { useMemo, useState } from 'react';
import { Modal, Button, Field, Input, Select, Textarea } from '../../shared/ui';
import { useBusinessTerms } from '../../shared/businessProfiles/useBusinessProfile';
import {
  branchOptions, stockOf, toInt, todayLocal, money, suggestedCharge, daysBetween, fmtDays, avgDaysPerUnit,
} from './inventoryModel';
import { deliverSupply } from './inventoryApi';

const fmtDate = (ymd) => {
  const [y, m, d] = String(ymd || '').split('-');
  return d ? `${d}/${m}/${y.slice(2)}` : '—';
};

/**
 * Entregar un insumo a un profesional. Descuenta el stock de la sucursal y,
 * si el negocio cobra los insumos, deja el monto para descontarlo de sus
 * comisiones. Muestra cuánto le duró la entrega anterior del mismo producto.
 */
export default function DeliveryModal({
  negocioId, products = [], professionals = [], branches = [], initialBranch = null, initialProductId = '',
  chargeEnabled = false, uid, onClose, onToast,
}) {
  const { t } = useBusinessTerms();
  const opts = useMemo(() => branchOptions(branches), [branches]);
  const multi = opts.length > 1;
  const [branchKey, setBranchKey] = useState(initialBranch && opts.some((b) => b.key === initialBranch) ? initialBranch : opts[0].key);
  const [professionalId, setProfessionalId] = useState('');
  const [productId, setProductId] = useState(initialProductId);
  const [qty, setQty] = useState('1');
  const [date, setDate] = useState(todayLocal());
  const [charge, setCharge] = useState(null); // null = usar el sugerido
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Insumos primero; después los de venta (a veces también se entregan).
  const sortedProducts = useMemo(() => {
    const rank = (p) => (p.type === 'insumo' ? 0 : p.type === 'ambos' ? 1 : 2);
    return [...products].sort((a, b) => rank(a) - rank(b) || (a.name || '').localeCompare(b.name || '', 'es', { sensitivity: 'base' }));
  }, [products]);
  const sortedPros = useMemo(
    () => [...professionals].filter((p) => p?.id).sort((a, b) => (a.name || '').localeCompare(b.name || '', 'es', { sensitivity: 'base' })),
    [professionals],
  );

  const product = products.find((p) => p.id === productId) || null;
  const professional = sortedPros.find((p) => p.id === professionalId) || null;
  const n = Math.max(0, toInt(qty));
  const have = product ? stockOf(product, branchKey, branches) : 0;
  const suggested = product ? suggestedCharge(product, n) : 0;
  const chargeValue = charge === null ? suggested : charge;

  const stats = product && professional ? product.deliveryStats?.[professional.id] : null;
  const sinceLast = stats?.lastDate ? daysBetween(stats.lastDate, date) : null;
  const avg = avgDaysPerUnit(stats);

  const handleSave = async () => {
    if (busy) return;
    setError('');
    if (!professional) { setError(`Elige a qué ${t('professional').toLowerCase()} se le entrega.`); return; }
    if (!product) { setError('Elige el producto.'); return; }
    if (n <= 0) { setError('Ingresa una cantidad mayor a 0.'); return; }
    if (n > have) { setError(`Solo hay ${have} unidades${multi ? ' en esta sucursal' : ''}.`); return; }
    setBusy(true);
    try {
      const r = await deliverSupply(negocioId, {
        productId: product.id, branchKey, qty: n, professional: { id: professional.id, name: professional.name },
        date, chargeAmount: chargeEnabled ? Number(chargeValue) || 0 : 0, reason, branches, uid,
      });
      const prev = r?.previous;
      onToast?.(prev?.days !== null && prev?.days !== undefined
        ? `Entrega registrada. La anterior le duró ${fmtDays(prev.days)}.`
        : 'Entrega registrada.');
      onClose();
    } catch (err) {
      console.error('[inventario] entrega:', err);
      setError(err.message || 'No se pudo registrar la entrega.');
      setBusy(false);
    }
  };

  return (
    <Modal
      onClose={onClose}
      size="md"
      title={`Entregar a ${t('professional').toLowerCase()}`}
      description="Se descuenta del stock al guardar."
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} fullWidth className="sm:w-auto">Cancelar</Button>
          <Button onClick={handleSave} disabled={busy} fullWidth className="sm:w-auto">{busy ? 'Guardando…' : 'Registrar entrega'}</Button>
        </>
      )}
    >
      <div className="space-y-4">
        <Field label={t('professional')} required>
          <Select value={professionalId} onChange={(e) => { setProfessionalId(e.target.value); setError(''); }}>
            <option value="">Elegir…</option>
            {sortedPros.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>

        <Field label="Producto" required>
          <Select value={productId} onChange={(e) => { setProductId(e.target.value); setCharge(null); setError(''); }}>
            <option value="">Elegir…</option>
            {sortedProducts.map((p) => (
              <option key={p.id} value={p.id}>{p.name} · {stockOf(p, branchKey, branches)} uds</option>
            ))}
          </Select>
        </Field>

        <div className={`grid grid-cols-2 gap-3 ${multi ? 'sm:grid-cols-3' : ''}`}>
          <Field label="Cantidad" required>
            <Input type="number" inputMode="numeric" min="1" value={qty} onChange={(e) => { setQty(e.target.value); setCharge(null); setError(''); }} className="nx-num" />
          </Field>
          <Field label="Fecha" required>
            <Input type="date" value={date} max={todayLocal()} onChange={(e) => setDate(e.target.value || todayLocal())} className="nx-num" />
          </Field>
          {multi && (
            <Field label="Sucursal" className="col-span-2 sm:col-span-1">
              <Select value={branchKey} onChange={(e) => setBranchKey(e.target.value)}>
                {opts.map((b) => <option key={b.key} value={b.key}>{b.name}</option>)}
              </Select>
            </Field>
          )}
        </div>

        {stats?.lastDate && (
          <div className="rounded-xl border border-nexus-border bg-nexus-background p-3 text-sm text-nexus-text-secondary">
            <p>
              Última entrega: <span className="nx-num font-semibold text-nexus-text">{fmtDate(stats.lastDate)}</span>
              {' '}({toInt(stats.lastQty, 1)} {toInt(stats.lastQty, 1) === 1 ? 'unidad' : 'unidades'})
              {sinceLast !== null && sinceLast >= 0 && <> · hace <span className="nx-num font-semibold text-nexus-text">{fmtDays(sinceLast)}</span></>}
            </p>
            {avg !== null && <p className="mt-1">En promedio le dura <span className="nx-num font-semibold text-nexus-text">{fmtDays(avg)}</span> por unidad.</p>}
          </div>
        )}

        {chargeEnabled && (
          <Field label="Monto a cobrar (Bs)" hint="Se le descuenta de sus comisiones al pagarlas. Deja 0 para no cobrar esta entrega.">
            <Input
              type="number"
              inputMode="decimal"
              min="0"
              step="0.5"
              value={chargeValue}
              onChange={(e) => setCharge(e.target.value === '' ? '' : Math.max(0, Number(e.target.value) || 0))}
              className="nx-num"
            />
          </Field>
        )}

        <Field label="Nota" hint="Opcional">
          <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={120} />
        </Field>

        {chargeEnabled && Number(chargeValue) > 0 && professional && (
          <p className="text-xs text-nexus-text-muted">{professional.name} verá en sus comisiones: «{product?.name || 'Producto'} — {money(chargeValue)}» como insumo descontado.</p>
        )}
        {error && <p role="alert" className="text-sm text-nexus-error-text">{error}</p>}
      </div>
    </Modal>
  );
}
