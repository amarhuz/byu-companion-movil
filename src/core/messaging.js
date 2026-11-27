// Ayudantes para hablar con el service worker desde las páginas de la extensión y los content scripts.

/** Petición con una sola respuesta. Si el worker estaba dormido o reiniciandose, un reintento. */
export async function ask(type, payload = {}, retry = true) {
  let r;
  try { r = await chrome.runtime.sendMessage({ to: 'sw', type, ...payload }); }
  catch (err) {
    if (retry && /Receiving end does not exist|message port closed/i.test(err?.message || '')) { await new Promise((f) => setTimeout(f, 400)); return ask(type, payload, false); }
    throw err;
  }
  if (!r) { if (retry) { await new Promise((f) => setTimeout(f, 400)); return ask(type, payload, false); } throw new Error('Sin respuesta del service worker.'); }
  if (!r.ok) throw Object.assign(new Error(r.error?.message || 'Error'), { code: r.error?.code });
  return r.result;
}

/**
 * Consulta de IA con una sola respuesta, por el mismo puerto que el streaming: si la
 * pestaña se cierra o se cancela, la llamada se aborta en el offscreen (antes seguia
 * corriendo y cobrando). Devuelve una promesa con `.cancel()`.
 */
// Contador de llamadas de IA por pagina (metrica por tarea). Lo lee quien lo necesite.
export const aiCalls = { n: 0 };

export function askAi(req) {
  aiCalls.n++;
  let cancel = () => {};
  const p = new Promise((resolve, reject) => {
    cancel = stream(req, {
      onDone: (m) => resolve(m),
      onError: (e) => reject(Object.assign(new Error(e?.message || 'Error'), { code: e?.code }))
    });
  });
  p.cancel = () => cancel();
  return p;
}

// Una consulta "de a una": la nueva cancela a la anterior del mismo sitio (pulsar
// "Intentar de nuevo" no duplica llamadas).
const slots = new Map();
export function askAiOnce(slot, req) {
  slots.get(slot)?.cancel?.();
  const p = askAi(req);
  slots.set(slot, p);
  p.finally(() => { if (slots.get(slot) === p) slots.delete(slot); }).catch(() => {});
  return p;
}

/**
 * Petición de IA en streaming. Devuelve una función para cancelar.
 *   stream({ kind:'explain', input:{...}, provider:'local' }, { onChunk, onDone, onError })
 */
export function stream(req, { onChunk, onDone, onError, onProgress } = {}) {
  if (req?.type !== 'transcribe') aiCalls.n++;
  const port = chrome.runtime.connect({ name: 'byu-stream' });
  let finished = false;
  port.onMessage.addListener((m) => {
    if (m.type === 'chunk') onChunk?.(m.text);
    else if (m.type === 'progress') onProgress?.(m.text);
    else if (m.type === 'done') { finished = true; onDone?.(m); port.disconnect(); }
    else if (m.type === 'error') { finished = true; onError?.(m.error); port.disconnect(); }
  });
  port.onDisconnect.addListener(() => {
    if (!finished) { finished = true; onError?.({ code: 'disconnected', message: 'Se perdió la conexión con la extensión.' }); }
  });
  port.postMessage({ type: 'ai', ...req });
  return () => { if (!finished) { finished = true; port.disconnect(); } };
}
