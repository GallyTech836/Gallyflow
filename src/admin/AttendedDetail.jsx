// AttendedDetail.jsx — Contenido de «Ver detalle» de la tarjeta «Citas atendidas»
// del Dashboard (Admin).
//
// Explica por qué «atendidas» no coincide con «agendadas»:
//  - Sin finalizar: citas del periodo que no están completadas (tocar una la abre).
//  - Atendidas sin número: citas completadas cuyo cliente no tiene teléfono.
//    No cambian el conteo; sirven para recordar anotar el número al agendar.

import AppointmentStatusBadge from '../shared/appointments/AppointmentStatusBadge';

const SIN_NUMERO = new Set(['', 'n/a', 'no especificado', 'sin-telefono']);

export function hasNoPhone(cita) {
  if (cita?.clientId === 'sin-telefono') return true;
  const tel = String(cita?.clientPhone ?? '').trim().toLowerCase();
  return SIN_NUMERO.has(tel) || !/[0-9]/.test(tel);
}

const byDateTime = (a, b) => `${a?.date || ''} ${a?.time || ''}`.localeCompare(`${b?.date || ''} ${b?.time || ''}`);

function Row({ cita, proName, onClick, children }) {
  const content = (
    <>
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold text-nexus-text">{cita?.clientName || 'Sin nombre'}</p>
        <p className="truncate text-xs text-nexus-text-secondary nx-num">
          {cita?.date} · {cita?.time}{proName ? ` · ${proName}` : ''}
        </p>
      </div>
      {children}
    </>
  );
  const cls = 'flex w-full items-center justify-between gap-3 rounded-lg border border-nexus-border bg-nexus-background p-3 text-left';
  return onClick
    ? <button type="button" onClick={onClick} className={`${cls} hover:border-nexus-primary`}>{content}</button>
    : <div className={cls}>{content}</div>;
}

/**
 * props:
 *  reservations  citas del periodo SIN canceladas
 *  professionals lista de profesionales (para el nombre)
 *  terms         { t, tl, g } del perfil de negocio
 *  onOpen(cita)  abre la cita para editarla
 */
export default function AttendedDetail({ reservations = [], professionals = [], terms, onOpen }) {
  const { tl, g } = terms;
  const proName = (c) => {
    const id = c?.professionalId || c?.barberId;
    if (!id || id === 'pending') return 'Sin asignar';
    return professionals.find(p => p?.id === id)?.name || '';
  };

  const pendientes = reservations.filter(c => c?.status !== 'completed').sort(byDateTime);
  const sinNumero = reservations.filter(c => c?.status === 'completed' && hasNoPhone(c)).sort(byDateTime);

  if (pendientes.length === 0 && sinNumero.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-nexus-text-muted">
        {g('appointment', 'Todos los', 'Todas las')} {tl('appointments')} del periodo están {g('appointment', 'atendidos', 'atendidas')} y con número de teléfono.
      </p>
    );
  }

  return (
    <div className="space-y-5">
      <section>
        <p className="text-sm font-semibold text-nexus-text nx-num">Sin finalizar ({pendientes.length})</p>
        {pendientes.length === 0 ? (
          <p className="mt-1 text-xs text-nexus-text-muted">{g('appointment', 'Todos los', 'Todas las')} {tl('appointments')} agendad{g('appointment', 'os', 'as')} ya se finalizaron.</p>
        ) : (
          <>
            <p className="mt-1 text-xs text-nexus-text-secondary">
              No suman en ventas ni comisiones. Toca {g('appointment', 'uno', 'una')} para finalizarl{g('appointment', 'o', 'a')} o cancelarl{g('appointment', 'o', 'a')}.
            </p>
            <div className="mt-2 space-y-2">
              {pendientes.map(c => (
                <Row key={c.id} cita={c} proName={proName(c)} onClick={onOpen ? () => onOpen(c) : null}>
                  <AppointmentStatusBadge status={c.status} className="shrink-0" />
                </Row>
              ))}
            </div>
          </>
        )}
      </section>

      {sinNumero.length > 0 && (
        <section>
          <p className="text-sm font-semibold text-nexus-text nx-num">{g('appointment', 'Atendidos', 'Atendidas')} sin número de teléfono ({sinNumero.length})</p>
          <p className="mt-1 text-xs text-nexus-text-secondary">
            Ya cuentan como {g('appointment', 'atendidos', 'atendidas')}. Anota el número al agendar para reconocer {g('client', 'al', 'a la')} {tl('client')} en su próxima visita.
          </p>
          <div className="mt-2 space-y-2">
            {sinNumero.map(c => <Row key={c.id} cita={c} proName={proName(c)} />)}
          </div>
        </section>
      )}
    </div>
  );
}
