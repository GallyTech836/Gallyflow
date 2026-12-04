import { useState } from 'react';
import { DURATION_MIN, DURATION_MAX, DURATION_PRESETS, formatDuration } from '../services/serviceDuration';

const CUSTOM = 'custom';
const inputCls = 'w-full bg-nexus-background border border-nexus-border rounded-lg text-nexus-text outline-none focus:border-nexus-primary font-bold font-sans px-3 h-10 text-base sm:text-sm';

// Selector de duración: opciones rápidas + "Otra duración" con minutos libres.
// Si el valor guardado no es una opción rápida (ej. 40), abre directo en "Otra".
export default function DurationField({ value, onChange, className = '' }) {
  const isPreset = DURATION_PRESETS.includes(Number(value));
  const [custom, setCustom] = useState(!isPreset && value !== '' && value != null);
  const showCustom = custom || (!isPreset && value !== '' && value != null);

  return (
    <div className={`flex gap-2 ${className}`}>
      <select
        required
        value={showCustom ? CUSTOM : String(value)}
        onChange={(e) => {
          if (e.target.value === CUSTOM) { setCustom(true); return; }
          setCustom(false);
          onChange(e.target.value);
        }}
        className={inputCls}
      >
        {DURATION_PRESETS.map((d) => <option key={d} value={String(d)}>{formatDuration(d)}</option>)}
        <option value={CUSTOM}>Otra duración…</option>
      </select>
      {showCustom && (
        <div className="relative w-28 shrink-0">
          <input
            type="number"
            inputMode="numeric"
            min={DURATION_MIN}
            max={DURATION_MAX}
            step={1}
            required
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className={`${inputCls} pr-11 nx-num`}
            aria-label="Duración en minutos"
          />
          <span className="absolute inset-y-0 right-0 pr-3 flex items-center text-xs font-bold text-nexus-text-muted select-none">min</span>
        </div>
      )}
    </div>
  );
}
