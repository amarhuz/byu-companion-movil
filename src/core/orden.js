// El orden de lo pendiente en Tareas. Vivía en hoy.js junto al reparto del día; Hoy se quitó el
// 28-11 (Daniel: en la práctica trabaja desde la lista, adelantando o atrasándose) y de aquel
// archivo solo quedan estas dos piezas.

// Medianoche local del día en que cae `ms` (número o fecha en texto).
export function dayStart(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// Orden de trabajo: primero por instante de entrega, luego por curso, luego por la posición
// en el módulo (los que no están en el módulo, al final de su bloque), luego por título.
export function sortWork(items) {
  return [...items].sort((a, b) =>
    Date.parse(a.due) - Date.parse(b.due)
    || String(a.courseId || '').localeCompare(String(b.courseId || ''))
    || (a.orden ?? 1e9) - (b.orden ?? 1e9)
    || String(a.title || '').localeCompare(String(b.title || ''))
  );
}

// Día de calendario local, independiente de que entre dos medianoches haya 23, 24 o 25 h.
function fechaLocal(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5;
}

const reloj = new Intl.DateTimeFormat('es', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const MIN = 60000;

// La lista y el detalle comparten el reloj. La fecha absoluta manda. Solo se
// añade una cuenta atrás durante la última hora, incluso si cruza la medianoche.
export function plazo(due, now = Date.now()) {
  if (!Number.isFinite(due)) return null;
  const hora = reloj.format(due);
  const falta = due - now;
  const dias = fechaLocal(now) - fechaLocal(due);
  const late = falta <= 0;
  let aviso = '';
  if (late) aviso = dias === 0 ? 'venció hoy' : dias === 1 ? 'venció ayer' : `venció hace ${dias} días`;
  else if (falta < MIN) aviso = 'menos de 1 min';
  else if (falta <= 60 * MIN) {
    const minutos = Math.ceil(falta / MIN);
    aviso = falta % MIN ? `menos de ${minutos} min` : minutos === 1 ? 'falta 1 min' : `faltan ${minutos} min`;
  }
  return { hora, aviso, late, hoy: dias === 0, diasRestantes: -dias };
}

// Programar solo el siguiente cambio visible. No consulta Canvas.
export function proximoCambio(due, now) {
  const manana = new Date(now);
  manana.setHours(24, 0, 0, 0);
  const falta = due - now;
  if (!(falta > 0)) return manana.getTime();
  if (falta > 60 * MIN) return Math.min(manana.getTime(), due - 60 * MIN);
  if (falta < MIN) return Math.min(manana.getTime(), due);
  return Math.min(manana.getTime(), now + (falta % MIN || 1));
}
