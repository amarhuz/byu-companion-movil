// La sección se identifica por el ID de Canvas. El nombre puede coincidir entre dos aulas.
export function catalogo(cursos, filas) {
  const porId = new Map(cursos.map(c => [String(c.id), c]));
  for (const f of filas) {
    const id = String(f.courseId || '');
    if (id && !porId.has(id)) porId.set(id, { id, name: f.course || id });
  }
  const lista = [...porId].map(([id, c]) => {
    const m = (c.code + ' ' + c.name).match(/\b([a-z]{2,8})[ -]?(\d{2,4}[a-z]?)\b(?:[.-]0*(\d+)\b)?/i);
    return { id, name: c.name, code: m ? m[1].toUpperCase() + ' ' + m[2] : c.name.slice(0, 22), section: m?.[3] || c.name.match(/(?:section|sección|\bS)\s*0*(\d+)\b/i)?.[1] };
  });
  return lista.map(c => {
    const iguales = lista.filter(x => x.code === c.code);
    const unico = c.section && iguales.filter(x => x.section === c.section).length === 1;
    const label = c.code + (iguales.length === 1 ? '' : unico ? ' · S' + c.section : ' · #' + c.id);
    return { ...c, label };
  }).sort((a,b) => a.label.localeCompare(b.label, 'es', { numeric: true }));
}

export function tituloBreve(titulo) {
  const m = /^W(\d{1,2})\s+(?:Application Activity\s*[:-]\s*)?(.+)$/i.exec(titulo);
  return m ? { semana: 'Semana ' + Number(m[1]), titulo: m[2] } : { titulo };
}

export const asunto = t => String(t || '').replace(/^(?:\s*(?:re|fw|fwd|rv|res)\s*:\s*)+/i, '').trim() || '(sin asunto)';
