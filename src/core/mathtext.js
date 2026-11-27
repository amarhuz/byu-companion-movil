// Formulas en LaTeX (las lecciones de matematicas del Resource Center usan MathJax:
// \(3 + 2 \times 4\), \begin{align*}…\end{align*}) a texto normal: 3 + 2 × 4, 5², √9, a/b,
// y los pasos alineados como bloque. Puro. Se aplica al extraer y al pintar, asi vale
// tambien para lo ya guardado. Cubre lo que usa PC101 (orden de operaciones, propiedad
// distributiva, terminos semejantes, ecuaciones, porcentajes); lo que no reconoce se deja.

const SUP = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '-': '⁻', '+': '⁺', 'n': 'ⁿ', 'x': 'ˣ' };
const SUB = { '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉' };
const script = (s, map) => [...s].every((c) => map[c]) ? [...s].map((c) => map[c]).join('') : null;

// El contenido de un grupo {…} con llaves anidadas, desde `from` (la llave de apertura).
function group(s, from) {
  if (s[from] !== '{') return null;
  let depth = 0;
  for (let i = from; i < s.length; i++) {
    if (s[i] === '{') depth++;
    else if (s[i] === '}') { depth--; if (!depth) return { inner: s.slice(from + 1, i), end: i + 1 }; }
  }
  return null;
}

// Sustituye \cmd{a}{b}… con una funcion que recibe los grupos.
function replaceCmd(s, cmd, nGroups, fn) {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const at = s.indexOf(cmd, i);
    if (at < 0) { out += s.slice(i); break; }
    out += s.slice(i, at);
    let p = at + cmd.length;
    const groups = [];
    for (let g = 0; g < nGroups; g++) {
      while (s[p] === ' ') p++;
      const gr = group(s, p);
      if (!gr) break;
      groups.push(gr.inner);
      p = gr.end;
    }
    if (groups.length < nGroups) { out += s.slice(at, at + cmd.length); i = at + cmd.length; continue; }
    out += fn(...groups.map((g) => tex(g)));
    i = p;
  }
  return out;
}

const wrap = (t) => (/[+\-×÷·/ ]/.test(t.trim()) ? `(${t.trim()})` : t.trim());

// Una expresion (sin delimitadores) a texto.
export function tex(src) {
  let s = String(src || '').replace(/\\[()[\]]/g, ''); // delimitadores anidados en un \text{…}
  // Anotaciones de los pasos: \color{navy}\small\text{Multiply first} → «Multiply first»
  s = replaceCmd(s, '\\color', 1, () => '');
  s = s.replace(/\\(small|large|tiny|displaystyle|textstyle|mathrm|mathbf|bf|it)\b/g, '');
  s = replaceCmd(s, '\\text', 1, (t) => t);
  s = replaceCmd(s, '\\textbf', 1, (t) => t);
  s = replaceCmd(s, '\\frac', 2, (a, b) => `${wrap(a)}/${wrap(b)}`);
  s = replaceCmd(s, '\\dfrac', 2, (a, b) => `${wrap(a)}/${wrap(b)}`);
  s = replaceCmd(s, '\\sqrt', 1, (a) => `√${wrap(a)}`);
  s = s.replace(/\\(lgroup|left\s*\()/g, '(').replace(/\\(rgroup|right\s*\))/g, ')').replace(/\\(left|right)\s*[|.]/g, '').replace(/\\(left|right)\s*\\?[[\]{}]/g, (m) => m.slice(-1));
  s = s.replace(/\\times/g, '×').replace(/\\div/g, '÷').replace(/\\cdot/g, '·').replace(/\\pm/g, '±').replace(/\\(leq?|le)\b/g, '≤').replace(/\\(geq?|ge)\b/g, '≥').replace(/\\(neq?|ne)\b/g, '≠').replace(/\\approx/g, '≈').replace(/\\(Rightarrow|rightarrow|to)\b/g, '→').replace(/\\(Leftrightarrow|leftrightarrow)\b/g, '↔').replace(/\\infty/g, '∞').replace(/\\%/g, '%').replace(/\\\$/g, '$').replace(/\\degree|\^\\circ|\^{\\circ}/g, '°');
  s = s.replace(/\\(,|;|!|quad|qquad|\s)/g, ' ');
  // Exponentes y subindices: 5^{2} → 5², x^2 → x², a_{1} → a₁; lo que no se puede, con ^.
  s = s.replace(/\^\{([^{}]*)\}|\^(\S)/g, (m, g, c) => { const t = g ?? c; return script(t, SUP) ?? `^${t}`; });
  s = s.replace(/[_]\{([^{}]*)\}|[_](\S)/g, (m, g, c) => { const t = g ?? c; return script(t, SUB) ?? `_${t}`; });
  s = s.replace(/[{}]/g, '');
  s = s.replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').trim();
  return s;
}

// Un entorno align: cada fila un renglon; la anotacion (texto) al final, entre parentesis.
function alignBlock(inner) {
  const rows = inner.split(/\\\\+/).map((r) => r.trim()).filter(Boolean);
  const lines = rows.map((r) => {
    const cells = r.split('&').map((c) => c.trim());
    // La ultima celda es la anotacion si lleva \text o \color; el resto es la expresion.
    const last = cells[cells.length - 1] || '';
    const isNote = cells.length > 1 && /\\(text|color)/.test(last);
    const expr = tex((isNote ? cells.slice(0, -1) : cells).join(' '));
    const note = isNote ? tex(last) : '';
    return note ? `${expr}    (${note})` : expr;
  });
  return '\n```\n' + lines.join('\n') + '\n```\n';
}

// Todo el Markdown: bloques align, \[…\] y \(…\).
export function mathToText(md) {
  let s = String(md || '');
  if (!/\\\(|\\\[|\\begin\{/.test(s)) return s;
  // El modelo (y a veces la pagina) envuelve un align en \[ … \]: fuera el envoltorio primero.
  s = s.replace(/\\\[\s*(\\begin\{[\s\S]*?\\end\{[^}]*\})\s*\\\]/g, '$1');
  s = s.replace(/\\begin\{(align\*?|aligned|gather\*?|equation\*?)\}([\s\S]*?)\\end\{\1\}/g, (m, env, inner) => alignBlock(inner));
  s = s.replace(/\\\[([\s\S]*?)\\\]/g, (m, inner) => `\n\n${tex(inner)}\n\n`);
  s = s.replace(/\\\(([\s\S]*?)\\\)/g, (m, inner) => tex(inner));
  return s.replace(/\n{3,}/g, '\n\n');
}
