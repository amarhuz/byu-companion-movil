// La vinculación requiere un gesto separado de importar una copia. El código nunca
// define el servidor donde se verifica, las claves del dispositivo ni los permisos.
export function leerCodigo(raw) {
  if (!raw || raw.length > 16384) throw new Error('Código no válido.');
  let parsed;
  try {
    const bytes = Uint8Array.from(atob(raw.replace(/\s+/g, '')), (ch) => ch.charCodeAt(0));
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch { throw new Error('Código no válido.'); }
  const { t, a = {} } = parsed || {};
  if (typeof t !== 'string' || !/^[A-Za-z0-9_-]{24,256}$/.test(t)) throw new Error('Código no válido.');
  const prefs = {};
  if (typeof a?.studentName === 'string') prefs.studentName = a.studentName.slice(0, 180);
  if (typeof a?.canvasOrigin === 'string' && /^https:\/\/[a-z0-9.-]+\.instructure\.com$/i.test(a.canvasOrigin)) prefs.canvasOrigin = a.canvasOrigin;
  if (typeof a?.cloud?.model === 'string' && /^[\w.-]{1,100}$/.test(a.cloud.model)) prefs.cloud = { model: a.cloud.model };
  prefs.gatheringDay = Object.fromEntries(Object.entries(a?.gatheringDay || {}).filter(([k, v]) =>
    /^\d+$/.test(k) && Number.isInteger(v) && v >= 0 && v <= 6));
  return { token: t, prefs };
}

export async function verificarCodigo(raw, service) {
  const code = leerCodigo(raw);
  const url = String(service.url || '').replace(/\/+$/, '');
  if (!/^https:\/\/[\w-]+\.supabase\.co$/.test(url) || !service.key) throw new Error('Comprueba la configuración de la memoria.');
  const r = await fetch(url + '/rest/v1/rpc/memoria_token_ok', {
    method: 'POST', redirect: 'error', credentials: 'omit',
    headers: { apikey: service.key, Authorization: 'Bearer ' + service.key, 'Content-Type': 'application/json', 'x-memoria-token': code.token },
    body: '{}'
  });
  if (!r.ok || await r.json() !== true) throw new Error('No se pudo verificar el código.');
  return code;
}
