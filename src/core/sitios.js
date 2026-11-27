// Dónde trabaja la extensión (desde el 2026-09-23): los sitios de BYU, fijos, y los que Daniel
// añade con el botón derecho ("Añadir este sitio a BYU" o "solo esta página"). Ahí se activa
// sola; en cualquier otro sitio no existe: ni scripts, ni menú, ni ⌘E. Así no se cruza con
// otras herramientas.

// Los mismos patrones que los content scripts del manifiesto (lo comprueba una prueba).
// campusnexus.cloud (13-10): el sistema académico (Anthology) que el portal de BYU-Pathway
// incrusta en un marco (portal.byupathway.edu › Links, documentos…); sin él, el texto de esos
// marcos no se podía traducir. Como Canvas (instructure.com), es de BYU aunque el dominio no lo diga.
export const BYU_SITES = ['*://*.byupathway.edu/*', '*://*.byupathway.org/*', '*://*.instructure.com/*', '*://*.zoom.us/*', '*://*.campusnexus.cloud/*'];

// Patrón de coincidencia de Chrome → expresión regular. La ruta incluye la consulta (?v=…),
// como en Chrome.
export function patternRegex(p) {
  const m = /^(\*|https?):\/\/(\*|(?:\*\.)?[^/*]+)(\/.*)$/.exec(p);
  if (!m) return null;
  const esc = (s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  const scheme = m[1] === '*' ? 'https?' : m[1];
  const host = m[2] === '*' ? '[^/]+' : m[2].startsWith('*.') ? `(?:[^/]+\\.)?${esc(m[2].slice(2))}` : esc(m[2]);
  const path = m[3].split('*').map(esc).join('.*');
  return new RegExp(`^${scheme}://${host}(?::\\d+)?${path}$`, 'i');
}

export function matches(url, pattern) {
  let u;
  try { u = new URL(url); } catch { return false; }
  const re = patternRegex(pattern);
  return !!re && re.test(u.origin + u.pathname + u.search);
}

/** ¿Trabaja la extensión en esta dirección? `added` = [{ pattern }] guardados en `sites`. */
export function isAllowed(url, added = []) {
  return [...BYU_SITES, ...added.map((s) => s.pattern)].some((p) => matches(url, p));
}

// El dominio del sitio sin subdominios ("es.m.wikipedia.org" → "wikipedia.org"), sin romper los
// dominios de dos partes ("news.bbc.co.uk" → "bbc.co.uk").
export function baseDomain(host) {
  const h = host.split('.');
  if (h.length <= 2) return host;
  const two = h[h.length - 1].length === 2 && /^(co|com|org|net|gov|gob|edu|ac)$/.test(h[h.length - 2]);
  return h.slice(two ? -3 : -2).join('.');
}

/** Todo el sitio, con sus subdominios. */
export function sitePattern(url) {
  return `https://*.${baseDomain(new URL(url).hostname)}/*`;
}

/** Solo esta página: su ruta y el primer parámetro (en YouTube, el video: watch?v=…). */
export function pagePattern(url) {
  const u = new URL(url);
  const first = u.search ? u.search.split('&')[0] : '';
  return `https://${u.hostname}${u.pathname}${first}*`;
}

/** El permiso que pide cada uno: el sitio entero, o el origen de la página. */
export const permissionFor = (url, page) => (page ? `https://${new URL(url).hostname}/*` : sitePattern(url));

/** Cómo se lee en Opciones: "wikipedia.org" o "youtube.com/watch?v=abc". */
export function siteLabel(pattern) {
  return pattern.replace(/^\*?[a-z]*:\/\/(\*\.)?/, '').replace(/^www\./, '').replace(/\/?\*$/, '');
}
