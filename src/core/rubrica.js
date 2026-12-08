// La rúbrica, sin DOM: lo que sirve igual al estimar la nota, al leer la del grader y en el encargo.

// Crédito extra (08-12, W07 Giving Back de PC 102: 5 + 5 de la tarea y tres criterios de 2 "Extra
// Credit / No Extra Credit"). Suman por encima de los puntos de la tarea: no ganarlos no es que
// falte algo. Se reconoce por el nombre del criterio o porque todos sus niveles lo dicen.
const EXTRA = /\b(extra[- ]?credit|bonus|cr[ée]dito extra|puntos? extra)\b/i;
export const esExtra = (r) => EXTRA.test(String(r?.criterio || ''))
  || ((r?.niveles || []).length > 0 && r.niveles.every((n) => EXTRA.test(`${n.texto || ''} ${n.nombre || ''}`)));

// La nota estimada, con el extra aparte: { got, max } de la tarea (sin los criterios extra) y
// { extraGot, extraMax }. Sin crédito extra, el total tal como se estimó.
export function notaDe(rubric = [], g) {
  if (!g?.rows) return null;
  const rub = rubric || [];
  if (!rub.some(esExtra)) return { got: +g.total?.got || 0, max: +g.total?.max || 0, extraGot: 0, extraMax: 0, comment: g.total?.comment || '' };
  const suma = (extra) => g.rows.filter((r) => rub[r.i] && esExtra(rub[r.i]) === extra).reduce((n, r) => n + (+r.got || 0), 0);
  const tope = (extra) => rub.filter((r) => esExtra(r) === extra).reduce((n, r) => n + (+r.puntos || 0), 0);
  return { got: suma(false), max: tope(false), extraGot: suma(true), extraMax: tope(true), comment: g.total?.comment || '' };
}

// La línea bajo la cifra cuando la tarea está completa: el extra, si lo hay, dicho como lo que es.
export function lineaCompleta(n) {
  if (!n?.extraMax) return 'Todo al máximo.';
  if (n.extraGot >= n.extraMax) return 'Completa, y con todos los puntos extra.';
  if (n.extraGot > 0) return `Completa, y ${n.extraGot} de ${n.extraMax} puntos extra.`;
  return 'Completa. Los puntos extra son opcionales.';
}
