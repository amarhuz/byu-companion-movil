// El orden de lo pendiente en Tareas. Vivía en hoy.js junto al reparto del día; Hoy se quitó el
// 28-11 (Daniel: en la práctica trabaja desde la lista, adelantando o atrasándose) y de aquel
// archivo solo quedan estas dos piezas.

// Medianoche local del día en que cae `ms` (número o fecha en texto).
export function dayStart(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// Orden de trabajo: primero por fecha de entrega, luego por curso, luego por la posición
// en el módulo (los que no están en el módulo, al final de su bloque), luego por título.
export function sortWork(items) {
  return [...items].sort((a, b) =>
    dayStart(a.due) - dayStart(b.due)
    || String(a.courseId || '').localeCompare(String(b.courseId || ''))
    || (a.orden ?? 1e9) - (b.orden ?? 1e9)
    || String(a.title || '').localeCompare(String(b.title || ''))
  );
}
