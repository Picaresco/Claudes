// ── La ayuda que presenta el botón «⋯» de las pestañas (una sola vez) ──
// Las opciones de una pestaña salían solo con el botón derecho, y quien no lo sabía no las encontraba.
// Este aviso señala el «⋯» de la elegida hasta que se pulsa uno de sus botones o se abren las opciones
// por cualquier camino; después no vuelve a salir en este equipo. No coge el foco: se puede seguir
// escribiendo a Claude con él a la vista. Tampoco tapa una pregunta: espera a que la sesión esté lista
// (la primera vez en una carpeta, Claude Code pregunta antes si es de confianza) y se aparta si te necesita.
import { $, el } from './dom.js';
import { S, byId, dialogOpen, draggingId, renamingId, views } from './state.js';
import { onTabCard, openCardFrom } from './tabcard.js';

const SEEN = 'tabOptionsSeen';
const wasSeen = () => { try { return localStorage.getItem(SEEN) === '1'; } catch { return true; } };
const EDGE = 8; // lo que se deja libre a los lados de la ventana
const LOOK_MS = 400; // mientras no se ha visto: la elegida cambia, se mueve o la tapa otra cosa

let tip = null;
let timer = null;

function done() {
  clearInterval(timer);
  timer = null;
  window.removeEventListener('resize', look);
  if (tip) tip.remove();
  tip = null;
  try { localStorage.setItem(SEEN, '1'); } catch { /* volverá a salir */ }
}

function build() {
  const node = el('div', 'tab-tip');
  node.setAttribute('role', 'dialog');
  node.setAttribute('aria-labelledby', 'tab-tip-title');
  const title = el('h3', '', 'Las opciones de cada pestaña');
  title.id = 'tab-tip-title';
  const buttons = el('div', 'tab-tip-foot');
  const ok = el('button', '', 'Entendido');
  const see = el('button', 'tab-tip-go', 'Ver opciones');
  for (const b of [ok, see]) b.type = 'button';
  ok.addEventListener('click', done);
  see.addEventListener('click', () => { const id = S.activeId; done(); openCardFrom(id); });
  buttons.append(ok, see);
  node.append(title, el('p', '', 'Aquí cambias el modelo, el color o el nombre, y también la cierras. Con el botón derecho sobre la pestaña sale lo mismo.'), buttons);
  return node;
}

// El «⋯» de la pestaña elegida, si ahora se le puede señalar.
function target() {
  if (!byId(S.activeId) || renamingId || draggingId || dialogOpen()) return null;
  const view = views.get(S.activeId);
  if (!view || !view.usage || view.status === 'needs') return null; // sin línea de estado aún, puede estar preguntando algo
  if ($('#splash') || !$('#plus-menu').hidden) return null; // la animación de arranque y el menú del «+»
  const dots = $(`#tabs .tab[data-id="${S.activeId}"] .tab-dots`);
  if (!dots) return null;
  const box = dots.getBoundingClientRect();
  const row = $('#tabs').getBoundingClientRect();
  return box.width && box.left >= row.left - 1 && box.right <= row.right + 1 ? box : null; // a la vista en la fila
}

function look() {
  const box = target();
  if (!box) { if (tip) tip.hidden = true; return; }
  if (!tip) { tip = build(); document.body.append(tip); }
  tip.hidden = false;
  const middle = box.left + box.width / 2;
  const left = Math.max(EDGE, Math.min(middle - 120, window.innerWidth - tip.offsetWidth - EDGE));
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round($('#tabs').getBoundingClientRect().bottom + 8)}px`;
  tip.style.setProperty('--arrow', `${Math.round(middle - left)}px`);
}

export function wireTabTip() {
  if (wasSeen()) return;
  onTabCard(done); // ya las ha encontrado
  timer = setInterval(look, LOOK_MS);
  window.addEventListener('resize', look);
}
