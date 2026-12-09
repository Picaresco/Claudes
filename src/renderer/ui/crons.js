// ── Tareas programadas: el reloj con número de cada pestaña y su tarjeta ──
// La cuenta la lleva ui/cron-jobs.js (sin pantalla). Aquí se pinta, junto al nombre de la pestaña, un
// reloj con el número de tareas programadas y temporizadores de su sesión (nada si no hay ninguna) y,
// al pasar el ratón o llegar con el tabulador, una tarjeta que dice qué hace cada una, cada cuánto y
// cuándo le toca.
import { el } from './dom.js';
import { views } from './state.js';
import { createCronJobs, summary, untilText, timeOf } from './cron-jobs.js';

export const cronJobs = createCronJobs();

const CLOCK = '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="8" cy="8" r="6"/><path d="M8 4.6V8l2.2 1.4"/></svg>';
const ICONS = {
  repeat: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8a5 5 0 1 1-1.6-3.7"/><path d="M13.2 2.6v2.6h-2.6"/></svg>',
  once: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M8 3.2v9.6M5.6 5.2 8 3.2"/></svg>',
  wake: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 2.5h7M4.5 13.5h7M5.2 2.5c0 2.9 5.6 3.4 5.6 5.5s-5.6 2.6-5.6 5.5M10.8 2.5c0 2.9-5.6 3.4-5.6 5.5s5.6 2.6 5.6 5.5"/></svg>',
};
const REFRESH_MS = 20 * 1000; // lo que falta para cada una, mientras la tarjeta está a la vista

let card = null; // la tarjeta, una para todas las pestañas
let open = null; // { tabId, chip } de la que se está enseñando
let ticker = null;

// El reloj de una pestaña (render.js lo coloca detrás de su nombre y lo conserva entre pintados).
export function cronChip(tabId) {
  const chip = el('button', 'tab-cron');
  chip.type = 'button';
  chip.hidden = true;
  chip.addEventListener('mouseenter', () => showCard(tabId, chip));
  chip.addEventListener('mouseleave', hideCronCard);
  chip.addEventListener('focus', () => showCard(tabId, chip));
  chip.addEventListener('blur', hideCronCard);
  return chip;
}

// → el texto que se añade a la descripción de la pestaña (vacío si no tiene ninguna).
export function paintCronChip(chip, tabId) {
  const rows = cronJobs.list(tabId);
  chip.hidden = rows.length === 0;
  if (!rows.length) {
    chip.removeAttribute('aria-label');
    if (open && open.tabId === tabId) hideCronCard();
    return '';
  }
  if (chip.dataset.count !== String(rows.length)) {
    chip.dataset.count = String(rows.length);
    chip.innerHTML = CLOCK;
    chip.append(el('span', 'tab-cron-n', String(rows.length)));
  }
  const text = summary(rows, Date.now());
  chip.setAttribute('aria-label', text);
  if (open && open.tabId === tabId) fillCard();
  return text;
}

function ensureCard() {
  if (card) return card;
  card = el('div', 'cron-card');
  card.id = 'cron-card';
  card.setAttribute('role', 'tooltip');
  card.hidden = true;
  document.body.append(card);
  // Cualquier otra cosa que hagas la quita: pulsar, escribir, mover la fila de pestañas o la ventana.
  window.addEventListener('mousedown', hideCronCard, true);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideCronCard(); }, true);
  window.addEventListener('resize', hideCronCard);
  window.addEventListener('blur', hideCronCard);
  const strip = document.getElementById('tabs');
  if (strip) strip.addEventListener('scroll', hideCronCard, { passive: true });
  return card;
}

function row(r, now) {
  const node = el('div', `cron-row cron-${r.kind}${r.due ? ' cron-due' : ''}`);
  const icon = el('span', 'cron-ico');
  icon.innerHTML = ICONS[r.kind] || ICONS.repeat;
  const next = el('span', 'cron-next', r.at === null ? '' : untilText(r.at, now));
  if (r.at !== null) next.append(el('small', '', `${r.approx ? 'hacia las ' : ''}${timeOf(r.at)}`));
  node.append(icon, el('span', 'cron-what', r.what), next, el('span', 'cron-when', r.when));
  return node;
}

function fillCard() {
  if (!open || !card) return;
  const view = views.get(open.tabId);
  const rows = cronJobs.list(open.tabId);
  if (!view || !rows.length || !open.chip.isConnected) { hideCronCard(); return; }
  const now = Date.now();
  const title = el('h3', 'cron-title');
  title.innerHTML = CLOCK;
  title.append(el('span', 'cron-title-text', `Tareas programadas en «${view.tab.name}»`), el('span', 'cron-count', String(rows.length)));
  const foot = el('p', 'cron-foot', view.started
    ? 'Saltan con la sesión abierta y Claude libre. Las que se repiten caducan a los 30 días.'
    : 'La sesión está parada: no saltarán hasta que vuelvas a abrirla.');
  card.replaceChildren(title, ...rows.map((r) => row(r, now)), foot);
  place();
}

// Debajo del reloj, con la flecha apuntándole y sin salirse de la ventana.
function place() {
  const at = open.chip.getBoundingClientRect();
  const width = card.offsetWidth;
  const center = at.left + at.width / 2 - 6; // el número va a la derecha del reloj; el centro, entre los dos
  const left = Math.max(8, Math.min(window.innerWidth - width - 8, center - width / 2));
  card.style.left = `${Math.round(left)}px`;
  card.style.top = `${Math.round(at.bottom + 9)}px`;
  card.style.setProperty('--arrow', `${Math.round(Math.max(14, Math.min(width - 24, center - left - 5)))}px`);
}

function showCard(tabId, chip) {
  if (chip.hidden) return;
  ensureCard();
  open = { tabId, chip };
  card.hidden = false;
  fillCard();
  if (!ticker) ticker = setInterval(fillCard, REFRESH_MS);
}

export function hideCronCard() {
  open = null;
  if (card) card.hidden = true;
  if (ticker) { clearInterval(ticker); ticker = null; }
}

// Con cada aviso de Claude Code de esa pestaña (session-events.js). → true si ha cambiado la cuenta
// o lo que dice la tarjeta.
export const cronHook = (tabId, ev) => cronJobs.hook(tabId, ev);

// La pestaña se cierra o empieza otra conversación: sus tareas ya no son las de antes.
export function forgetCrons(tabId) {
  if (open && open.tabId === tabId) hideCronCard();
  return cronJobs.forget(tabId);
}
