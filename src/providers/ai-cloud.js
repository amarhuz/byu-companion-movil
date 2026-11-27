// Cliente de nube OpenAI-compatible (Chat Completions con streaming).
// URL base + modelo + key vienen de la configuración; cambiar de proveedor es
// cambiar dos campos en Opciones.

import { codedError } from './errors.js';

// Sin primer byte en 45 s, o mas de 90 s sin un token nuevo, la llamada se da por
// colgada; un fallo antes del primer token (429, 5xx, colgada) se reintenta una vez.
const CONNECT_MS = 45000;
const IDLE_MS = 90000;
// Un fallo de red antes del primer token se reintenta con esperas crecientes: un corte del wifi o
// el Mac al despertar duran unos segundos (15-10: al traducir W06 fallaron los dos intentos de
// antes, separados por 2 s, y la conexion funcionaba un momento despues). Sin internet, cada
// espera dura hasta que vuelve (como mucho 30 s).
export const ESPERAS_RED = [2000, 5000, 10000];
const SIN_RED_MS = 30000;

function esperar(ms, signal) {
  const offline = globalThis.navigator?.onLine === false;
  return new Promise((resolve) => {
    const fin = () => { clearTimeout(t); globalThis.removeEventListener?.('online', alVolver); resolve(); };
    const alVolver = () => setTimeout(fin, 1000); // la red recien vuelta tarda un poco en servir
    const t = setTimeout(fin, offline ? SIN_RED_MS : ms);
    if (offline) globalThis.addEventListener?.('online', alVolver, { once: true });
    signal?.addEventListener('abort', fin, { once: true });
  });
}

// El limite por minuto de la cuenta (429) dice cuanto esperar: se espera eso (hasta 30 s) y se
// reintenta, dos veces como mucho. Pasa sobre todo cuando la preparacion de fondo (Que toca)
// consulta a la vez que Daniel.
const LIMITE_MAX_MS = 30000;

export async function complete(args) {
  let red = 0; let otros = 0; let limite = 0;
  for (;;) {
    try { return await completeOnce(args); }
    catch (err) {
      if (err?.gotChunk || args.signal?.aborted) throw err;
      // Las esperas crecientes son para cuando no hubo respuesta; un corte a mitad (sin texto aun),
      // una nube colgada o un 5xx se reintentan una vez, como antes.
      const sinRed = err?.code === 'cloud-network' && err.sinRespuesta;
      let ms = 0;
      if (sinRed) { if (red < ESPERAS_RED.length) ms = ESPERAS_RED[red++]; }
      else if (err?.esperaMs) { if (limite < 2 && err.esperaMs <= LIMITE_MAX_MS) { ms = err.esperaMs + 500; limite++; } }
      else if (['cloud-network', 'cloud-stalled', 'cloud-http-retry'].includes(err?.code) && otros < 1) { ms = 2000; otros++; }
      if (!ms) throw err;
      await esperar(ms, args.signal);
      if (args.signal?.aborted) throw err;
    }
  }
}

// Cuanto pide esperar un 429: la cabecera retry-after, o "try again in 8.2s" en el mensaje, o la
// de reinicio de tokens; si no dice nada, 5 s.
function esperaDe(headers, body) {
  const ra = Number(headers?.get?.('retry-after'));
  if (Number.isFinite(ra) && ra > 0) return Math.ceil(ra * 1000);
  const m = /try again in ([\d.]+)\s*(ms|s)\b/i.exec(body) || /^([\d.]+)(ms|s)$/.exec(headers?.get?.('x-ratelimit-reset-tokens') || '');
  if (m) return Math.ceil(parseFloat(m[1]) * (m[2] === 'ms' ? 1 : 1000));
  return 5000;
}

async function completeOnce({ system, user, image, config, signal, onChunk, json = false, noFormat = false }) {
  const { baseUrl, model, apiKey, reasoningEffort } = config || {};
  if (!apiKey) throw codedError('cloud-not-configured', 'No hay API key de nube. Configúrala en Opciones → Nube.');
  if (!baseUrl || !model) throw codedError('cloud-not-configured', 'Falta la URL base o el modelo de nube en Opciones.');

  const url = baseUrl.replace(/\/+$/, '') + '/chat/completions';
  // Un controlador propio: se aborta por el `signal` de fuera o por los timeouts.
  const ctrl = new AbortController();
  signal?.addEventListener('abort', () => ctrl.abort(), { once: true });
  let timer = setTimeout(() => ctrl.abort(), CONNECT_MS);
  let stalled = false;
  const arm = (ms) => { clearTimeout(timer); timer = setTimeout(() => { stalled = true; ctrl.abort(); }, ms); };
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey.trim() },
      body: JSON.stringify({
        model,
        stream: true,
        // Los prompts que piden JSON lo exigen al proveedor (si lo admite; si no, se
        // repite sin el campo).
        ...(json && !noFormat ? { response_format: { type: 'json_object' } } : {}),
        // Luna razona en nivel "medium" por defecto; para explicar una frase sobra y añade latencia.
        ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: image ? [{ type: 'text', text: user }, { type: 'image_url', image_url: { url: image } }] : user }
        ]
      })
    });
  } catch (err) {
    clearTimeout(timer);
    if (err?.name === 'AbortError') { if (signal?.aborted) throw err; throw codedError('cloud-stalled', 'La nube no respondió a tiempo.'); }
    // Sin permiso del dominio, una respuesta de error que no trae cabeceras CORS (OpenAI no las pone
    // en todos sus errores) tambien llega aqui como "Failed to fetch": por eso api.openai.com esta
    // en host_permissions del manifiesto desde el 15-10 (antes solo se pedia al cambiar la URL).
    throw Object.assign(codedError('cloud-network', `No hubo conexión con ${new URL(url).host} (${err?.message || 'sin respuesta'}).`), { sinRespuesta: true });
  }
  if (!res.ok) {
    clearTimeout(timer);
    const body = await res.text().catch(() => '');
    if (res.status === 400 && json && !noFormat && /response_format|json_object/i.test(body)) return completeOnce({ system, user, image, config, signal, onChunk, json, noFormat: true });
    // Sin saldo no se reintenta: esperar no lo arregla.
    if (res.status === 429 && /insufficient_quota|exceeded your current quota|billing/i.test(body)) throw codedError('cloud-quota', `La nube respondió 429: ${body.slice(0, 300)}`);
    const e = codedError(res.status === 429 || res.status >= 500 ? 'cloud-http-retry' : 'cloud-http', `La nube respondió ${res.status}: ${body.slice(0, 300)}`);
    if (res.status === 429) e.esperaMs = esperaDe(res.headers, body);
    throw e;
  }
  arm(IDLE_MS);

  // Server-Sent Events: líneas "data: {...}" terminadas en "data: [DONE]"
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  let finish = '';
  const fail = (code, message) => { const e = codedError(code, message); e.gotChunk = full.length > 0; return e; };
  while (true) {
    let chunk;
    try { chunk = await reader.read(); }
    catch (err) {
      clearTimeout(timer);
      if (signal?.aborted) throw err;
      throw fail(stalled ? 'cloud-stalled' : 'cloud-network', stalled ? 'La nube dejó de responder a mitad.' : 'Se cortó la conexión con la nube.');
    }
    const { value, done } = chunk;
    if (done) break;
    arm(IDLE_MS);
    buffer += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      let json = null;
      try { json = JSON.parse(data); } catch { /* línea parcial o keep-alive */ }
      if (!json) continue;
      // Un error dentro del stream (saldo, modelo, contenido) llegaba como respuesta vacia.
      if (json.error) { clearTimeout(timer); throw fail('cloud-error', 'La nube devolvió un error: ' + String(json.error.message || json.error.code || json.error).slice(0, 200)); }
      const choice = json.choices?.[0];
      const delta = choice?.delta?.content;
      if (delta) { full += delta; onChunk?.(delta); }
      if (choice?.finish_reason) finish = choice.finish_reason;
    }
  }
  clearTimeout(timer);
  if (finish === 'length') { const e = fail('cloud-truncated', 'La respuesta de la nube se cortó por longitud.'); throw e; }
  return { text: full.trim(), provider: 'cloud', model };
}
