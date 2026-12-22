// Revisar un quiz antes de enviarlo (27-11). Solo en quizzes de más de un intento: la
// instructora de PC102 lo autorizó por escrito (grupo de WhatsApp, 27-11); los de un solo
// intento se hacen solos. Daniel perdía puntos por céntimos (W05 Math Quiz: 582.118,42 en vez
// de 582.118,70, margen ±0,01) y repetir el quiz era empezar de cero con otros números.
//
// El modelo no calcula (con los céntimos se equivoca): lee cada enunciado y escribe la
// fórmula; la cuenta la hace aquí `evalExpr`, exacta y sin eval. El modelo nunca ve las
// respuestas de Daniel, y lo que sale es solo "revisa la 6": nunca la respuesta correcta.
// Puro: sin DOM ni Chrome.

/** ¿Se puede revisar este quiz? `allowed_attempts` de Canvas: -1 = ilimitados. */
export const permiteRevisar = (allowed) => Number.isSafeInteger(allowed) && (allowed === -1 || allowed > 1);

// ---------- La cuenta ----------

const FUNCS = {
  pow: (a, b) => Math.pow(a, b), sqrt: Math.sqrt, abs: Math.abs, exp: Math.exp,
  ln: Math.log, log: Math.log10, log10: Math.log10, min: Math.min, max: Math.max,
  round: (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d,
  floor: Math.floor, ceil: Math.ceil
};

/** Evalúa una expresión aritmética (+ - * / ^, paréntesis, las funciones de FUNCS). Lanza si no es válida. */
export function evalExpr(src) {
  const s = String(src || '').replace(/\*\*/g, '^').replace(/,/g, ' , ');
  const tokens = s.match(/\d+(?:\.\d+)?(?:e[+-]?\d+)?|\.\d+|[A-Za-z_][A-Za-z0-9_]*|[()+\-*/^,]/g) || [];
  if (tokens.join('').replace(/\s/g, '') !== s.replace(/\s/g, '')) throw new Error('caracteres no válidos');
  let i = 0;
  const peek = () => tokens[i];
  const take = (t) => { if (tokens[i] !== t) throw new Error(`se esperaba ${t}`); i++; };
  function expr() { let v = term(); while (peek() === '+' || peek() === '-') { const op = tokens[i++]; const r = term(); v = op === '+' ? v + r : v - r; } return v; }
  function term() { let v = unary(); while (peek() === '*' || peek() === '/') { const op = tokens[i++]; const r = unary(); v = op === '*' ? v * r : v / r; } return v; }
  function unary() { if (peek() === '-') { i++; return -unary(); } if (peek() === '+') { i++; return unary(); } return power(); }
  function power() { const b = atom(); if (peek() === '^') { i++; return Math.pow(b, unary()); } return b; }
  function atom() {
    const t = tokens[i++];
    if (t === undefined) throw new Error('expresión incompleta');
    if (t === '(') { const v = expr(); take(')'); return v; }
    if (/^[\d.]/.test(t)) return Number(t);
    if (t === 'PI' || t === 'pi') return Math.PI;
    const f = FUNCS[t];
    if (!f) throw new Error(`función desconocida: ${t}`);
    take('(');
    const args = [];
    if (peek() !== ')') { args.push(expr()); while (peek() === ',') { i++; args.push(expr()); } }
    take(')');
    return f(...args);
  }
  const v = expr();
  if (i !== tokens.length) throw new Error('sobra algo al final');
  if (!Number.isFinite(v)) throw new Error('el resultado no es un número');
  return v;
}

// ---------- La respuesta de Daniel ----------

/** "4,779.13" → 4779.13; "$1,200" → 1200; "12,5" → 12.5 con aviso (coma decimal). */
export function parseAnswer(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return { vacia: true };
  let t = raw.replace(/[$€\s]/g, '').replace(/%$/, '');
  let coma = false;
  if (/^-?\d+,\d{1,2}$/.test(t)) { t = t.replace(',', '.'); coma = true; } // 12,5: decimal con coma
  else t = t.replace(/,(?=\d{3}(\D|$))/g, ''); // 1,234,567.89: miles
  if (!/^-?(\d+(\.\d*)?|\.\d+)$/.test(t)) return { raro: true, raw };
  return { valor: Number(t), coma };
}

// ---------- El margen ----------

/** Lo que admite la pregunta según cómo pide redondear (Canvas: "nearest hundredth" → ±0,01). */
export function margen(texto, exacto) {
  const t = String(texto || '').toLowerCase();
  if (/nearest\s+(hundredth|cent|penny)|two decimal|2 decimal/.test(t)) return 0.01;
  if (/nearest\s+thousandth|three decimal|3 decimal/.test(t)) return 0.001;
  if (/nearest\s+tenth|one decimal|1 decimal/.test(t)) return 0.1;
  if (/nearest\s+(whole|dollar|integer|unit)|whole number/.test(t)) return 0.5;
  // Sin instrucción (el W05 de la PMT admitía ±0,5): proporcional, entre 0,01 y 0,5.
  return Math.min(0.5, Math.max(0.01, Math.abs(exacto) * 0.001));
}

// ---------- El prompt ----------

export function quizCheckPrompt({ preguntas = [] } = {}) {
  return [
    'A student is about to submit a math quiz. For each question below, write an arithmetic EXPRESSION that computes the exact number the student should type in the answer box. Do NOT compute it yourself: a program will evaluate your expression.',
    'Rules for the expression:',
    '- Only numbers, + - * / ^, parentheses, and these functions: pow, sqrt, abs, exp, ln, log10, min, max, round, floor, ceil.',
    '- No variables, no Excel names, no units, no thousands separators (676318, not 676,318).',
    '- Do NOT round intermediate results; rounding is checked separately. Follow the question literally (e.g. "Enter your answer as a positive number" → make it positive; a percent answered as "12.5" for 12.5%).',
    '- Excel finance functions must be written out: PMT(rate, nper, pv) = pv*rate/(1-(1+rate)^-nper); total interest = payment*nper - pv; FV of a single amount = pv*(1+rate)^nper.',
    '- If a question cannot be answered with a single number (multiple choice, text, a question with missing data), use an empty string.',
    '',
    ...preguntas.map((q) => `=== QUESTION id=${q.id} ===\n${String(q.texto || '').slice(0, 1500)}`),
    '',
    'Respond with ONLY a JSON object (no markdown fences, no text before or after) with exactly this shape:',
    '{"preguntas":[{"id":"<the question id>","expresion":"<expression or empty string>"}]}'
  ].join('\n');
}

// ---------- La comparación ----------

/**
 * preguntas: [{ id, n, texto, respuesta }] (n = el número que ve en Canvas); salida: la del modelo.
 * Devuelve { revisar: [n…], coma: [n…], vacias: [n…], raras: [n…], sinComprobar: [n…] }. Nunca valores.
 */
export function compararQuiz(preguntas, salida) {
  const porId = new Map((salida?.preguntas || []).map((p) => [String(p.id), String(p.expresion || '').trim()]));
  const out = { revisar: [], coma: [], vacias: [], raras: [], sinComprobar: [] };
  for (const q of preguntas) {
    const a = parseAnswer(q.respuesta);
    if (a.vacia) { out.vacias.push(q.n); continue; }
    if (a.raro) { out.raras.push(q.n); continue; }
    if (a.coma) out.coma.push(q.n);
    const ex = porId.get(String(q.id));
    let exacto;
    try { exacto = ex ? evalExpr(ex) : NaN; } catch { exacto = NaN; }
    if (!Number.isFinite(exacto)) { out.sinComprobar.push(q.n); continue; }
    if (Math.abs(a.valor - exacto) > margen(q.texto, exacto) + 1e-9) out.revisar.push(q.n);
  }
  return out;
}
