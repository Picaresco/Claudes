// ── CPU y memoria del equipo (barra inferior) ────────────────────
// Dos filas de 6 barritas, una por cada toma de 20 segundos (src/main/system-usage.js), con su
// número al lado. Al pasar el ratón, o al llegar con el tabulador, sale encima el detalle, más
// grande. Las cuentas y los textos, en system-bars.js.
import { $ } from './dom.js';
import { fitStatusbar } from './render.js';
import { clamp } from './state.js';
import { SLOTS, numberOf, levelOf, pctText, barBoxes, barsPath, labelled, sumText, howText, labelText } from './system-bars.js';

const SMALL = { width: 6, step: 8, height: 10 };
const BIG = { width: 24, step: 47.8, height: 56, base: 71, radius: 3 };
const METERS = Object.keys(numberOf);

let snap = { cpu: [], memory: [] };
let timer = null;

export function renderSystem(next) {
  if (!next || !METERS.every((what) => Array.isArray(next[what]))) return;
  snap = next;
  for (const what of METERS) {
    const row = $(`#sb-system [data-what="${what}"]`);
    const number = numberOf[what](snap[what]);
    const pct = $('.sys-pct', row);
    $('.sys-fill', row).setAttribute('d', barsPath(snap[what], SMALL));
    pct.textContent = pctText(number);
    pct.dataset.level = levelOf(number);
  }
  $('#sb-system').setAttribute('aria-label', labelText(snap));
  fitStatusbar();
  if (!$('#sys-card').hidden) showCard();
}

function paintCard() {
  for (const what of METERS) {
    const block = $(`#sys-card [data-what="${what}"]`);
    $('.sys-sum', block).textContent = sumText(what, snap[what]);
    $('.sys-fill', block).setAttribute('d', barsPath(snap[what], BIG));
    $('.sys-labels', block).replaceChildren(...labelled(barBoxes(snap[what], BIG)).map((bar) => {
      const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      text.setAttribute('x', bar.x + BIG.width / 2);
      text.setAttribute('y', bar.y - 5);
      text.textContent = `${Math.round(bar.value)} %`;
      return text;
    }));
  }
  $('#sys-how').textContent = howText(snap.memory.length);
}

// Encima de las barritas y centrado con ellas, sin salirse de la ventana.
function showCard() {
  const at = $('#sb-system').getBoundingClientRect();
  if (!at.width) { hideCard(); return; } // la barra se ha quedado sin sitio para ellas
  const card = $('#sys-card');
  paintCard();
  card.hidden = false;
  const { width } = card.getBoundingClientRect();
  card.style.left = `${clamp(at.left + (at.width - width) / 2, 8, Math.max(8, window.innerWidth - width - 8))}px`;
  card.style.bottom = `${window.innerHeight - at.top + 8}px`;
}

function hideCard() {
  clearTimeout(timer);
  $('#sys-card').hidden = true;
}

export function wireSystem() {
  const full = barsPath(Array(SLOTS).fill(100), SMALL); // el hueco de cada toma, hasta el 100 %
  for (const what of METERS) $(`#sb-system [data-what="${what}"] .sys-track`).setAttribute('d', full);
  renderSystem(snap);
  const piece = $('#sb-system');
  piece.addEventListener('mouseenter', () => { clearTimeout(timer); timer = setTimeout(showCard, 150); });
  piece.addEventListener('mouseleave', () => { clearTimeout(timer); if (document.activeElement !== piece) hideCard(); });
  piece.addEventListener('mousedown', (e) => e.preventDefault()); // pulsarlas no le quita el foco a la terminal
  piece.addEventListener('focus', showCard);
  piece.addEventListener('blur', hideCard);
  window.addEventListener('resize', hideCard);
}
