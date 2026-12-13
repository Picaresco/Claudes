// ── En segundo plano: el chip de la cabecera y el Ctrl+B por ti ──
// La lógica está en ui/background-tasks.js. Aquí se pinta el chip «En segundo plano · 2 · 4 min»
// (dos puntos que giran y se pasan los colores) en la barra de la sesión activa y en las cabeceras de
// la vista dividida; al pulsar cualquiera sale la lista de lo que sigue, con su tiempo. También se
// conecta el Ctrl+B automático con las terminales.
import { $, api, el } from './dom.js';
import { views, S, toast } from './state.js';
import { createBackgroundTasks, createAutoBackground, wrapUpNote, chipSummary, placeMenu } from './background-tasks.js';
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
// cuántas tareas y los minutos de la más antigua; al pulsarlo, la lista con las órdenes.
function fillChip(chip, tabId) {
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
  chip.title = `${summary.head}: pulsa para ver cuáles y cuánto llevan`;
  return summary;
}

// La lista: cada orden con su tiempo, de la más antigua a la más nueva.
// Si siguen las mismas, solo cambian los tiempos: así no se pierde dónde estabas ni lo que seleccionabas.
function fillMenu(menu, summary) {
  const key = JSON.stringify(summary.rows.map((r) => [r.label, r.command || ''])); // con la orden: su texto al pasar el ratón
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
    // Qué hace (en palabras de Claude) o, si no lo ha dicho, la orden; la orden, al pasar el ratón.
    const what = el('span', row.command ? 'bg-row-what' : 'bg-row-what mono', row.label);
    what.title = row.command ? `Orden: ${row.command}` : row.label;
    item.append(what, el('span', 'bg-row-time mono', row.time));
    list.append(item);
  }
  menu.append(list);
}

// Una sola lista para todos los chips: la de la barra (la pestaña activa) o la de un lado de la vista
// dividida (su pestaña). open = { tabId, mini } mientras se ve.
let open = null;
const chipFor = (o) => (o.mini ? document.querySelector(`.pane-head .bg-mini[data-tab="${CSS.escape(o.tabId)}"]`) : $('#tb-bg'));

function closeBgMenu() {
  const menu = $('#bg-menu');
  if (!open || !menu) return false;
  const chip = chipFor(open);
  if (chip) chip.setAttribute('aria-expanded', 'false');
  open = null;
  menu.hidden = true;
  return true;
}

function openBgMenu(chip, tabId, mini) {
  const summary = chipSummary(bgTasks.list(tabId), Date.now());
  if (!summary) return;
  const menu = $('#bg-menu');
  fillMenu(menu, summary);
  menu.hidden = false;
  const place = placeMenu(chip.getBoundingClientRect(), menu.getBoundingClientRect().width, window.innerWidth);
  menu.style.left = `${place.left}px`;
  menu.style.top = `${place.top}px`;
  open = { tabId, mini };
  chip.setAttribute('aria-expanded', 'true');
}

// Pulsar un chip abre su lista; pulsar el mismo otra vez la cierra (y lo que escribas vuelve a la
// terminal). Pulsar el otro chip cambia a la suya.
function toggleBgMenu(chip, tabId, mini) {
  const same = open && open.tabId === tabId && open.mini === mini;
  closeBgMenu();
  if (same) { focusTerminal(); return; }
  openBgMenu(chip, tabId, mini);
}

let ticker = null;
export function paintBackground() {
  const chip = $('#tb-bg');
  if (chip) fillChip(chip, S.activeId);
  for (const head of document.querySelectorAll('.pane-head')) {
    const mini = head.querySelector('.bg-chip');
    if (mini && mini.dataset.tab) fillChip(mini, mini.dataset.tab);
  }
  // La lista abierta sigue al día; se cierra si su chip ya no está (otra pestaña, sin tareas).
  if (open) {
    const anchor = chipFor(open);
    const summary = chipSummary(bgTasks.list(open.tabId), Date.now());
    const gone = !anchor || anchor.hidden || !summary || (!open.mini && open.tabId !== S.activeId);
    if (gone) closeBgMenu();
    else { anchor.setAttribute('aria-expanded', 'true'); fillMenu($('#bg-menu'), summary); }
  }
  if (bgTasks.any() && !ticker) ticker = setInterval(paintBackground, 5000);
  if (!bgTasks.any() && ticker) { clearInterval(ticker); ticker = null; }
}

// Se cierra también al pulsar fuera, con Esc o al cambiar el tamaño de la ventana.
export function wireBackground() {
  $('#tb-bg').addEventListener('click', () => toggleBgMenu($('#tb-bg'), S.activeId, false));
  // El de un lado de la vista dividida se abre al apretar el ratón: si ese lado no era el activo, al
  // pulsar se rehace su cabecera y el clic ya no llegaría al chip. Con el teclado (Intro o espacio),
  // con el clic, que no trae pulsación (detail 0).
  const miniOf = (e) => e.target instanceof Element && e.target.closest('.pane-head .bg-mini');
  document.addEventListener('mousedown', (e) => {
    const mini = miniOf(e);
    if (mini && mini.dataset.tab) {
      if (e.button !== 0) return;
      e.preventDefault(); // el teclado no se queda en el chip: sigue en la terminal
      toggleBgMenu(mini, mini.dataset.tab, true);
      return;
    }
    if (!(e.target instanceof Element && e.target.closest('#tb-bg, #bg-menu'))) closeBgMenu();
  }, true);
  document.addEventListener('click', (e) => {
    const mini = miniOf(e);
    if (mini && mini.dataset.tab && e.detail === 0) toggleBgMenu(mini, mini.dataset.tab, true);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && closeBgMenu()) { focusTerminal(); e.preventDefault(); e.stopPropagation(); }
  }, true);
  window.addEventListener('resize', () => closeBgMenu());
}

// El chip pequeño de una cabecera de la vista dividida (render.js lo pone con las demás piezas).
export function headChip(tabId) {
  const chip = el('button', 'bg-chip bg-mini');
  chip.type = 'button';
  chip.dataset.tab = tabId;
  chip.setAttribute('aria-haspopup', 'true');
  chip.setAttribute('aria-controls', 'bg-menu');
  chip.setAttribute('aria-expanded', String(Boolean(open && open.mini && open.tabId === tabId)));
  fillChip(chip, tabId);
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
