// ── En segundo plano: el chip de la cabecera y el Ctrl+B por ti ──
// La lógica está en ui/background-tasks.js. Aquí se pinta el chip «En segundo plano · 2 · 4 min»
// (dos puntos que giran y se pasan los colores) en la barra de la sesión activa y en las cabeceras de
// la vista dividida; al pulsar el de la barra sale la lista de lo que sigue, con su tiempo. También se
// conecta el Ctrl+B automático con las terminales.
import { $, api, el } from './dom.js';
import { views, S, toast } from './state.js';
import { createBackgroundTasks, createAutoBackground, wrapUpNote, chipSummary } from './background-tasks.js';
import { focusTerminal } from './views.js';

export const bgTasks = createBackgroundTasks();
// Lo que se añade al resumen de cierre de esa pestaña (vacío si no sigue nada en segundo plano).
export const backgroundWrapUp = (tabId) => wrapUpNote(bgTasks.list(tabId));
// Para los avisos de cerrar: «Sigue en segundo plano «python …»: …» (vacío si no sigue nada).
export function backgroundLost(tabId, what) {
  const list = bgTasks.list(tabId);
  if (!list.length) return '';
  return `Sigue${list.length === 1 ? '' : 'n'} en segundo plano ${list.slice(0, 3).map((t) => `«${t.label}»`).join(', ')}${list.length > 3 ? '…' : ''}: si ${what} sin guardar, se corta${list.length === 1 ? '' : 'n'}. `;
}
const pushed = new Map(); // pestaña → la orden que ClaudHome ha pasado a segundo plano (para el aviso)

// Las filas de la pantalla viva de una pestaña (sin el historial), con las partidas unidas.
export function screenOf(tabId) {
  const view = views.get(tabId);
  if (!view || !view.term) return [];
  const buffer = view.term.buffer.active;
  const lines = [];
  for (let i = buffer.baseY; i < Math.min(buffer.length, buffer.baseY + view.term.rows); i += 1) {
    const row = buffer.getLine(i);
    if (!row) continue;
    const text = row.translateToString(true);
    if (row.isWrapped && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  return lines;
}

export const autoBackground = createAutoBackground({
  screenOf,
  onWrite: (tabId, fn) => {
    const view = views.get(tabId);
    if (!view || !view.term) return () => {};
    const sub = view.term.onWriteParsed(fn);
    return () => sub.dispose();
  },
  request: (tabId, toolUseId) => {
    api.ptyAutoBackground(tabId, toolUseId).then((ok) => { if (ok) pushed.set(tabId, toolUseId); }).catch(() => {});
  },
  after: (ms, fn) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); },
});

// El chip, para la barra o para una cabecera de la vista dividida (allí sin el título). Corto:
// cuántas tareas y los minutos de la más antigua; las órdenes, al pasar el ratón y, en la barra, al
// pulsarlo (la lista de debajo).
function fillChip(chip, tabId, toolbar) {
  const summary = chipSummary(bgTasks.list(tabId), Date.now());
  chip.hidden = !summary;
  if (!summary) return null;
  if (!chip.firstChild) {
    const dots = el('span', 'bg-dots');
    dots.setAttribute('aria-hidden', 'true');
    dots.append(el('i'), el('i'));
    chip.append(dots, el('span', 'bg-title', 'En segundo plano'), el('span', 'bg-count'), el('span', 'bg-time mono'));
  }
  chip.querySelector('.bg-count').textContent = summary.count;
  chip.querySelector('.bg-time').textContent = summary.time;
  chip.title = toolbar ? `${summary.head}: pulsa para ver cuáles y cuánto llevan` : summary.tip;
  return summary;
}

// La lista de la barra: cada orden con su tiempo, de la más antigua a la más nueva.
// Si siguen las mismas, solo cambian los tiempos: así no se pierde dónde estabas ni lo que seleccionabas.
function fillMenu(menu, summary) {
  const key = JSON.stringify(summary.rows.map((r) => r.label));
  const times = menu.querySelectorAll('.bg-row-time');
  if (menu.dataset.key === key && times.length === summary.rows.length) {
    summary.rows.forEach((row, i) => { if (times[i].textContent !== row.time) times[i].textContent = row.time; });
    return;
  }
  menu.dataset.key = key;
  menu.replaceChildren(el('div', 'bg-menu-head', `${summary.head} · Claude te avisa al terminar`));
  const list = el('ul', 'bg-menu-list');
  for (const row of summary.rows) {
    const item = el('li', 'bg-row');
    const what = el('span', 'bg-row-what mono', row.label);
    what.title = row.label;
    item.append(what, el('span', 'bg-row-time mono', row.time));
    list.append(item);
  }
  menu.append(list);
}

function closeBgMenu() {
  const menu = $('#bg-menu');
  if (!menu || menu.hidden) return false;
  menu.hidden = true;
  $('#tb-bg').setAttribute('aria-expanded', 'false');
  return true;
}

let ticker = null;
export function paintBackground() {
  const chip = $('#tb-bg');
  const summary = chip ? fillChip(chip, S.activeId, true) : null;
  const menu = $('#bg-menu');
  if (menu && !menu.hidden) { if (summary) fillMenu(menu, summary); else closeBgMenu(); }
  for (const head of document.querySelectorAll('.pane-head')) {
    const mini = head.querySelector('.bg-chip');
    if (mini && mini.dataset.tab) fillChip(mini, mini.dataset.tab, false);
  }
  if (bgTasks.any() && !ticker) ticker = setInterval(paintBackground, 5000);
  if (!bgTasks.any() && ticker) { clearInterval(ticker); ticker = null; }
}

// Pulsar el chip de la barra abre o cierra la lista; se cierra también al pulsar fuera o con Esc.
export function wireBackground() {
  $('#tb-bg').addEventListener('click', () => {
    if (closeBgMenu()) { focusTerminal(); return; } // lo que escribas vuelve a la terminal
    const summary = chipSummary(bgTasks.list(S.activeId), Date.now());
    if (!summary) return;
    const menu = $('#bg-menu');
    fillMenu(menu, summary);
    menu.hidden = false;
    // Que no se salga por la derecha con la ventana estrecha: se corre a la izquierda lo que sobre.
    menu.style.left = '0px';
    const over = menu.getBoundingClientRect().right - (window.innerWidth - 8);
    if (over > 0) menu.style.left = `${-Math.ceil(over)}px`;
    $('#tb-bg').setAttribute('aria-expanded', 'true');
  });
  document.addEventListener('mousedown', (e) => { if (!e.target.closest('.bg-wrap')) closeBgMenu(); }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && closeBgMenu()) { focusTerminal(); e.preventDefault(); e.stopPropagation(); }
  }, true);
}

// El chip pequeño de una cabecera de la vista dividida (render.js lo pone con las demás piezas).
export function headChip(tabId) {
  const chip = el('span', 'bg-chip bg-mini');
  chip.dataset.tab = tabId;
  fillChip(chip, tabId, false);
  return chip;
}

// Con cada aviso de Claude Code de esa pestaña (session-events.js). → true si ha cambiado lo que sigue
// en segundo plano (la barra inferior vuelve a contar lo que hay en marcha, para el aviso de cerrar).
export function backgroundHook(tabId, ev) {
  autoBackground.hook(tabId, ev);
  if (ev && ev.event === 'PostToolUse' && ev.backgroundStart && pushed.get(tabId) === ev.toolUseId) {
    pushed.delete(tabId);
    const view = views.get(tabId);
    toast(`Tu mensaje pasa delante: «${ev.backgroundStart.label}» sigue en segundo plano${view && S.activeId !== tabId ? ` en «${view.tab.name}»` : ''}. Claude te avisa al terminar.`, 7000);
  }
  if (!bgTasks.hook(tabId, ev)) return false;
  paintBackground();
  return true;
}

// La sesión se cierra o se reinicia: lo que tuviera en segundo plano se va con ella.
export function forgetBackground(tabId) {
  autoBackground.forget(tabId);
  pushed.delete(tabId);
  if (bgTasks.forget(tabId)) paintBackground();
}
