// UnseenDaysBar.jsx
//
// Aviso arriba de la agenda con los días que tienen citas nuevas sin ver
// (los que no están a la vista). Tocar un día lo abre en la agenda.

const DIAS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

function etiqueta(dateStr, today) {
  if (dateStr === today) return 'Hoy';
  const d = new Date(`${dateStr}T00:00:00`);
  const manana = new Date(`${today}T00:00:00`);
  manana.setDate(manana.getDate() + 1);
  if (d.getTime() === manana.getTime()) return 'Mañana';
  return `${DIAS[d.getDay()]} ${d.getDate()}`;
}

export default function UnseenDaysBar({ byDate = {}, today, hiddenDates = [], onOpenDate }) {
  const dias = Object.keys(byDate).filter((d) => !hiddenDates.includes(d)).sort();
  if (!dias.length) return null;
  const total = dias.reduce((s, d) => s + byDate[d], 0);
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-nexus-border bg-nexus-surface px-3 py-2" role="status">
      <span className="text-sm font-semibold text-nexus-text">
        {total === 1 ? '1 reserva nueva' : `${total} reservas nuevas`}
      </span>
      {dias.map((d) => (
        <button
          key={d}
          type="button"
          onClick={() => onOpenDate?.(d)}
          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-nexus-border bg-nexus-background px-3 text-xs font-semibold text-nexus-text hover:border-nexus-primary cursor-pointer"
          aria-label={`Ver ${etiqueta(d, today)}: ${byDate[d]} nuevas`}
        >
          {etiqueta(d, today)}
          <span className="min-w-5 h-5 px-1 inline-flex items-center justify-center rounded-full bg-nexus-primary text-white nx-num">{byDate[d]}</span>
        </button>
      ))}
    </div>
  );
}
