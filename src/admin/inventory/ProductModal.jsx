import { useMemo, useState } from 'react';
import { Modal, Button, Field, Input, Select, Textarea, ImageUploader } from '../../shared/ui';
import { PRODUCT_TYPES, COMMISSION_TYPES, branchOptions, toInt } from './inventoryModel';
import { saveProduct } from './inventoryApi';

const EMPTY_COMMISSION = { enabled: false, type: '%', value: '', overrides: {} };
const EMPTY = { name: '', category: '', sku: '', type: 'venta', description: '', price: '', cost: '', minStock: 5, image: '', commission: EMPTY_COMMISSION };

/** Alta / edición de producto. El stock solo se carga en el alta; después se usa "Ajustar stock". */
export default function ProductModal({ negocioId, product = null, categories = [], branches = [], professionals = [], uid, onDelete = null, onClose, onToast }) {
  const isEdit = !!product;
  const [form, setForm] = useState(() => (product ? {
    ...EMPTY,
    ...product,
    price: product.price ?? '',
    cost: product.cost ?? '',
    minStock: product.minStock ?? 0,
    commission: { ...EMPTY_COMMISSION, ...(product.commission || {}), overrides: { ...(product.commission?.overrides || {}) } },
  } : EMPTY));
  const [showOverrides, setShowOverrides] = useState(() => Object.keys(product?.commission?.overrides || {}).length > 0);
  const opts = useMemo(() => branchOptions(branches), [branches]);
  const [initialStock, setInitialStock] = useState(() => Object.fromEntries(opts.map((b) => [b.key, ''])));
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');

  const set = (k, v) => { setError(''); setForm((f) => ({ ...f, [k]: v })); };
  const setCommission = (patch) => { setError(''); setForm((f) => ({ ...f, commission: { ...f.commission, ...patch } })); };
  const setOverride = (proId, patch) => {
    setError('');
    setForm((f) => {
      const prev = f.commission.overrides?.[proId] || { type: f.commission.type, value: '' };
      const next = { ...prev, ...patch };
      // Valor vacío = usa la general (cleanCommission no lo guarda).
      const overrides = { ...(f.commission.overrides || {}), [proId]: next };
      return { ...f, commission: { ...f.commission, overrides } };
    });
  };
  const sortedPros = useMemo(
    () => [...professionals].filter((p) => p?.id).sort((a, b) => (a.name || '').localeCompare(b.name || '', 'es', { sensitivity: 'base' })),
    [professionals],
  );
  const commission = form.commission || EMPTY_COMMISSION;
  const sellable = form.type !== 'insumo';
  const overrideCount = Object.values(commission.overrides || {}).filter((o) => o && o.value !== '' && o.value !== null && o.value !== undefined).length;

  const handleSave = async () => {
    if (!form.name.trim()) { setError('Escribe el nombre del producto.'); return; }
    if (form.type !== 'insumo' && !(Number(form.price) > 0)) { setError('Ingresa el precio de venta.'); return; }
    const withCommission = sellable && commission.enabled;
    if (withCommission && !(Number(commission.value) >= 0 && commission.value !== '')) { setError('Ingresa el valor de la comisión.'); return; }
    if (withCommission && commission.type === '%' && Number(commission.value) > 100) { setError('La comisión no puede pasar de 100%.'); return; }
    // Un insumo interno no se vende: sin comisión.
    const toSave = { ...form, commission: withCommission ? commission : { ...commission, enabled: false } };
    try {
      await saveProduct(negocioId, product?.id || null, toSave, { initialStock, branches, uid });
      onToast?.(isEdit ? 'Producto actualizado.' : 'Producto registrado.');
      onClose();
    } catch (err) {
      console.error('[inventario] guardar producto:', err);
      setError(err.message || 'No se pudo guardar el producto.');
    }
  };

  return (
    <Modal
      onClose={onClose}
      size="lg"
      title={isEdit ? 'Editar producto' : 'Nuevo producto'}
      description={isEdit ? 'El stock se cambia con "Ajustar stock" para que quede registrado.' : 'Datos del producto y stock inicial.'}
      footer={(
        <>
          {isEdit && onDelete && (
            <Button variant="danger-soft" onClick={onDelete} fullWidth className="sm:mr-auto sm:w-auto">Eliminar</Button>
          )}
          <Button variant="secondary" onClick={onClose} fullWidth className="sm:w-auto">Cancelar</Button>
          <Button onClick={handleSave} disabled={uploading} fullWidth className="sm:w-auto">{isEdit ? 'Guardar cambios' : 'Guardar producto'}</Button>
        </>
      )}
    >
      <div className="space-y-4">
        <ImageUploader
          label="Foto del producto"
          value={form.image}
          onChange={(url) => set('image', url)}
          onUploadingChange={setUploading}
          maxSize={800}
        />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Nombre" required>
            <Input value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="Ej. Cera mate fuerte" maxLength={120} />
          </Field>
          <Field label="Categoría" hint="Elige una o escribe una nueva.">
            <Input list="nx-product-categories" value={form.category} onChange={(e) => set('category', e.target.value)} placeholder="Ej. Fijación" maxLength={60} />
            <datalist id="nx-product-categories">
              {categories.map((c) => <option key={c} value={c} />)}
            </datalist>
          </Field>
          <Field label="Tipo">
            <Select value={form.type} onChange={(e) => set('type', e.target.value)}>
              {PRODUCT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </Select>
          </Field>
          <Field label="SKU / código" hint="Opcional">
            <Input value={form.sku} onChange={(e) => set('sku', e.target.value)} placeholder="Ej. FIJ-001" maxLength={40} className="nx-num" />
          </Field>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <Field label="Precio venta (Bs)" required={form.type !== 'insumo'}>
            <Input type="number" inputMode="decimal" min="0" step="0.5" value={form.price} onChange={(e) => set('price', e.target.value)} className="nx-num" />
          </Field>
          <Field label="Costo (Bs)" hint="Opcional">
            <Input type="number" inputMode="decimal" min="0" step="0.5" value={form.cost} onChange={(e) => set('cost', e.target.value)} className="nx-num" />
          </Field>
          <Field label="Stock mínimo" hint="Aviso de bajo stock">
            <Input type="number" inputMode="numeric" min="0" value={form.minStock} onChange={(e) => set('minStock', e.target.value)} className="nx-num" />
          </Field>
        </div>

        {!isEdit && (
          <div className="rounded-xl border border-nexus-border bg-nexus-background p-3">
            <p className="mb-2 text-xs font-medium text-nexus-text-secondary">
              Stock inicial{opts.length > 1 ? ' por sucursal' : ''}
            </p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {opts.map((b) => (
                <Field key={b.key} label={opts.length > 1 ? b.name : 'Unidades'}>
                  <Input
                    type="number"
                    inputMode="numeric"
                    min="0"
                    value={initialStock[b.key]}
                    onChange={(e) => setInitialStock((s) => ({ ...s, [b.key]: e.target.value === '' ? '' : Math.max(0, toInt(e.target.value)) }))}
                    placeholder="0"
                    className="nx-num"
                  />
                </Field>
              ))}
            </div>
          </div>
        )}

        {sellable && (
          <div className="space-y-3 rounded-xl border border-nexus-border bg-nexus-background p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-nexus-text">Comisión por venta</p>
                <p className="text-xs text-nexus-text-muted">Para quien lo vende. Se elige en «Vendido por» al registrar la venta.</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={!!commission.enabled}
                aria-label="Comisión por venta"
                onClick={() => setCommission({ enabled: !commission.enabled })}
                className={`relative h-6 w-11 shrink-0 cursor-pointer overflow-hidden rounded-full transition-colors ${commission.enabled ? 'bg-nexus-primary' : 'bg-nexus-border'}`}
              >
                <span className={`absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform duration-200 ${commission.enabled ? 'translate-x-5' : 'translate-x-0'}`} />
              </button>
            </div>

            {commission.enabled && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Tipo">
                    <Select value={commission.type} onChange={(e) => setCommission({ type: e.target.value })}>
                      {COMMISSION_TYPES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                    </Select>
                  </Field>
                  <Field label={commission.type === '%' ? 'Porcentaje' : 'Bs por unidad'} required>
                    <Input type="number" inputMode="decimal" min="0" step="0.5" value={commission.value} onChange={(e) => setCommission({ value: e.target.value })} className="nx-num" />
                  </Field>
                </div>

                {sortedPros.length > 0 && (
                  <div>
                    <button
                      type="button"
                      onClick={() => setShowOverrides((v) => !v)}
                      className="text-sm font-medium text-nexus-primary hover:underline cursor-pointer"
                    >
                      {showOverrides ? 'Ocultar' : 'Comisión distinta por profesional'}{overrideCount > 0 ? ` (${overrideCount})` : ''}
                    </button>
                    {showOverrides && (
                      <div className="mt-2 space-y-2">
                        <p className="text-xs text-nexus-text-muted">Vacío = usa la comisión general. Pon 0 para que alguien no cobre comisión.</p>
                        {sortedPros.map((p) => {
                          const o = commission.overrides?.[p.id];
                          return (
                            <div key={p.id} className="grid grid-cols-12 items-center gap-2">
                              <span className="col-span-12 truncate text-sm text-nexus-text sm:col-span-5">{p.name}</span>
                              <Select
                                aria-label={`Tipo de comisión de ${p.name}`}
                                value={o?.type || commission.type}
                                onChange={(e) => setOverride(p.id, { type: e.target.value })}
                                className="col-span-6 sm:col-span-3"
                              >
                                {COMMISSION_TYPES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                              </Select>
                              <Input
                                aria-label={`Comisión de ${p.name}`}
                                type="number"
                                inputMode="decimal"
                                min="0"
                                step="0.5"
                                placeholder={String(commission.value || '')}
                                value={o?.value ?? ''}
                                onChange={(e) => setOverride(p.id, { value: e.target.value })}
                                className="nx-num col-span-6 sm:col-span-4"
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        <Field label="Descripción" hint="Opcional">
          <Textarea rows={2} value={form.description} onChange={(e) => set('description', e.target.value)} maxLength={500} />
        </Field>

        {error && <p role="alert" className="text-sm text-nexus-error-text">{error}</p>}
      </div>
    </Modal>
  );
}
