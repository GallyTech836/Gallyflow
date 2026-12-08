import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Package, Plus, Search, Pencil, TrendingUp, CheckCircle2, Ban, History,
  ShoppingCart, UserCheck, ChevronDown, ChevronRight, RefreshCw, Truck, Clock,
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
function SummaryCard({ icon: Icon, title, value, detail, action, badge }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-2xl border border-nexus-border bg-nexus-surface p-4 shadow-[var(--nx-shadow-sm)] sm:p-5">
      <div className="flex h-8 items-center justify-between gap-2">
        <p className="flex min-w-0 items-center gap-2 text-sm font-medium text-nexus-text">
          <Icon size={16} className="shrink-0 text-nexus-text-secondary" aria-hidden="true" />
          <span className="truncate">{title}</span>
        </p>
        {badge || action}
      </div>
      <p className="nx-num truncate text-xl font-bold text-nexus-text sm:text-2xl">{value}</p>
      {detail && <div className="min-w-0 truncate text-xs text-nexus-text-muted">{detail}</div>}
    </div>
  );
}

function Panel({ title, icon: Icon, actions, children, className = '' }) {
  return (
    <div className={`flex min-w-0 flex-col rounded-2xl border border-nexus-border bg-nexus-surface p-4 shadow-[var(--nx-shadow-sm)] sm:p-5 ${className}`}>
      {(title || actions) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          {title && (
            <h3 className="flex items-center gap-2 text-base font-semibold text-nexus-text">
              {Icon && <Icon size={16} className="text-nexus-text-secondary" aria-hidden="true" />}
              {title}
            </h3>
          )}
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </div>
  );
}

/** Acción rápida de una fila de producto (Vender, Entregar, Reabastecer). */
function QuickChip({ icon: Icon, label, onClick, tone = 'neutral', disabled = false, title }) {
  const tones = {
    success: 'border-nexus-success/30 bg-nexus-success-bg text-nexus-success-text',
    warning: 'border-nexus-warning/30 bg-nexus-warning-bg text-nexus-warning-text',
    neutral: 'border-nexus-border bg-nexus-surface text-nexus-text-secondary',
  };
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title || label}
      aria-label={label}
      className={`inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full border px-2 text-[11px] font-semibold transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer ${tones[tone]}`}
    >
      <Icon size={14} aria-hidden="true" />
      {/* En escritorio la tabla va en media pantalla: solo ícono (el nombre sale al pasar el mouse). */}
      <span className="lg:hidden min-[1700px]:inline">{label}</span>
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
  const movementChange = (m) => {
    const n = Number(m.qty) || 0;
    const shown = m.type === 'traspaso' ? `${n}` : `${n > 0 ? '+' : ''}${n}`;
    const tone = m.type === 'traspaso' ? 'neutral' : n < 0 ? 'danger' : 'success';
    return <Badge tone={tone}><span className="nx-num">{shown}</span></Badge>;
  };
  const movementColumns = [
    {
      key: 'product',
      header: 'Movimiento',
      primary: true,
      render: (m) => (
        <span className="block min-w-0">
          <span className="block truncate font-medium text-nexus-text">{m.productName || '—'}</span>
          <span className="block truncate text-xs text-nexus-text-muted">
            {m.type === 'entrega' ? 'Entrega' : MOVEMENT_LABELS[m.type] || m.type}
            {movementDetail(m) !== '—' && movementDetail(m) !== 'Venta' ? ` · ${movementDetail(m)}` : ''}
          </span>
        </span>
      ),
    },
    {
      key: 'when',
      header: 'Fecha',
      render: (m) => {
        const [day, time] = fmtTs(m.createdAt).split(' ');
        return (
          <span className="nx-num block whitespace-nowrap">
            <span className="block text-nexus-text-secondary">{day}</span>
            {time && <span className="block text-xs text-nexus-text-muted">{time}</span>}
          </span>
        );
      },
    },
    { key: 'qty', header: 'Cambio', align: 'right', render: movementChange },
    { key: 'after', header: 'Quedó', align: 'right', render: (m) => <span className="nx-num">{m.after ?? '—'}</span> },
  ];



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
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <SummaryCard
          icon={Package}
          title="Stock total"
          value={`${kpis.units} uds.`}
          badge={(kpis.low + kpis.out) > 0 && (
            <button type="button" onClick={() => setStatusFilter((s) => (s === 'low' ? 'all' : 'low'))} className="shrink-0 cursor-pointer">
              <Badge tone="danger">{kpis.low + kpis.out} bajo stock</Badge>
            </button>
          )}
          detail={<span className="nx-num">{kpis.count} {kpis.count === 1 ? 'producto' : 'productos'} · {money(kpis.value)}</span>}
        />
        <SummaryCard
          icon={ShoppingCart}
          title="Ventas de hoy"
          value={money(summary.todayIncome)}
          detail={isCurrentMonth ? `${summary.todayCount} ${summary.todayCount === 1 ? 'venta' : 'ventas'}` : 'Del mes actual'}
        />
        <SummaryCard
          icon={Truck}
          title="Entregas del mes"
          value={`${monthDeliveries.length} ${monthDeliveries.length === 1 ? 'entrega' : 'entregas'}`}
          detail={topReceiver ? `Más a ${topReceiver.name}` : null}
        />
        <SummaryCard
          icon={Clock}
          title="Movimientos de hoy"
          value={`${todayMovements}`}
          detail={chargeEnabled && pendingCharges > 0 ? <span className="nx-num">Insumos por descontar: {money(pendingCharges)}</span> : null}
        />
      </div>

      {/* Filas alineadas: Resumen | Entregas y Productos | Movimientos (mismo alto por fila). */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
        <Panel
          className="h-full xl:col-span-3"
          title="Resumen de ventas del mes"
          icon={TrendingUp}
          actions={<Input type="month" aria-label="Mes" value={month} onChange={(e) => setMonth(e.target.value || currentMonth())} className="nx-num h-9 w-40" />}
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex gap-6">
              <div className="border-l-4 border-nexus-success pl-3">
                <p className="nx-num text-2xl font-bold text-nexus-text">{money(summary.income)}</p>
                <p className="text-xs text-nexus-text-secondary">Cobrado</p>
              </div>
              <div className="border-l border-nexus-border pl-6">
                <p className="nx-num text-2xl font-bold text-nexus-text">{money(summary.pending)}</p>
                <p className="text-xs text-nexus-text-secondary">Por cobrar</p>
              </div>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button variant="secondary" icon={History} onClick={() => setSalesListOpen(true)}>
                Ver ventas{summary.count ? ` (${summary.count})` : ''}
              </Button>
            </div>
          </div>
          {/* Últimas ventas del mes: llenan el alto que iguala a Entregas. */}
          {recentSales.length > 0 && (
            <ul className="mt-4 divide-y divide-nexus-border border-t border-nexus-border">
              {recentSales.map((v) => (
                <li key={v.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span className="min-w-0 truncate text-nexus-text">
                    {(v.items || []).map((it) => `${it.name} ×${it.qty}`).join(', ')}
                    {v.sellerName && <span className="text-nexus-text-muted"> · {v.sellerName}</span>}
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="nx-num text-xs text-nexus-text-muted">{fmtDate(v.date)}</span>
                    <span className="nx-num font-semibold text-nexus-text">{money(v.total)}</span>
                    {v.status === 'pending' && <Badge tone="warning">Por cobrar</Badge>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel
          className="h-full xl:col-span-2"
          title={`Entregas a ${prosLabel.toLowerCase()}`}
        >
          <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-nexus-border bg-nexus-background px-3 py-2.5">
            <p className="min-w-0 text-sm font-medium text-nexus-text" title="Se descuenta de sus comisiones al pagarlas.">Cobrar insumos al {proLabel}</p>
            <button
              type="button"
              role="switch"
              aria-checked={chargeEnabled}
              aria-label="Cobrar insumos entregados"
              disabled={savingCharge}
              onClick={toggleCharge}
              className={`relative h-6 w-11 shrink-0 cursor-pointer overflow-hidden rounded-full transition-colors disabled:opacity-60 ${chargeEnabled ? 'bg-nexus-primary' : 'bg-nexus-border'}`}
            >
              <span className={`absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform duration-200 ${chargeEnabled ? 'translate-x-5' : 'translate-x-0'}`} />
            </button>
          </div>

          {loadingDeliveries ? <LoadingState /> : durationRows.length === 0 ? (
            <EmptyState icon={UserCheck} title="Sin entregas todavía" description={`Registra lo que le das a cada ${proLabel} y Nexus calcula cuánto le dura.`} action={canDeliver && <Button size="sm" icon={Plus} onClick={() => setDeliveryModal({ productId: '' })}>Entregar</Button>} />
          ) : (
            <ul className="space-y-2">
              {durationRows.slice(0, RECENT_DURATIONS).map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => setDeliveriesList({ proId: r.proId, productId: r.productId })}
                    className="flex w-full items-center justify-between gap-3 rounded-xl border border-nexus-border px-3 py-2.5 text-left text-sm hover:bg-nexus-surface-hover cursor-pointer"
                  >
                    <span className="min-w-0 truncate">
                      <span className="font-semibold text-nexus-text">{r.proName}</span>
                      <span className="text-nexus-text-secondary"> · {r.productName}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2 text-xs text-nexus-text-muted">
                      <span className="nx-num">{r.avg !== null ? `≈ ${fmtDays(r.avg)}` : fmtDate(r.stats?.lastDate)}</span>
                      <ChevronRight size={16} aria-hidden="true" />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {deliveries.length > 0 && (
            <button type="button" onClick={() => setDeliveriesList({})} className="mt-3 self-start text-sm font-medium text-nexus-text-secondary hover:text-nexus-text hover:underline cursor-pointer">
              Ver todas las entregas
            </button>
          )}
        </Panel>
        <Panel
          className="h-full xl:col-span-3"
          title="Productos"
        >
          <div className="mb-3 flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-nexus-text-muted" aria-hidden="true" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar producto o SKU…" className="pl-9" aria-label="Buscar producto" />
            </div>
            <Select aria-label="Categoría" value={category} onChange={(e) => setCategory(e.target.value)} className="sm:w-48">
              <option value="all">Todas las categorías</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </div>
          {statusFilter !== 'all' && (
            <button type="button" onClick={() => setStatusFilter('all')} className="mb-3 text-xs font-medium text-nexus-primary hover:underline cursor-pointer">
              Mostrando solo bajo stock · ver todos
            </button>
          )}

          {loadingProducts ? <LoadingState /> : (
            <ResponsiveTable
              rows={filteredProducts}
              rowKey={(p) => p.id}
              breakpoint="lg"
              mobileActions="bottom"
              desktopScrollClassName={LIST_SCROLL}
              empty={(
                <div className="rounded-xl border border-nexus-border">
                  <EmptyState
                    icon={Package}
                    title={products.length ? 'Ningún producto coincide con el filtro' : 'Aún no hay productos'}
                    description={products.length ? 'Prueba con otra búsqueda o categoría.' : 'Registra tus productos para controlar el stock y vender.'}
                    action={!products.length && <Button icon={Plus} onClick={() => setProductModal({ product: null })}>Nuevo producto</Button>}
                  />
                </div>
              )}
              columns={[
                {
                  key: 'name',
                  header: 'Producto',
                  primary: true,
                  render: (p) => (
                    <span className="flex min-w-0 items-center gap-3">
                      {p.image ? (
                        <img src={cloudinaryThumb(p.image, 120)} alt="" className="h-10 w-10 shrink-0 rounded-lg border border-nexus-border bg-nexus-background object-cover" loading="lazy" />
                      ) : (
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-nexus-border bg-nexus-background text-nexus-text-muted"><Package size={18} aria-hidden="true" /></span>
                      )}
                      <span className="min-w-0">
                        <span className="block truncate font-semibold text-nexus-text">{p.name}</span>
                        <span className="block truncate text-xs text-nexus-text-muted">{p.type === 'insumo' ? 'Insumo' : p.category}</span>
                      </span>
                    </span>
                  ),
                },
                {
                  key: 'stock',
                  header: 'Stock',
                  render: (p) => {
                    const st = stockStatus(p, scope, branches);
                    return (
                      <span className="block whitespace-nowrap">
                        <span className="nx-num font-semibold text-nexus-text">{stockOf(p, scope, branches)} uds</span>
                        {st !== 'ok' && <span className={`block text-xs ${st === 'out' ? 'text-nexus-error-text' : 'text-nexus-warning-text'}`}>{STOCK_STATUS[st].label}</span>}
                        {multi && scope === 'all' && (
                          <span className="block text-xs text-nexus-text-muted nx-num">{opts.map((b) => `${b.name}: ${stockOf(p, b.key, branches)}`).join(' · ')}</span>
                        )}
                      </span>
                    );
                  },
                },
                { key: 'price', header: 'Precio', align: 'right', render: (p) => <span className="nx-num whitespace-nowrap">{p.type === 'insumo' ? '—' : money(p.price)}</span> },
              ]}
              actions={(p) => {
                const have = stockOf(p, scope === 'all' ? 'all' : scope, branches);
                return (
                  <span className="flex flex-wrap items-center justify-end gap-1.5 lg:flex-nowrap">
                    {isSellable(p) && <QuickChip icon={ShoppingCart} label="Vender" tone="success" disabled={have <= 0} onClick={() => setSaleModal({ productId: p.id })} />}
                    {activePros.length > 0 && <QuickChip icon={Truck} label="Entregar" tone="warning" disabled={have <= 0} onClick={() => setDeliveryModal({ productId: p.id })} />}
                    <QuickChip icon={RefreshCw} label="Reabastecer" tone="neutral" title="Reabastecer (entrada, salida, conteo o traspaso)" onClick={() => setStockModal({ product: p, mode: 'entrada' })} />
                    <IconButton icon={Pencil} label={`Editar ${p.name}`} onClick={() => setProductModal({ product: p })} />
                  </span>
                );
              }}
            />
          )}
        </Panel>
        <Panel className="h-full xl:col-span-2" title="Movimientos recientes" icon={History}>
          {loadingMov ? <LoadingState /> : (
            <ResponsiveTable
              rows={visibleMovements.slice(0, RECENT_MOVEMENTS)}
              rowKey={(m) => m.id}
              breakpoint="lg"
              desktopScrollClassName={LIST_SCROLL}
              empty={<EmptyState icon={History} title="Sin movimientos todavía" description="Aquí aparecen ventas, entregas, compras, entradas y salidas." />}
              columns={movementColumns}
            />
          )}
          {visibleMovements.length > RECENT_MOVEMENTS && (
            <button type="button" onClick={() => setMovementsOpen(true)} className="mt-3 self-start text-sm font-medium text-nexus-text-secondary hover:text-nexus-text hover:underline cursor-pointer">
              Ver todos los movimientos
            </button>
          )}
        </Panel>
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
          <ResponsiveTable rows={visibleMovements} rowKey={(m) => m.id} breakpoint="lg" columns={movementColumns} />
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
