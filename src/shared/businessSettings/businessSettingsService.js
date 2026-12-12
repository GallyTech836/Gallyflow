import { doc, setDoc } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { normalizeBusinessSettings } from './businessSettingsModel';
import { normalizeServiceCategories } from '../services/serviceCategoriesModel';

// === PERSISTENCIA DE businessSettings ===
// Vive dentro de negocios/{negocioId}.businessSettings — nunca se crea
// colección nueva. Se normaliza antes de guardar, igual que heroConfig.

export async function saveBusinessSettings(negocioId, data) {
  if (!negocioId) {
    throw new Error('negocioId es requerido para guardar businessSettings.');
  }
  const clean = normalizeBusinessSettings(data);
  // Las categorías de servicios se guardan aparte (saveServiceCategories):
  // un formulario con datos viejos no debe pisarlas.
  const { serviceCategories, ...rest } = clean;
  const ref = doc(db, 'negocios', negocioId);
  await setDoc(ref, { businessSettings: rest }, { merge: true });
  return { ...rest, serviceCategories };
}

/** Guarda solo la lista de categorías de servicios (salón). */
export async function saveServiceCategories(negocioId, categories) {
  if (!negocioId) throw new Error('negocioId es requerido para guardar las categorías.');
  const clean = normalizeServiceCategories(categories);
  await setDoc(doc(db, 'negocios', negocioId), { businessSettings: { serviceCategories: clean } }, { merge: true });
  return clean;
}
