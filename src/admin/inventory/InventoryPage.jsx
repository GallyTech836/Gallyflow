import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Plus, Search, Pencil, TrendingUp, CheckCircle2, Ban,
  ShoppingCart, UserCheck, ChevronDown, ChevronRight, RefreshCw, Truck,
} from 'lucide-react';
import {
  Button, IconButton, Input, Select, Badge, EmptyState, ResponsiveTable, LoadingState, Modal, useConfirm,
} from '../../shared/ui';
import { useBusinessTerms } from '../../shared/businessProfiles/useBusinessProfile';
import { useBusinessSettings } from '../../shared/businessSettings/useBusinessSettings';
import { saveBusinessSettings } from '../../shared/businessSettings/businessSettingsService';
import { cloudinaryThumb } from '../../shared/cloudinary/uploadImage';
import {
  branchOptions, stockOf, stockStatus, STOCK_STATUS, SALE_STATUS, MOVEMENT_LABELS,
  currentMonth, salesSummary, money, avgDaysPerUnit, fmtDays, chargeRemaining, todayLocal, isSellable,
} from './inventoryModel';
import { deleteProduct, markSalePaid, voidSale, waiveDeliveryCharge } from './inventoryApi';
import { useProducts, useSales, useMovements, useDeliveries } from './useInventory';
import ProductModal from './ProductModal';
import StockModal from './StockModal';
import SaleModal from './SaleModal';
import PurchaseModal from './PurchaseModal';
import DeliveryModal from './DeliveryModal';

// Inventario en una sola pantalla: tarjetas de resumen, productos con
// acciones rápidas (vender, entregar, reabastecer), resumen de ventas del
// mes, entregas a profesionales y movimientos recientes. Los listados
// completos (ventas del mes, todas las entregas, todos los movimientos) se
// abren en una ventana.

const RECENT_MOVEMENTS = 15;
// Productos y movimientos: mismo alto máximo; con más filas, la lista se desliza.
const LIST_SCROLL = 'max-h-[26rem] overflow-y-auto';
const RECENT_DURATIONS = 5;

const fmtDate = (ymd) => {
  const [y, m, d] = String(ymd || '').split('-');
  return d ? `${d}/${m}/${y.slice(2)}` : '—';
};
const fmtTs = (ts) => {
  const d = ts?.toDate ? ts.toDate() : null;
  if (!d) return '—';
  return `${d.getDate()}/${d.getMonth() + 1} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const tsDay = (ts) => {
  const d = ts?.toDate ? ts.toDate() : null;
  return d ? todayLocal(d) : null;
};
const monthLabel = (ym) => {
  const [y, m] = String(ym || '').split('-').map(Number);
  if (!y || !m) return '';
  const s = new Date(y, m - 1, 1).toLocaleDateString('es-BO', { month: 'long', year: 'numeric' });
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** Tarjeta de resumen: título con ícono, acción opcional y cifra principal. */
// Mismo estilo que el Panel general y Finanzas: tarjetas rounded-xl con
// etiqueta chica, cifra y listas con divisores (sin cuadros dentro de cuadros).
const CARD = 'min-w-0 rounded-xl border border-nexus-border bg-nexus-surface shadow-sm';

function Kpi({ label, value, detail, tone }) {
  return (
    <div className={`${CARD} p-3.5 sm:p-4`}>
      <p className="text-xs font-medium text-nexus-text-secondary">{label}</p>
      <p className="nx-num mt-1 truncate text-xl font-bold text-nexus-text sm:text-2xl">{value}</p>
      {detail && <p className={`mt-1 truncate text-xs ${tone === 'danger' ? 'font-semibold text-nexus-error-text' : 'text-nexus-text-muted'}`}>{detail}</p>}
    </div>
  );
}

function Card({ title, right, children, className = '' }) {
  return (
    <div className={`${CARD} flex flex-col p-4 sm:p-5 ${className}`}>
      {(title || right) && (
        <div className="mb-3 flex items-center justify-between gap-3">
          {title && <h3 className="min-w-0 truncate text-base font-semibold text-nexus-text">{title}</h3>}
          {right && <div className="shrink-0">{right}</div>}
        </div>
      )}
      {children}
    </div>
  );
}

/** Acción de una fila de producto: ícono con color (el nombre sale al pasar el mouse). */
function RowAction({ icon: Icon, label, onClick, tone = 'neutral', disabled = false }) {
  const tones = {
    success: 'text-nexus-success-text hover:bg-nexus-success-bg',
    warning: 'text-nexus-warning-text hover:bg-nexus-warning-bg',
    neutral: 'text-nexus-text-secondary hover:bg-nexus-surface-hover hover:text-nexus-text',
  };
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-30 cursor-pointer ${tones[tone]}`}
    >
      <Icon size={17} aria-hidden="true" />
    </button>
  );
}

/** Botón "Nueva operación" con menú: Venta, Entrega y (con Finanzas) Compra. */
function NewOperationMenu({ items }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <span ref={ref} className="relative shrink-0">
      <Button size="sm" variant="secondary" icon={Plus} onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open}>
        <span className="hidden sm:inline">Nueva operación</span>
        <span className="sm:hidden">Nueva</span>
        <ChevronDown size={14} aria-hidden="true" />
      </Button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-40 mt-1.5 w-44 rounded-xl border border-nexus-border bg-nexus-surface p-1 shadow-[var(--nx-shadow-lg)]">
          {items.filter(Boolean).map(({ label, icon: Icon, onClick, disabled }) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              disabled={disabled}
              onClick={() => { setOpen(false); onClick(); }}
              className="flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm text-nexus-text hover:bg-nexus-surface-hover disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
            >
              <Icon size={15} className="text-nexus-text-secondary" aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

/** Lugar de la cabecera del admin donde van los botones de Inventario. */
function useHeaderSlot() {
  const [el, setEl] = useState(null);
  useEffect(() => { setEl(document.getElementById('nx-inventory-header-actions')); }, []);
  return el;
}

export default function InventoryPage({ negocioId, branches = [], clients = [], professionals = [], user, onToast, finanzas = false }) {
  const { t } = useBusinessTerms();
  const proLabel = t('professional').toLowerCase();
  const prosLabel = t('professionals');
  const { businessSettings } = useBusinessSettings(negocioId);
  const [confirm, confirmDialog] = useConfirm();
  const headerSlot = useHeaderSlot();
  const opts = useMemo(() => branchOptions(branches), [branches]);
  const multi = opts.length > 1;
  const [branchKey, setBranchKey] = useState('all');
  const scope = multi ? (opts.some((b) => b.key === branchKey) ? branchKey : 'all') : opts[0].key;

  // ── Datos (todo en una pantalla) ──
  const { products, loading: loadingProducts } = useProducts(negocioId);
  const [month, setMonth] = useState(currentMonth());
  const { sales, loading: loadingSales } = useSales(negocioId, month, true);
  const { movements, loading: loadingMov } = useMovements(negocioId, true);
  const { deliveries, loading: loadingDeliveries } = useDeliveries(negocioId, true);
  const chargeEnabled = !!businessSettings?.chargeSupplyDeliveries;
  const activePros = useMemo(() => professionals.filter((p) => p?.id && p.active !== false), [professionals]);
  const proName = useMemo(() => Object.fromEntries(professionals.map((p) => [p.id, p.name])), [professionals]);
  const uid = user?.uid || null;

  // ── Productos ──
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const categories = useMemo(
    () => [...new Set(products.map((p) => p.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es')),
    [products],
  );
  const kpis = useMemo(() => {
    let units = 0; let low = 0; let out = 0; let value = 0;
    for (const p of products) {
      const s = stockOf(p, scope, branches);
      units += s;
      value += s * (Number(p.price) || 0);
      const st = stockStatus(p, scope, branches);
      if (st === 'low') low += 1;
      if (st === 'out') out += 1;
    }
    return { count: products.length, units, low, out, value };
  }, [products, scope, branches]);
  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (category !== 'all' && p.category !== category) return false;
      if (statusFilter !== 'all' && stockStatus(p, scope, branches) !== statusFilter) return false;
      if (!q) return true;
      return (p.name || '').toLowerCase().includes(q) || (p.sku || '').toLowerCase().includes(q) || (p.category || '').toLowerCase().includes(q);
    });
  }, [products, search, category, statusFilter, scope, branches]);

  // ── Ventas ──
  const visibleSales = useMemo(() => (scope === 'all' ? sales : sales.filter((s) => s.branchKey === scope)), [sales, scope]);
  const summary = useMemo(() => salesSummary(visibleSales), [visibleSales]);
  const isCurrentMonth = month === currentMonth();
  const recentSales = useMemo(() => visibleSales.filter((v) => v.status !== 'void').slice(0, 3), [visibleSales]);

  // ── Entregas ──
  const scopedDeliveries = useMemo(
    () => deliveries.filter((d) => scope === 'all' || d.branchKey === scope),
    [deliveries, scope],
  );
  const monthDeliveries = useMemo(() => scopedDeliveries.filter((d) => String(d.date || '').startsWith(currentMonth())), [scopedDeliveries]);
  const topReceiver = useMemo(() => {
    const count = {};
    for (const d of monthDeliveries) count[d.professionalId] = (count[d.professionalId] || 0) + 1;
    const best = Object.entries(count).sort((a, b) => b[1] - a[1])[0];
    if (!best) return null;
    return { name: proName[best[0]] || monthDeliveries.find((d) => d.professionalId === best[0])?.professionalName || '', count: best[1] };
  }, [monthDeliveries, proName]);
  const pendingCharges = useMemo(() => scopedDeliveries.reduce((sum, d) => sum + chargeRemaining(d), 0), [scopedDeliveries]);
  // Duración por profesional y producto (de productos/{id}.deliveryStats).
  const durationRows = useMemo(() => {
    const rows = [];
    for (const p of products) {
      for (const [proId, st] of Object.entries(p.deliveryStats || {})) {
        rows.push({
          id: `${p.id}_${proId}`, productId: p.id, proId,
          proName: proName[proId] || 'Profesional eliminado', productName: p.name, stats: st, avg: avgDaysPerUnit(st),
        });
      }
    }
    return rows.sort((a, b) => String(b.stats?.lastDate || '').localeCompare(String(a.stats?.lastDate || '')));
  }, [products, proName]);

  // ── Movimientos ──
  const visibleMovements = useMemo(
    () => (scope === 'all' ? movements : movements.filter((m) => m.branchKey === scope || m.toBranchKey === scope)),
    [movements, scope],
  );
  const todayMovements = useMemo(() => visibleMovements.filter((m) => tsDay(m.createdAt) === todayLocal()).length, [visibleMovements]);

  // ── Modales ──
  const [productModal, setProductModal] = useState(null); // { product|null }
  const [stockModal, setStockModal] = useState(null); // { product, mode }
  const [saleModal, setSaleModal] = useState(null); // { productId }
  const [purchaseOpen, setPurchaseOpen] = useState(false);
  const [deliveryModal, setDeliveryModal] = useState(null); // { productId }
  const [salesListOpen, setSalesListOpen] = useState(false);
  const [deliveriesList, setDeliveriesList] = useState(null); // { proId?, productId? }
  const [movementsOpen, setMovementsOpen] = useState(false);
  const [savingCharge, setSavingCharge] = useState(false);

  const handleDelete = async (p) => {
    const total = stockOf(p, 'all', branches);
    const ok = await confirm({
      title: '¿Eliminar este producto?',
      subject: p.name,
      message: total > 0 ? `Todavía tiene ${total} unidades en stock. Las ventas registradas no se borran.` : 'Las ventas registradas no se borran.',
    });
    if (!ok) return false;
    try {
      await deleteProduct(negocioId, p.id);
      onToast?.('Producto eliminado.');
      return true;
    } catch (err) {
      onToast?.(`No se pudo eliminar: ${err.message}`, 'error');
      return false;
    }
  };

  const handleVoid = async (s) => {
    const ok = await confirm({
      title: '¿Anular esta venta?',
      subject: `${s.clientName} · ${money(s.total)}`,
      message: 'Las unidades vuelven al stock de la sucursal.',
      confirmLabel: 'Anular venta',
      irreversible: true,
    });
    if (!ok) return;
    try {
      await voidSale(negocioId, s.id, { branches, uid });
      onToast?.('Venta anulada. El stock se devolvió.');
    } catch (err) {
      onToast?.(err.message || 'No se pudo anular la venta.', 'error');
    }
  };

  const handlePaid = async (s) => {
    try {
      await markSalePaid(negocioId, s.id);
      onToast?.('Venta marcada como pagada.');
    } catch (err) {
      onToast?.(err.message || 'No se pudo actualizar la venta.', 'error');
    }
  };

  const toggleCharge = async () => {
    if (savingCharge) return;
    setSavingCharge(true);
    try {
      await saveBusinessSettings(negocioId, { ...businessSettings, chargeSupplyDeliveries: !chargeEnabled });
      onToast?.(chargeEnabled ? 'Ya no se cobran los insumos entregados.' : 'Los insumos entregados se descontarán de las comisiones.');
    } catch (err) {
      onToast?.(err.message || 'No se pudo guardar.', 'error');
    } finally {
      setSavingCharge(false);
    }
  };

  const handleWaive = async (d) => {
    const ok = await confirm({
      title: '¿Anular este cobro?',
      subject: `${d.professionalName} · ${d.productName} · ${money(chargeRemaining(d))}`,
      message: 'La entrega queda registrada, pero ya no se descontará de sus comisiones.',
      confirmLabel: 'Anular cobro',
    });
    if (!ok) return;
    try {
      await waiveDeliveryCharge(negocioId, d.id);
      onToast?.('Cobro anulado.');
    } catch (err) {
      onToast?.(err.message || 'No se pudo anular el cobro.', 'error');
    }
  };

  const canDeliver = products.length > 0 && activePros.length > 0;

  const chargeBadge = (d) => {
    if (!(Number(d.chargeAmount) > 0)) return <span className="text-nexus-text-muted">Sin cobro</span>;
    const tone = d.chargeWaived ? 'neutral' : d.chargePaid ? 'success' : 'warning';
    const label = d.chargeWaived ? 'Anulado' : d.chargePaid ? 'Descontado' : (Number(d.chargeDeducted) > 0 ? `Falta ${money(chargeRemaining(d))}` : 'Por descontar');
    return (
      <span className="inline-flex flex-col items-end gap-1">
        <span className="nx-num font-semibold text-nexus-text">{money(d.chargeAmount)}</span>
        <Badge tone={tone}>{label}</Badge>
      </span>
    );
  };

  const movementDetail = (m) => {
    if (m.type === 'entrega') return m.professionalName || proName[m.professionalId] || '—';
    if (m.type === 'traspaso') return `${m.branchName} → ${m.toBranchName}`;
    return m.reason || (m.saleId ? 'Venta' : '—');
  };
  const movementRow = (m) => {
    const n = Number(m.qty) || 0;
    const detail = movementDetail(m);
    return (
      <div key={m.id} className="flex items-center justify-between gap-3 py-2">
        <div className="min-w-0">
          <p className="truncate text-sm text-nexus-text">{m.productName || '—'}</p>
          <p className="truncate text-xs text-nexus-text-secondary">
            {m.type === 'entrega' ? 'Entrega' : MOVEMENT_LABELS[m.type] || m.type}
            {detail !== '—' && detail !== 'Venta' ? ` · ${detail}` : ''}
            <span className="nx-num"> · {fmtTs(m.createdAt)}</span>
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className={`nx-num text-sm font-semibold ${m.type === 'traspaso' ? 'text-nexus-text' : n < 0 ? 'text-nexus-error-text' : 'text-nexus-success-text'}`}>
            {m.type === 'traspaso' ? n : `${n > 0 ? '+' : ''}${n}`}
          </p>
          <p className="nx-num text-xs text-nexus-text-muted">quedó {m.after ?? '—'}</p>
        </div>
      </div>
    );
  };




  const headerActions = (
    <>
      <NewOperationMenu
        items={[
          { label: 'Venta', icon: TrendingUp, onClick: () => setSaleModal({ productId: '' }), disabled: !products.some(isSellable) },
          { label: 'Entrega', icon: Truck, onClick: () => setDeliveryModal({ productId: '' }), disabled: !canDeliver },
          finanzas && { label: 'Compra', icon: ShoppingCart, onClick: () => setPurchaseOpen(true), disabled: !products.length },
        ]}
      />
      <Button size="sm" variant="secondary" icon={Plus} onClick={() => setProductModal({ product: null })}>
        <span className="hidden sm:inline">Nuevo producto</span>
        <span className="sm:hidden">Producto</span>
      </Button>
    </>
  );

  return (
    <div className="space-y-6 animate-fadeIn">
      {headerSlot && createPortal(headerActions, headerSlot)}

      {multi && (
        <div className="flex justify-end">
          <Select aria-label="Sucursal" value={scope} onChange={(e) => setBranchKey(e.target.value)} className="sm:w-56">
            <option value="all">Todas las sucursales</option>
            {opts.map((b) => <option key={b.key} value={b.key}>{b.name}</option>)}
          </Select>
        </div>
      )}

      {/* ── Resumen ── */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <Kpi
          label="Stock total"
          value={`${kpis.units} uds.`}
          detail={(kpis.low + kpis.out) > 0 ? `${kpis.low + kpis.out} con bajo stock` : `${kpis.count} ${kpis.count === 1 ? 'producto' : 'productos'} · ${money(kpis.value)}`}
          tone={(kpis.low + kpis.out) > 0 ? 'danger' : undefined}
        />
        <Kpi label="Ventas de hoy" value={money(summary.todayIncome)} detail={isCurrentMonth ? `${summary.todayCount} ${summary.todayCount === 1 ? 'venta' : 'ventas'}` : 'Del mes actual'} />
        <Kpi label="Entregas del mes" value={monthDeliveries.length} detail={topReceiver ? `Más a ${topReceiver.name}` : 'Sin entregas'} />
        <Kpi
          label="Movimientos de hoy"
          value={todayMovements}
          detail={chargeEnabled && pendingCharges > 0 ? `Insumos por descontar: ${money(pendingCharges)}` : 'Ventas, entregas y ajustes'}
        />
      </div>

      <div className="grid grid-cols-1 gap-3 sm:gap-4 lg:grid-cols-5">
        {/* Ventas del mes */}
        <Card
          className="lg:col-span-3"
          title="Ventas del mes"
          right={<div className="w-40"><Input type="month" aria-label="Mes" value={month} onChange={(e) => setMonth(e.target.value || currentMonth())} className="nx-num h-9" /></div>}
        >
          <div className="flex flex-wrap items-end gap-x-8 gap-y-2">
            <div>
              <p className="text-xs font-medium text-nexus-text-secondary">Cobrado</p>
              <p className="nx-num text-2xl font-bold text-nexus-text">{money(summary.income)}</p>
            </div>
            <div>
              <p className="text-xs font-medium text-nexus-text-secondary">Por cobrar</p>
              <p className="nx-num text-2xl font-bold text-nexus-text">{money(summary.pending)}</p>
            </div>
          </div>
          {recentSales.length > 0 ? (
            <div className="mt-3 divide-y divide-nexus-border">
              {recentSales.map((v) => (
                <div key={v.id} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm text-nexus-text">{(v.items || []).map((it) => `${it.name} ×${it.qty}`).join(', ')}</p>
                    <p className="truncate text-xs text-nexus-text-secondary">{fmtDate(v.date)}{v.sellerName ? ` · ${v.sellerName}` : ''}{v.status === 'pending' ? ' · por cobrar' : ''}</p>
                  </div>
                  <span className="nx-num shrink-0 text-sm font-semibold text-nexus-text">{money(v.total)}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="mt-3 text-sm text-nexus-text-secondary">Sin ventas en este mes.</p>
          )}
          {summary.count > 0 && (
            <Button variant="secondary" size="sm" className="mt-3 self-start" onClick={() => setSalesListOpen(true)}>Ver ventas ({summary.count})</Button>
          )}
        </Card>

        {/* Entregas */}
        <Card className="lg:col-span-2" title={`Entregas a ${prosLabel.toLowerCase()}`}>
          <div className="flex items-center justify-between gap-3 border-b border-nexus-border pb-3">
            <span className="text-sm text-nexus-text">Cobrar insumos al {proLabel}</span>
            <button
              type="button"
              role="switch"
              aria-checked={chargeEnabled}
              aria-label="Cobrar insumos entregados"
              title="Se descuenta de sus comisiones al pagarlas."
              disabled={savingCharge}
              onClick={toggleCharge}
              className={`relative h-6 w-11 shrink-0 cursor-pointer overflow-hidden rounded-full transition-colors disabled:opacity-60 ${chargeEnabled ? 'bg-nexus-primary' : 'bg-nexus-border'}`}
            >
              <span className={`absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform duration-200 ${chargeEnabled ? 'translate-x-5' : 'translate-x-0'}`} />
            </button>
          </div>
          {loadingDeliveries ? <LoadingState /> : durationRows.length === 0 ? (
            <div className="py-4">
              <p className="text-sm text-nexus-text-secondary">Sin entregas todavía.</p>
              {canDeliver && <Button size="sm" variant="secondary" icon={Plus} className="mt-2" onClick={() => setDeliveryModal({ productId: '' })}>Entregar</Button>}
            </div>
          ) : (
            <div className="divide-y divide-nexus-border">
              {durationRows.slice(0, RECENT_DURATIONS).map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setDeliveriesList({ proId: r.proId, productId: r.productId })}
                  className="flex w-full items-center justify-between gap-3 py-2 text-left hover:opacity-80 cursor-pointer"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-nexus-text">{r.proName}</span>
                    <span className="block truncate text-xs text-nexus-text-secondary">{r.productName} · última {fmtDate(r.stats?.lastDate)}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1 text-sm text-nexus-text-secondary">
                    <span className="nx-num">{r.avg !== null ? `≈ ${fmtDays(r.avg)}` : '—'}</span>
                    <ChevronRight size={16} aria-hidden="true" />
                  </span>
                </button>
              ))}
            </div>
          )}
          {deliveries.length > 0 && (
            <Button variant="secondary" size="sm" className="mt-3 self-start" onClick={() => setDeliveriesList({})}>Ver todas</Button>
          )}
        </Card>

        {/* Productos */}
        <Card
          className="lg:col-span-3"
          title={`Productos${products.length ? ` (${products.length})` : ''}`}
          right={categories.length > 1 && (
            <div className="w-44"><Select aria-label="Categoría" value={category} onChange={(e) => setCategory(e.target.value)} className="h-9">
              <option value="all">Todas las categorías</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select></div>
          )}
        >
          {products.length > 5 && (
            <div className="relative mb-2">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-nexus-text-muted" aria-hidden="true" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar producto…" className="h-9 pl-9" aria-label="Buscar producto" />
            </div>
          )}
          {statusFilter !== 'all' && (
            <button type="button" onClick={() => setStatusFilter('all')} className="mb-2 self-start text-xs font-medium text-nexus-text-secondary hover:underline cursor-pointer">
              Solo bajo stock · ver todos
            </button>
          )}
          {loadingProducts ? <LoadingState /> : filteredProducts.length === 0 ? (
            <div className="py-4">
              <p className="text-sm text-nexus-text-secondary">{products.length ? 'Ningún producto coincide.' : 'Aún no hay productos.'}</p>
              {!products.length && <Button size="sm" variant="secondary" icon={Plus} className="mt-2" onClick={() => setProductModal({ product: null })}>Nuevo producto</Button>}
            </div>
          ) : (
            <div className={`divide-y divide-nexus-border ${LIST_SCROLL}`}>
              {filteredProducts.map((p) => {
                const st = stockStatus(p, scope, branches);
                const have = stockOf(p, scope === 'all' ? 'all' : scope, branches);
                return (
                  <div key={p.id} className="flex items-center gap-3 py-2">
                    {p.image && <img src={cloudinaryThumb(p.image, 80)} alt="" className="h-9 w-9 shrink-0 rounded-lg object-cover" loading="lazy" />}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm text-nexus-text">{p.name}</p>
                      <p className="nx-num truncate text-xs text-nexus-text-secondary">
                        <span className={st === 'ok' ? '' : st === 'out' ? 'font-semibold text-nexus-error-text' : 'font-semibold text-nexus-warning-text'}>
                          {have} uds{st !== 'ok' ? ` · ${STOCK_STATUS[st].label.toLowerCase()}` : ''}
                        </span>
                        {p.type !== 'insumo' && ` · ${money(p.price)}`}
                        {multi && scope === 'all' && ` · ${opts.map((b) => `${b.name}: ${stockOf(p, b.key, branches)}`).join(', ')}`}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center">
                      {isSellable(p) && <RowAction icon={ShoppingCart} label="Vender" tone="success" disabled={have <= 0} onClick={() => setSaleModal({ productId: p.id })} />}
                      {activePros.length > 0 && <RowAction icon={Truck} label="Entregar" tone="warning" disabled={have <= 0} onClick={() => setDeliveryModal({ productId: p.id })} />}
                      <RowAction icon={RefreshCw} label="Reabastecer o ajustar stock" onClick={() => setStockModal({ product: p, mode: 'entrada' })} />
                      <RowAction icon={Pencil} label={`Editar ${p.name}`} onClick={() => setProductModal({ product: p })} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        {/* Movimientos */}
        <Card className="lg:col-span-2" title="Movimientos recientes">
          {loadingMov ? <LoadingState /> : visibleMovements.length === 0 ? (
            <p className="py-4 text-sm text-nexus-text-secondary">Sin movimientos todavía.</p>
          ) : (
            <div className={`divide-y divide-nexus-border ${LIST_SCROLL}`}>
              {visibleMovements.slice(0, RECENT_MOVEMENTS).map(movementRow)}
            </div>
          )}
          {visibleMovements.length > RECENT_MOVEMENTS && (
            <Button variant="secondary" size="sm" className="mt-3 self-start" onClick={() => setMovementsOpen(true)}>Ver todos</Button>
          )}
        </Card>
      </div>

      {/* ───────────── Listados completos ───────────── */}
      {salesListOpen && (
        <Modal onClose={() => setSalesListOpen(false)} size="xl" title={`Ventas de ${monthLabel(month)}`} description={`${summary.count} ${summary.count === 1 ? 'venta' : 'ventas'} · cobrado ${money(summary.income)}`}>
          {loadingSales ? <LoadingState /> : (
            <ResponsiveTable
              rows={visibleSales}
              rowKey={(s) => s.id}
              breakpoint="lg"
              empty={<EmptyState icon={TrendingUp} title="No hay ventas en este mes" />}
              columns={[
                {
                  key: 'client',
                  header: t('client'),
                  primary: true,
                  render: (s) => <span className={`font-semibold ${s.status === 'void' ? 'text-nexus-text-muted line-through' : 'text-nexus-text'}`}>{s.clientName || `${t('client')} general`}</span>,
                },
                { key: 'date', header: 'Fecha', render: (s) => <span className="nx-num">{fmtDate(s.date)}</span> },
                {
                  key: 'items',
                  header: 'Productos',
                  render: (s) => (
                    <span className="block whitespace-normal text-nexus-text-secondary">
                      {(s.items || []).map((it, i) => <span key={i} className="block">{it.name} ×{it.qty}</span>)}
                    </span>
                  ),
                },
                ...(multi ? [{ key: 'branch', header: 'Sucursal', render: (s) => s.branchName || '—' }] : []),
                { key: 'total', header: 'Total', align: 'right', render: (s) => <span className="nx-num font-bold text-nexus-text">{money(s.total)}</span> },
                {
                  key: 'seller',
                  header: 'Vendido por',
                  render: (s) => (s.sellerId ? (
                    <span className="block">
                      <span className="text-nexus-text">{s.sellerName || proName[s.sellerId] || '—'}</span>
                      {Number(s.commissionTotal) > 0 && (
                        <span className="block text-xs text-nexus-text-muted nx-num">Comisión {money(s.commissionTotal)}{s.commissionPaid ? ' · pagada' : ''}</span>
                      )}
                    </span>
                  ) : <span className="text-nexus-text-muted">—</span>),
                },
                { key: 'pay', header: 'Pago', render: (s) => s.paymentMethod || '—' },
                { key: 'status', header: 'Estado', render: (s) => { const st = SALE_STATUS[s.status] || SALE_STATUS.paid; return <Badge tone={st.tone}>{st.label}</Badge>; } },
              ]}
              actions={(s) => (s.status === 'void' ? null : (
                <>
                  {s.status === 'pending' && <IconButton icon={CheckCircle2} tone="primary" label="Marcar como pagada" onClick={() => handlePaid(s)} />}
                  <IconButton icon={Ban} tone="danger" label="Anular venta" onClick={() => handleVoid(s)} />
                </>
              ))}
            />
          )}
        </Modal>
      )}

      {deliveriesList && (() => {
        const list = scopedDeliveries.filter((d) => (!deliveriesList.proId || d.professionalId === deliveriesList.proId) && (!deliveriesList.productId || d.productId === deliveriesList.productId));
        const row = deliveriesList.proId && deliveriesList.productId ? durationRows.find((r) => r.proId === deliveriesList.proId && r.productId === deliveriesList.productId) : null;
        return (
          <Modal
            onClose={() => setDeliveriesList(null)}
            size="xl"
            title={row ? `${row.proName} · ${row.productName}` : 'Entregas'}
            description={row ? (row.avg !== null ? `En promedio le dura ${fmtDays(row.avg)} por unidad.` : 'Falta otra entrega para calcular cuánto le dura.') : `Todas las entregas a ${prosLabel.toLowerCase()}.`}
          >
            <ResponsiveTable
              rows={list}
              rowKey={(d) => d.id}
              breakpoint="lg"
              mobileActions="bottom"
              empty={<EmptyState icon={UserCheck} title="Sin entregas" />}
              columns={[
                { key: 'pro', header: t('professional'), primary: true, render: (d) => <span className="font-semibold text-nexus-text">{d.professionalName || proName[d.professionalId] || '—'}</span> },
                { key: 'product', header: 'Producto', render: (d) => <span>{d.productName} ×{Math.abs(Number(d.qty) || 0)}</span> },
                { key: 'date', header: 'Fecha', render: (d) => <span className="nx-num">{fmtDate(d.date)}</span> },
                ...(multi ? [{ key: 'branch', header: 'Sucursal', render: (d) => d.branchName || '—' }] : []),
                {
                  key: 'prev',
                  header: 'La anterior duró',
                  align: 'right',
                  render: (d) => <span className="nx-num">{d.daysSincePrevious === null || d.daysSincePrevious === undefined ? '—' : `${fmtDays(d.daysSincePrevious)}${Number(d.prevQty) > 1 ? ` (${d.prevQty} uds)` : ''}`}</span>,
                },
                { key: 'charge', header: 'Cobro', align: 'right', render: chargeBadge },
              ]}
              actions={(d) => (chargeRemaining(d) > 0 ? <IconButton icon={Ban} tone="danger" label="Anular cobro" onClick={() => handleWaive(d)} /> : null)}
            />
          </Modal>
        );
      })()}

      {movementsOpen && (
        <Modal onClose={() => setMovementsOpen(false)} size="xl" title="Movimientos" description="Los últimos 100 movimientos de stock.">
          <div className="divide-y divide-nexus-border">{visibleMovements.map(movementRow)}</div>
        </Modal>
      )}

      {/* ───────────── Formularios ───────────── */}
      {productModal && (
        <ProductModal
          negocioId={negocioId}
          product={productModal.product}
          categories={categories}
          professionals={activePros}
          branches={branches}
          uid={uid}
          onDelete={productModal.product ? async () => { if (await handleDelete(productModal.product)) setProductModal(null); } : null}
          onClose={() => setProductModal(null)}
          onToast={onToast}
        />
      )}
      {stockModal && (
        <StockModal
          negocioId={negocioId}
          product={products.find((p) => p.id === stockModal.product.id) || stockModal.product}
          branches={branches}
          initialBranch={scope === 'all' ? null : scope}
          initialMode={stockModal.mode}
          uid={uid}
          onClose={() => setStockModal(null)}
          onToast={onToast}
        />
      )}
      {saleModal && (
        <SaleModal
          negocioId={negocioId}
          products={products}
          branches={branches}
          clients={clients}
          paymentMethods={businessSettings?.paymentMethods || []}
          professionals={activePros}
          initialBranch={scope === 'all' ? null : scope}
          initialProductId={saleModal.productId}
          uid={uid}
          onClose={() => setSaleModal(null)}
          onToast={onToast}
        />
      )}
      {purchaseOpen && (
        <PurchaseModal
          products={products}
          branches={branches}
          initialBranch={scope === 'all' ? null : scope}
          onClose={() => setPurchaseOpen(false)}
          onToast={onToast}
        />
      )}
      {deliveryModal && (
        <DeliveryModal
          negocioId={negocioId}
          products={products}
          professionals={activePros}
          branches={branches}
          initialBranch={scope === 'all' ? null : scope}
          initialProductId={deliveryModal.productId}
          chargeEnabled={chargeEnabled}
          uid={uid}
          onClose={() => setDeliveryModal(null)}
          onToast={onToast}
        />
      )}
      {confirmDialog}
    </div>
  );
}
