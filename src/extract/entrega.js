// Entregar (30-11, pulido de Daniel): descargar el Word o el Excel (o copiar el texto) y subirlo en
// Canvas va DESPUÉS de la nota. Primero se ve qué nota sacaría y se corrige lo que falta; luego se
// entrega. Antes vivía dentro del Entregable, encima de la nota: se descargaba, se calificaba abajo
// y había que volver arriba a descargar otra vez. Aparece cuando el entregable está listo en inglés
// (o el Excel creado); mientras haya cambios sin traducir, no: lo que se bajaría estaría viejo.

import { vigentePara } from '../core/avance.js';
import { downloadDoc, deliveryFresh } from './campos.js';
import { downloadXlsx } from './archivo.js';
import { paraClaudeCode } from './encargo.js';
import { $, OUTLINE_KINDS, S, escapeHtml, markHint, mdToHtml } from './shared.js';
import { icon } from '../ui/icons.js';

const fecha = (ms) => new Date(ms).toLocaleString('es', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export function renderEntrega() {
  const box = $('#entrega');
  if (!box) return;
  // Presentación o Excel hechos con Claude Code: aquí solo queda subirlos.
  if (paraClaudeCode(S.data)) {
    if (!S.data.encargo) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.innerHTML = `<h2>Entregar</h2><p class="hint">Claude Code lo revisa con la rúbrica y te dice la nota de cada criterio antes de dártelo. Con el archivo ya revisado, súbelo aquí.</p><p class="btns"><a class="btn primary" href="${escapeHtml(S.data.url)}" target="_blank" rel="noreferrer">Subir en Canvas ${icon('external')}</a></p>`;
    return;
  }
  const a = S.data?.archivo;
  const listo = OUTLINE_KINDS.has(S.data?.kind) && !S.data.tramite && deliveryFresh();
  if (!listo) { if (!box.hidden) box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  const hecho = vigentePara(S.data, S.data.filled);
  const word = !!S.data.delivery?.name;
  const archivo = a || word;
  const subir = (principal) => `<a class="btn${principal ? ' primary' : ''}" href="${escapeHtml(S.data.url)}" target="_blank" rel="noreferrer">${archivo || S.data.campos?.noSlots ? 'Subir' : 'Pegar'} en Canvas ${icon('external')}</a>`;
  const ya = hecho ? `<p class="hint">${archivo ? 'Descargado' : S.data.campos?.noSlots ? 'Pega el texto en Word. Copiado' : 'Copiado'} el ${escapeHtml(fecha(S.data.filled.at))}.</p>` : '';
  if (a) {
    // Excel: descargar y subir; tras descargar, lo siguiente es subirlo.
    box.innerHTML = `<h2>Entregar</h2>${ya}<p class="btns">${hecho ? subir(true) : ''}<button class="${hecho ? '' : 'primary'}" id="arc-dl">${hecho ? 'Descargar otra vez' : 'Descargar .xlsx'}</button>${hecho ? '' : subir(false)}<span class="hint" id="arc-st"></span></p>`;
    $('#arc-dl').addEventListener('click', () => { markHint('archivo'); downloadXlsx(); });
    return;
  }
  // Word: descargar y subir. Sin Word (se pega en Canvas): copiar y subir.
  const dl = word ? 'Descargar .docx' : 'Copiar el texto';
  const botones = hecho ? `${subir(true)}<button id="cam-dl">${word ? 'Descargar otra vez' : 'Copiar otra vez'}</button>` : `<button class="primary" id="cam-dl">${dl}</button>${subir(false)}`;
  const ver = S.data.delivery ? `<button class="ghost" id="ent-prev">${S.showPreview ? 'Ocultar' : 'Ver cómo queda'}</button>` : '';
  const preview = S.showPreview && S.data.delivery ? `<div class="preview doc">${mdToHtml(S.data.delivery.doc.replace(/^→ /gm, ' '))}</div>` : '';
  box.innerHTML = `<h2>Entregar</h2>${ya}<p class="btns">${botones}${ver}<span class="hint" id="ent-st"></span></p>${preview}`;
  $('#cam-dl').addEventListener('click', downloadDoc);
  $('#ent-prev')?.addEventListener('click', () => { S.showPreview = !S.showPreview; renderEntrega(); });
}
