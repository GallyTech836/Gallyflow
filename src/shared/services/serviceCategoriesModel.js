// Categorías de servicios (Cortes, Color, Tratamientos…).
//
// Solo para el tipo de negocio «salón de belleza». Viven en
// negocios/{id}.businessSettings.serviceCategories = [{ id, name }] (el orden
// del arreglo es el orden en que se muestran) y cada servicio guarda
// `categoryId`. El campo viejo `category` («Tratamiento»/«Estilo») no se toca:
// es otra cosa (pestañas Públicos/Internos del admin).
//
// Copia en backend/services/assistantEngine/serviceCategories.js (mismo
// criterio que availability.js): si cambias la lógica, cambia las dos.

export const CATEGORY_BUSINESS_TYPES = ['salon'];
export const MAX_CATEGORIES = 20;
export const MAX_CATEGORY_NAME = 30;
export const OTHER_CATEGORY_ID = '__otros';
export const OTHER_CATEGORY_NAME = 'Otros';

// Sugerencias para un salón que todavía no creó ninguna.
export const SUGGESTED_SALON_CATEGORIES = ['Cortes', 'Color', 'Tratamientos', 'Peinados', 'Uñas', 'Maquillaje', 'Depilación'];

/** true si el tipo de negocio usa categorías de servicios. */
export function categoriesEnabledFor(businessType) {
  return CATEGORY_BUSINESS_TYPES.includes(businessType);
}

const cleanName = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, MAX_CATEGORY_NAME) : '');

/** Lista limpia: nombres sin espacios sobrantes, sin repetidos (por id ni por nombre). */
export function normalizeServiceCategories(raw) {
  if (!Array.isArray(raw)) return [];
  const ids = new Set();
  const names = new Set();
  const out = [];
  for (const c of raw) {
    const id = typeof c?.id === 'string' ? c.id.trim().slice(0, 40) : '';
    const name = cleanName(c?.name);
    const key = name.toLowerCase();
    if (!id || !name || id === OTHER_CATEGORY_ID || ids.has(id) || names.has(key)) continue;
    ids.add(id);
    names.add(key);
    out.push({ id, name });
    if (out.length >= MAX_CATEGORIES) break;
  }
  return out;
}

/** Id nuevo, corto y legible: «color-k3f9». */
export function newCategoryId(name, rnd = Math.random) {
  const slug = String(name || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    .slice(0, 20) || 'cat';
  return `${slug}-${Math.floor(rnd() * 36 ** 4).toString(36).padStart(4, '0')}`;
}

/**
 * Agrega una categoría (devuelve { categories, category } o { error }).
 * No permite nombres vacíos, repetidos ni pasar el máximo.
 */
export function addCategory(categories, name, rnd = Math.random) {
  const list = normalizeServiceCategories(categories);
  const clean = cleanName(name);
  if (!clean) return { error: 'Escribe un nombre.' };
  if (clean.toLowerCase() === OTHER_CATEGORY_NAME.toLowerCase()) return { error: `«${OTHER_CATEGORY_NAME}» ya existe para los servicios sin categoría.` };
  if (list.some((c) => c.name.toLowerCase() === clean.toLowerCase())) return { error: 'Ya existe una categoría con ese nombre.' };
  if (list.length >= MAX_CATEGORIES) return { error: `Máximo ${MAX_CATEGORIES} categorías.` };
  const category = { id: newCategoryId(clean, rnd), name: clean };
  return { categories: [...list, category], category };
}

/**
 * Agrupa servicios por categoría, en el orden de las categorías. Los servicios
 * sin categoría (o con una que ya se borró) van al final en «Otros».
 * Las categorías sin servicios no aparecen.
 *
 * Devuelve null si no vale la pena agrupar (no hay categorías o todo cae en
 * un solo grupo): ahí se muestra la lista normal, como antes.
 */
export function groupServicesByCategory(services, categories) {
  const list = normalizeServiceCategories(categories);
  if (!list.length || !Array.isArray(services) || !services.length) return null;
  const byId = new Map(list.map((c) => [c.id, { id: c.id, name: c.name, services: [] }]));
  const otros = { id: OTHER_CATEGORY_ID, name: OTHER_CATEGORY_NAME, services: [] };
  for (const s of services) {
    const g = byId.get(s?.categoryId);
    (g || otros).services.push(s);
  }
  const groups = [...byId.values(), otros].filter((g) => g.services.length > 0);
  return groups.length > 1 ? groups : null;
}

/** Nombre de la categoría de un servicio ('' si no tiene o ya no existe). */
export function categoryNameOf(service, categories) {
  const c = normalizeServiceCategories(categories).find((x) => x.id === service?.categoryId);
  return c ? c.name : '';
}
