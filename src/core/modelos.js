// El modelo de la nube, al día: si el proveedor publica uno más nuevo de la misma familia
// (gpt-5.6-luna → gpt-6-luna), Qué toca lo dice con el precio de antes y el de después, y
// con un clic se prueba de verdad (texto y JSON, que es lo que usa la extensión) y, si
// responde bien, pasa a usarse. El cambio lo decide Daniel.

import { askAi } from './messaging.js';
import { parseJson } from './prompts.js';

// "gpt-5.6-luna" → { prefix: 'gpt-', version: '5.6', suffix: '-luna' }. Las fotos fechadas
// ("gpt-6-luna-2026-09-22") no son de la familia: se sigue al nombre sin fecha.
export function familyOf(id) {
  const m = /^(.*?)(\d+(?:\.\d+)*)(-[a-z][a-z0-9]*)$/i.exec(String(id || ''));
  return m ? { prefix: m[1].toLowerCase(), version: m[2], suffix: m[3].toLowerCase() } : null;
}

export function cmpVersion(a, b) {
  const x = String(a).split('.').map(Number);
  const y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d;
  }
  return 0;
}

// El más nuevo de la familia del actual entre `ids`, si es más nuevo que el actual; si no, null.
export function newerInFamily(current, ids) {
  const f = familyOf(current);
  if (!f) return null;
  let best = null;
  let bestV = f.version;
  for (const id of ids || []) {
    const g = familyOf(id);
    if (!g || g.prefix !== f.prefix || g.suffix !== f.suffix) continue;
    if (cmpVersion(g.version, bestV) > 0) { best = id; bestV = g.version; }
  }
  return best;
}

// Los modelos que la key puede usar (endpoint estándar de los proveedores compatibles con OpenAI).
export async function listModels({ baseUrl, apiKey }) {
  const r = await fetch(String(baseUrl || '').replace(/\/+$/, '') + '/models', { headers: { Authorization: 'Bearer ' + String(apiKey || '').trim() } });
  if (!r.ok) throw new Error(`/models respondió ${r.status}`);
  const j = await r.json();
  return (j.data || []).map((m) => m.id).filter(Boolean);
}

// El precio de un modelo de OpenAI, de su ficha oficial en Markdown
// (developers.openai.com/api/docs/models/<id>.md): filas "| Input | $0.1 | 1M tokens |".
// La API de modelos no da precios. Otro proveedor, o una ficha que cambie de forma: null.
export function parsePrices(md) {
  const row = (name) => {
    const m = new RegExp('^\\|\\s*' + name + '\\s*\\|\\s*\\$\\s*([\\d.]+)\\s*\\|\\s*1M tokens', 'im').exec(String(md || ''));
    return m ? Number(m[1]) : null;
  };
  const input = row('Input');
  const output = row('Output');
  if (input == null || output == null) return null;
  return { input, cached: row('Cached input'), output };
}
export async function pricesOf(model, baseUrl) {
  if (!/api\.openai\.com/.test(String(baseUrl || ''))) return null;
  const r = await fetch(`https://developers.openai.com/api/docs/models/${encodeURIComponent(model)}.md`);
  if (!r.ok) return null;
  return parsePrices(await r.text());
}

// Prueba un modelo antes de usarlo: una respuesta de texto y una en JSON (Destacados,
// preguntas y pesos van en JSON). Si algo falla, lanza el motivo.
export async function probarModelo(model) {
  const a = await askAi({ kind: 'free', input: { text: 'Reply with the single word OK.' }, provider: 'cloud', model });
  if (!String(a?.text || '').trim()) throw new Error('respondió vacío');
  const b = await askAi({ kind: 'free', input: { text: 'Respond with ONLY a JSON object exactly like this: {"ok": true}' }, provider: 'cloud', model });
  if (parseJson(b?.text || '')?.ok !== true) throw new Error('no devuelve JSON');
}
