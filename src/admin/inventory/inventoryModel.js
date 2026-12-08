// inventoryModel.js
// Lógica pura (sin Firebase) del inventario y ventas de productos.
//
// Firestore:
//   negocios/{id}/productos/{productoId}
//     { name, category, sku, type: 'venta'|'insumo'|'ambos', description,
//       price, cost|null, minStock, image, stock: { [sucursalKey]: number },
//       createdAt, updatedAt }
//   negocios/{id}/ventas/{ventaId}
//     { date 'AAAA-MM-DD' (hora local), branchKey, branchName,
//       clientId|null, clientName, items: [{ productId, name, price, qty, subtotal }],
//       total, paymentMethod, status: 'paid'|'pending'|'void', notes,
//       createdBy, createdAt, paidAt?, voidedAt? }
//   negocios/{id}/movimientosInventario/{id}
//     { type: 'entrada'|'salida'|'conteo'|'traspaso'|'venta'|'anulacion'|'compra',
//       productId, productName, branchKey, branchName, toBranchKey?, toBranchName?,
//       qty (cambio con signo; en traspaso, cantidad movida), before, after,
//       reason, saleId?, purchaseId?, createdBy, createdAt }
//   Las compras (type 'compra') las escribe el backend: /api/finanzas/compras.
//
// Entregas de insumos a profesionales (type 'entrega' en movimientosInventario):
//     { ...movimiento, professionalId, professionalName, date 'AAAA-MM-DD',
//       chargeAmount (0 = no se cobra), chargeDeducted, chargePaid,
//       chargeDeductions: [{ paymentId, amount, at }],
//       prevDate|null, prevQty|null, daysSincePrevious|null }
//   El cobro se descuenta de las comisiones al pagarlas (backend, cashService),
//   solo si businessSettings.chargeSupplyDeliveries está activo.
//   Duración: productos/{id}.deliveryStats[professionalId] =
//     { lastDate, lastQty, deliveries, samples, sumDaysPerUnit }
//
// Comisión por venta de productos:
//   productos/{id}.commission = { enabled, type: '%'|'Bs', value,
//     overrides: { [professionalId]: { type, value } } }
//   '%' sobre el subtotal de la línea; 'Bs' por unidad vendida.
//   La venta guarda sellerId, sellerName, items[].commission, commissionTotal,
//   commissionPaid. Solo cuentan las ventas pagadas (status 'paid').
//
// Stock POR SUCURSAL: la clave es el id de la sucursal (estable aunque se
// renombre). Un negocio sin sucursales usa la clave 'general'.

export const GENERAL_KEY = 'general';

export const PRODUCT_TYPES = [
  { value: 'venta', label: 'Para venta' },
  { value: 'insumo', label: 'Insumo interno' },
  { value: 'ambos', label: 'Venta e insumo' },
];

export const SALE_STATUS = {
  paid: { label: 'Pagada', tone: 'success' },
  pending: { label: 'Por cobrar', tone: 'warning' },
  void: { label: 'Anulada', tone: 'danger' },
};

export const MOVEMENT_LABELS = {
  entrada: 'Entrada',
  salida: 'Salida',
  conteo: 'Conteo',
  traspaso: 'Traspaso',
  venta: 'Venta',
  anulacion: 'Venta anulada',
  compra: 'Compra',
  entrega: 'Entrega a profesional',
};

export const ADJUST_REASONS = {
  entrada: ['Compra / reposición', 'Devolución de cliente', 'Otro'],
  salida: ['Uso interno', 'Producto dañado / vencido', 'Regalo / muestra', 'Otro'],
  conteo: ['Conteo físico'],
};

const pad = (n) => String(n).padStart(2, '0');
export const todayLocal = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const currentMonth = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
export function monthRange(ym) {
  const [y, m] = String(ym || currentMonth()).split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return { start: `${y}-${pad(m)}-01`, end: `${y}-${pad(m)}-${pad(last)}` };
}

export const money = (n) => {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  return `${Number.isInteger(v) ? v : v.toFixed(2)} Bs`;
};

/** Sucursales del negocio como [{ key, name }]. Sin sucursales: una "general". */
export function branchOptions(branches = []) {
  const list = (branches || []).filter((b) => b?.id).map((b) => ({ key: b.id, name: b.name || 'Sucursal' }));
  return list.length ? list : [{ key: GENERAL_KEY, name: 'General' }];
}

/** Clave de stock a usar si el negocio tiene una sola sucursal (o ninguna). */
export function defaultBranchKey(branches = []) {
  return branchOptions(branches)[0].key;
}

export function toInt(v, fallback = 0) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Stock de un producto en una sucursal ('all' = suma de todas las
 * sucursales actuales). Si el negocio tenía stock en 'general' y después
 * creó su primera sucursal, ese stock se cuenta en la única sucursal.
 */
export function stockOf(product, branchKey, branches = []) {
  const stock = product?.stock && typeof product.stock === 'object' ? product.stock : {};
  const opts = branchOptions(branches);
  const legacyGeneral = opts.length === 1 && opts[0].key !== GENERAL_KEY ? toInt(stock[GENERAL_KEY]) : 0;
  if (branchKey === 'all') {
    // 'general' sin sucursales reales también se suma, para que nunca quede oculto.
    const extraGeneral = opts.some((b) => b.key === GENERAL_KEY) ? 0 : toInt(stock[GENERAL_KEY]);
    return opts.reduce((sum, b) => sum + toInt(stock[b.key]), 0) + extraGeneral;
  }
  return toInt(stock[branchKey]) + (opts.length === 1 && branchKey === opts[0].key ? legacyGeneral : 0);
}

/** 'ok' | 'low' | 'out' en el alcance pedido. En 'all', bajo si alguna sucursal está baja. */
export function stockStatus(product, branchKey, branches = []) {
  const min = Math.max(0, toInt(product?.minStock));
  if (branchKey !== 'all') {
    const s = stockOf(product, branchKey, branches);
    if (s <= 0) return 'out';
    return s <= min ? 'low' : 'ok';
  }
  const total = stockOf(product, 'all', branches);
  if (total <= 0) return 'out';
  const anyLow = branchOptions(branches).some((b) => stockOf(product, b.key, branches) <= min);
  return anyLow ? 'low' : 'ok';
}

export const STOCK_STATUS = {
  ok: { label: 'Disponible', tone: 'success' },
  low: { label: 'Bajo stock', tone: 'warning' },
  out: { label: 'Agotado', tone: 'danger' },
};

export const isSellable = (p) => (p?.type || 'venta') !== 'insumo';

/** Normaliza el formulario de producto antes de guardar (sin stock: se maneja aparte). */
export function cleanProduct(form) {
  const cost = form.cost === '' || form.cost === null || form.cost === undefined ? null : Math.max(0, Number(form.cost) || 0);
  return {
    name: String(form.name || '').trim().slice(0, 120),
    category: String(form.category || '').trim().slice(0, 60) || 'General',
    sku: String(form.sku || '').trim().slice(0, 40),
    type: PRODUCT_TYPES.some((t) => t.value === form.type) ? form.type : 'venta',
    description: String(form.description || '').trim().slice(0, 500),
    price: Math.max(0, Number(form.price) || 0),
    cost,
    minStock: Math.max(0, toInt(form.minStock, 0)),
    image: typeof form.image === 'string' ? form.image.trim() : '',
    commission: cleanCommission(form.commission),
  };
}

/**
 * Agrupa ítems repetidos (mismo producto) y calcula subtotales/total.
 * Con `sellerId`, cada ítem lleva la comisión del vendedor (queda fija en la venta).
 */
export function buildSaleItems(rows, productsById, sellerId = null) {
  const map = new Map();
  for (const r of rows || []) {
    const p = productsById[r.productId];
    const qty = Math.max(0, toInt(r.qty));
    if (!p || qty <= 0) continue;
    const prev = map.get(p.id);
    const price = Math.max(0, Number(r.price ?? p.price) || 0);
    if (prev) prev.qty += qty;
    else map.set(p.id, { productId: p.id, name: p.name, price, qty });
  }
  const items = [...map.values()].map((i) => {
    const item = { ...i, subtotal: Math.round(i.price * i.qty * 100) / 100 };
    if (sellerId) item.commission = lineCommission(productsById[i.productId], sellerId, i);
    return item;
  });
  const total = Math.round(items.reduce((s, i) => s + i.subtotal, 0) * 100) / 100;
  const commissionTotal = Math.round(items.reduce((s, i) => s + (Number(i.commission) || 0), 0) * 100) / 100;
  return { items, total, commissionTotal };
}

export function salesSummary(sales = [], today = todayLocal()) {
  const valid = sales.filter((s) => s.status !== 'void');
  const sum = (list) => list.reduce((acc, s) => acc + (Number(s.total) || 0), 0);
  const todayList = valid.filter((s) => s.date === today);
  return {
    count: valid.length,
    income: sum(valid.filter((s) => s.status === 'paid')),
    pending: sum(valid.filter((s) => s.status === 'pending')),
    todayCount: todayList.length,
    todayIncome: sum(todayList.filter((s) => s.status === 'paid')),
  };
}

// ───────────── Entregas de insumos a profesionales ─────────────

/** Días entre dos fechas 'AAAA-MM-DD' (b - a). null si alguna no es válida. */
export function daysBetween(a, b) {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(String(a || '')) || !re.test(String(b || ''))) return null;
  const [y1, m1, d1] = a.split('-').map(Number);
  const [y2, m2, d2] = b.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

/**
 * Nuevo resumen de duración al registrar una entrega. Lo que se mide es el
 * tiempo entre entregas: la entrega anterior (de prevQty unidades) "duró"
 * los días que pasaron hasta esta, repartidos por unidad.
 * Una entrega con fecha anterior a la última no suma muestra.
 */
export function nextDeliveryStats(prev, { date, qty }) {
  const stats = prev && typeof prev === 'object' ? prev : null;
  const units = Math.max(1, toInt(qty, 1));
  const deliveries = (toInt(stats?.deliveries) || 0) + 1;
  let samples = toInt(stats?.samples) || 0;
  let sumDaysPerUnit = Number(stats?.sumDaysPerUnit) || 0;
  const days = stats?.lastDate ? daysBetween(stats.lastDate, date) : null;
  const sample = days !== null && days >= 0 ? days / Math.max(1, toInt(stats.lastQty, 1)) : null;
  if (sample !== null) { samples += 1; sumDaysPerUnit += sample; }
  const keepLast = stats?.lastDate && days !== null && days < 0;
  return {
    stats: {
      lastDate: keepLast ? stats.lastDate : date,
      lastQty: keepLast ? toInt(stats.lastQty, 1) : units,
      deliveries,
      samples,
      sumDaysPerUnit: Math.round(sumDaysPerUnit * 100) / 100,
    },
    previous: stats?.lastDate ? { date: stats.lastDate, qty: toInt(stats.lastQty, 1), days: days !== null && days >= 0 ? days : null } : null,
  };
}

/** Días promedio que dura una unidad (null si todavía no hay dos entregas). */
export function avgDaysPerUnit(stats) {
  const samples = toInt(stats?.samples);
  if (!samples) return null;
  return Math.round(((Number(stats.sumDaysPerUnit) || 0) / samples) * 10) / 10;
}

export function fmtDays(n) {
  if (n === null || n === undefined) return '—';
  const v = Math.round(Number(n) * 10) / 10;
  return `${Number.isInteger(v) ? v : v.toFixed(1)} ${v === 1 ? 'día' : 'días'}`;
}

/** Monto sugerido a cobrar por una entrega: costo (o precio si no hay costo) × cantidad. */
export function suggestedCharge(product, qty) {
  const unit = product?.cost !== null && product?.cost !== undefined && product?.cost !== '' ? Number(product.cost) : Number(product?.price);
  return Math.round((Number.isFinite(unit) ? unit : 0) * Math.max(0, toInt(qty)) * 100) / 100;
}

/** Saldo que falta descontar de una entrega cobrada. */
export function chargeRemaining(m) {
  if (!m || m.type !== 'entrega' || m.chargePaid) return 0;
  return Math.max(0, Math.round(((Number(m.chargeAmount) || 0) - (Number(m.chargeDeducted) || 0)) * 100) / 100);
}

// ───────────── Comisión por venta de productos ─────────────

export const COMMISSION_TYPES = [
  { value: '%', label: '%' },
  { value: 'Bs', label: 'Bs por unidad' },
];

const cleanRule = (r) => {
  const type = r?.type === 'Bs' ? 'Bs' : '%';
  let value = Math.max(0, Number(r?.value) || 0);
  if (type === '%') value = Math.min(100, value);
  return { type, value: Math.round(value * 100) / 100 };
};

/** Normaliza la comisión del formulario de producto. */
export function cleanCommission(c) {
  const enabled = !!c?.enabled;
  const base = cleanRule(c);
  const overrides = {};
  for (const [proId, r] of Object.entries(c?.overrides || {})) {
    if (!proId || !r) continue;
    if (r.value === '' || r.value === null || r.value === undefined) continue;
    overrides[proId] = cleanRule(r);
  }
  return { enabled, ...base, overrides };
}

/** Regla que aplica a un profesional: la suya si tiene excepción, si no la del producto. */
export function commissionRuleFor(product, professionalId) {
  const c = product?.commission;
  if (!c?.enabled) return null;
  const own = professionalId ? c.overrides?.[professionalId] : null;
  return cleanRule(own || c);
}

/** Comisión de una línea de venta: '%' sobre el subtotal, 'Bs' por unidad. */
export function lineCommission(product, professionalId, { price, qty }) {
  const rule = commissionRuleFor(product, professionalId);
  if (!rule || !professionalId) return 0;
  const units = Math.max(0, toInt(qty));
  const subtotal = (Number(price) || 0) * units;
  const amount = rule.type === '%' ? subtotal * (rule.value / 100) : rule.value * units;
  return Math.round(amount * 100) / 100;
}

export const describeRule = (rule) => (rule ? (rule.type === '%' ? `${rule.value}%` : `${rule.value} Bs c/u`) : 'Sin comisión');
