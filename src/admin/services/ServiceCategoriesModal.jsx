import { useState } from 'react';
import { ArrowUp, ArrowDown, Trash2, Plus } from 'lucide-react';
import { Modal, Button, IconButton, Input } from '../../shared/ui';
import {
  addCategory,
  normalizeServiceCategories,
  MAX_CATEGORY_NAME,
  SUGGESTED_SALON_CATEGORIES,
} from '../../shared/services/serviceCategoriesModel';

/**
 * Crear, renombrar, ordenar y borrar las categorías de servicios (salón).
 * Trabaja sobre un borrador y guarda todo junto con «Guardar».
 * Al borrar una categoría sus servicios quedan sin categoría (los limpia el
 * padre en onSave), no se borra ningún servicio.
 */
export default function ServiceCategoriesModal({ categories, services = [], onClose, onSave }) {
  const [draft, setDraft] = useState(() => normalizeServiceCategories(categories));
  const [newName, setNewName] = useState('');
  const [error, setError] = useState('');

  const countOf = (id) => services.filter((s) => s?.categoryId === id).length;
  const suggestions = SUGGESTED_SALON_CATEGORIES.filter(
    (n) => !draft.some((c) => c.name.toLowerCase() === n.toLowerCase()),
  );

  const add = (name) => {
    const r = addCategory(draft, name);
    if (r.error) { setError(r.error); return; }
    setDraft(r.categories);
    setNewName('');
    setError('');
  };

  const rename = (id, name) => setDraft((d) => d.map((c) => (c.id === id ? { ...c, name: name.slice(0, MAX_CATEGORY_NAME) } : c)));
  const move = (i, dir) => setDraft((d) => {
    const j = i + dir;
    if (j < 0 || j >= d.length) return d;
    const next = [...d];
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  });
  const remove = (id) => setDraft((d) => d.filter((c) => c.id !== id));

  const save = async () => {
    if (draft.some((c) => !c.name.trim())) { setError('Hay una categoría sin nombre.'); return; }
    const names = draft.map((c) => c.name.trim().toLowerCase());
    if (new Set(names).size !== names.length) { setError('Hay dos categorías con el mismo nombre.'); return; }
    await onSave(draft);
  };

  return (
    <Modal
      title="Categorías de servicios"
      description="Así se agrupan en el link de reservas y en WhatsApp."
      onClose={onClose}
      footer={(
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancelar</Button>
          <Button onClick={save}>Guardar</Button>
        </div>
      )}
    >
      <div className="space-y-4">
        {draft.length > 0 ? (
          <ul className="rounded-xl border border-nexus-border divide-y divide-nexus-border">
            {draft.map((c, i) => (
              <li key={c.id} className="flex items-center gap-1.5 px-2 py-1.5">
                <Input
                  value={c.name}
                  onChange={(e) => { rename(c.id, e.target.value); setError(''); }}
                  aria-label={`Nombre de la categoría ${i + 1}`}
                  className="flex-1 min-w-0"
                />
                <span className="w-8 shrink-0 text-center text-xs text-nexus-text-muted nx-num" title="Servicios en esta categoría">{countOf(c.id)}</span>
                <IconButton icon={ArrowUp} label={`Subir ${c.name}`} onClick={() => move(i, -1)} disabled={i === 0} />
                <IconButton icon={ArrowDown} label={`Bajar ${c.name}`} onClick={() => move(i, 1)} disabled={i === draft.length - 1} />
                <IconButton icon={Trash2} tone="danger" label={`Borrar ${c.name}`} onClick={() => remove(c.id)} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-nexus-text-secondary">
            Todavía no hay categorías. Mientras no crees ninguna, los servicios se muestran en una sola lista, como siempre.
          </p>
        )}

        <form
          className="flex gap-2"
          onSubmit={(e) => { e.preventDefault(); add(newName); }}
        >
          <Input
            value={newName}
            onChange={(e) => { setNewName(e.target.value); setError(''); }}
            placeholder="Cortes"
            maxLength={MAX_CATEGORY_NAME}
            aria-label="Nueva categoría"
            className="flex-1 min-w-0"
          />
          <Button type="submit" variant="secondary" icon={Plus}>Agregar</Button>
        </form>

        {suggestions.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {suggestions.map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => add(n)}
                className="h-8 rounded-full border border-nexus-border px-3 text-xs font-medium text-nexus-text-secondary hover:bg-nexus-surface-hover cursor-pointer"
              >
                + {n}
              </button>
            ))}
          </div>
        )}

        {error && <p role="alert" className="text-xs text-nexus-error-text">{error}</p>}

        <p className="text-xs text-nexus-text-muted">
          Si borras una categoría, sus servicios quedan sin categoría y aparecen en «Otros».
        </p>
      </div>
    </Modal>
  );
}
