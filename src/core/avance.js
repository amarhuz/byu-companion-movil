// Cuánto de una tarea ya está hecho dentro de la extensión, como fracción 0..1. Sirve para el
// estado de cada tarea en la lista ("En progreso · 40 %", "Lista para subir"; antes, para que
// Hoy descontara lo avanzado: Hoy se quitó el 28-11).
//
// Reparto del esfuerzo de una tarea escrita: entender 10 %, responder las preguntas 60 %,
// campos del entregable revisados 10 %, traducido 10 %, descargado 10 %.

// Lo que se tradujo corresponde al español de ahora (la misma huella que usa el entregable).
export const esHash = (c) => JSON.stringify([c?.campos || {}, c?.tablas || {}]);

export function inglesVigente(data) {
  const c = data?.campos;
  return !!(c?.es && c.en && c.enOf === esHash(c.es));
}

export function respuestasExcel(data) {
  return (data.preguntas?.lista || []).map((p) => ({
    name: p.texto, text: (data.respuestas?.[p.id] || '').trim() || p.sugerencia
  })).filter((a) => a.text);
}

// La traducción, el documento, la estimación y la copia son pasos distintos.
// La fecha de creación identifica la versión incluso si se reutiliza el nombre.
export function entregaVigente(data) {
  if (!data || data.encargo) return false;
  if (data.archivo) return !data.archivo.de || data.archivo.de === JSON.stringify(respuestasExcel(data));
  return !!(data.delivery && inglesVigente(data) && data.delivery.sig === esHash(data.campos.en));
}

export function vigentePara(data, registro) {
  if (!registro || !entregaVigente(data)) return false;
  const version = (data.archivo || data.delivery).at;
  if (!Number.isFinite(version) || version <= 0) return false;
  // Registros anteriores a sourceAt: sin fechas fiables, volver a descargar o estimar.
  return registro.sourceAt != null ? registro.sourceAt === version
    : Number.isFinite(registro.at) && registro.at >= version;
}

export function estadoEntregable(data) {
  if (data?.encargo) return 'Continuar en el Mac';
  if (entregaVigente(data)) {
    const texto = !data.archivo && !data.delivery.name;
    if (vigentePara(data, data.filled)) return texto ? (data.campos.noSlots ? 'Pegar en Word' : 'Pegar en Canvas') : 'Lista para subir';
    return texto ? 'Copiar texto' : 'Descargar archivo';
  }
  if (data?.archivo) return 'Actualizar archivo';
  if (data?.campos?.en) return 'Traducir los cambios';
  if (data?.campos?.es) return 'Revisar borrador';
  return '';
}

export function avanceDe(extract) {
  if (!extract || !['Tarea', 'Discusión'].includes(extract.kind)) return 0;
  if (extract.encargo) return 0.8;
  if (extract.preguntas?.modo === 'archivo') return vigentePara(extract, extract.filled) ? 1 : entregaVigente(extract) ? 0.9 : 0.3;
  const q = extract.preguntas?.lista || [];
  const r = extract.respuestas || {};
  if (!q.length) return extract.briefing ? 0.05 : 0;
  // En el juego (02-10) las respuestas vienen con lo recomendado desde que se prepara: lo
  // que cuenta es si ya jugo (a medias) o pulso Escribir (hecho).
  const juego = extract.preguntas?.modo === 'juego';
  // Escribir que no llega a escribir (le faltaba algo) no cuenta como respondido.
  const answered = juego ? (extract.campos?.es ? 1 : extract.juego?.toques || extract.juego?.medida ? 0.5 : 0) : q.filter((p) => String(r[p.id] || '').trim()).length / q.length;
  let f = 0.1 + 0.6 * answered;
  if (extract.campos?.es) f += 0.1;
  if (inglesVigente(extract)) f += 0.1;
  if (vigentePara(extract, extract.filled)) f += 0.1;
  return Math.min(1, Math.round(f * 100) / 100);
}
