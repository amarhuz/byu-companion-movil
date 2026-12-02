// Cuánto de una tarea ya está hecho dentro de la extensión, como fracción 0..1. Sirve para el
// estado de cada tarea en la lista ("En progreso · 40 %", "Lista para subir"; antes, para que
// Hoy descontara lo avanzado: Hoy se quitó el 28-11).
//
// Reparto del esfuerzo de una tarea escrita: entender 10 %, responder las preguntas 60 %,
// campos del entregable revisados 10 %, traducido 10 %, descargado 10 %.

// Lo que se tradujo corresponde al español de ahora (la misma huella que usa el entregable).
export const esHash = (c) => JSON.stringify([c?.campos || {}, c?.tablas || {}]);

export function avanceDe(extract) {
  if (!extract || !['Tarea', 'Discusión'].includes(extract.kind)) return 0;
  // Tarea de archivo (Excel): preguntas leidas 30 %, archivo creado 90 % ("Lista para subir", como
  // un Word traducido; antes 80 %: se quedaba en "En progreso"), descargado 100 %.
  if (extract.preguntas?.modo === 'archivo') return extract.filled ? 1 : extract.archivo ? 0.9 : 0.3;
  const q = extract.preguntas?.lista || [];
  const r = extract.respuestas || {};
  if (!q.length) return extract.briefing ? 0.05 : 0;
  // En el juego (02-10) las respuestas vienen con lo recomendado desde que se prepara: lo
  // que cuenta es si ya jugo (a medias) o pulso Escribir (hecho).
  const juego = extract.preguntas?.modo === 'juego';
  // Escribir que no llega a escribir (le faltaba algo) no cuenta como respondido.
  // Con el encargo para Claude Code preparado (presentación o Excel, 02-12), Responder está hecho:
  // aceptar las opciones tal como vienen también vale.
  const answered = juego ? (extract.campos?.es || extract.encargo ? 1 : extract.juego?.toques || extract.juego?.medida ? 0.5 : 0) : extract.encargo ? 1 : q.filter((p) => String(r[p.id] || '').trim()).length / q.length;
  let f = 0.1 + 0.6 * answered;
  if (extract.encargo) return 0.8; // "Encargo listo": lo que queda (el archivo) se hace en Claude Code
  if (extract.campos?.es) f += 0.1;
  // Traducido cuenta solo si es el español de ahora: si cambió, falta traducir (no "Lista para subir").
  if (extract.campos?.en && extract.campos.enOf === esHash(extract.campos.es)) f += 0.1;
  if (extract.filled) f += 0.1;
  return Math.min(1, Math.round(f * 100) / 100);
}
