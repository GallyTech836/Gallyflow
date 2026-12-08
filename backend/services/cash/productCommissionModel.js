// productCommissionModel.js — Lógica pura (sin Firestore) de las comisiones
// por venta de productos y de los insumos entregados que se cobran al
// profesional. La usan el pago de comisiones (cashService) y la vista del
// profesional (GET /staff/product-commissions).
//
// Datos (ver src/admin/inventory/inventoryModel.js):
//   ventas/{id}: sellerId, sellerName, items[].commission, commissionTotal,
//                commissionPaid, status 'paid'|'pending'|'void', date
//   movimientosInventario/{id} type 'entrega': professionalId, date,
//                chargeAmount, chargeDeducted, chargePaid, chargeWaived

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** ¿La venta genera comisión pendiente para este profesional en el periodo? */
export function isPayableSale(v, { barberId, startDate, endDate }) {
  if (!v || v.sellerId !== barberId) return false;
  if (v.status !== 'paid') return false; // por cobrar o anulada: todavía no
  if (v.commissionPaid) return false;
  if (!(Number(v.commissionTotal) > 0)) return false;
  return !!v.date && v.date >= startDate && v.date <= endDate;
}

/** Saldo pendiente de descontar de una entrega cobrada. */
export function chargeRemaining(m) {
  if (!m || m.type !== 'entrega' || m.chargePaid || m.chargeWaived) return 0;
  return Math.max(0, round2((Number(m.chargeAmount) || 0) - (Number(m.chargeDeducted) || 0)));
}

/** Entregas con saldo por descontar hasta `endDate`, la más antigua primero. */
export function pendingCharges(movs, { barberId, endDate }) {
  return (movs || [])
    .filter((m) => m?.professionalId === barberId && chargeRemaining(m) > 0 && (!endDate || !m.date || m.date <= endDate))
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
}

/**
 * Reparte el descuento de insumos sobre lo que hay para pagar. Nunca deja el
 * pago en negativo: lo que no alcanza queda pendiente para el próximo pago.
 * -> { deducted, items: [{ id, productName, amount, paidOff }] }
 */
export function planDeductions(charges, available) {
  let left = round2(Math.max(0, available));
  const items = [];
  for (const m of charges || []) {
    if (left <= 0) break;
    const rem = chargeRemaining(m);
    if (rem <= 0) continue;
    const amount = round2(Math.min(rem, left));
    left = round2(left - amount);
    items.push({ id: m.id, productName: m.productName || '', qty: Math.abs(Number(m.qty) || 0), date: m.date || null, amount, paidOff: amount >= rem });
  }
  return { deducted: round2(items.reduce((s, i) => s + i.amount, 0)), items };
}

/** Línea de venta para mostrar al profesional (sin datos del cliente ni del pago). */
export function saleView(id, v) {
  return {
    id,
    date: v.date || null,
    items: (Array.isArray(v.items) ? v.items : [])
      .filter((i) => Number(i.commission) > 0)
      .map((i) => ({ name: i.name || '', qty: Number(i.qty) || 0, commission: round2(i.commission) })),
    commissionTotal: round2(v.commissionTotal),
    paid: !!v.commissionPaid,
  };
}
