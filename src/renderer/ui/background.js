// ── En segundo plano: el chip de la cabecera y el Ctrl+B por ti ──
// La lógica está en ui/background-tasks.js. Aquí se pinta el chip «En segundo plano · <orden> · 1:47»
// (dos puntos que giran y se pasan los colores) en la barra de la sesión activa y en las cabeceras de
// la vista dividida, y se conecta el Ctrl+B automático con las terminales.
import { $, api, el } from './dom.js';
import { views, S, toast } from './state.js';
import { createBackgroundTasks, createAutoBackground, wrapUpNote } from './background-tasks.js';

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

const time = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`;
};

// El chip, para la barra (entero) o para una cabecera de la vista dividida (compact: sin la orden).
function fillChip(chip, tabId, compact) {
  const list = bgTasks.list(tabId);
  chip.hidden = list.length === 0;
  if (!list.length) return;
  const now = Date.now();
  const first = list[0];
  if (!chip.firstChild) {
    const dots = el('span', 'bg-dots');
    dots.setAttribute('aria-hidden', 'true');
    dots.append(el('i'), el('i'));
    chip.append(dots, el('span', 'bg-title', 'En segundo plano'), el('span', 'bg-what mono'), el('span', 'bg-more'), el('span', 'bg-time mono'));
  }
  chip.querySelector('.bg-what').textContent = compact ? '' : first.label;
  chip.querySelector('.bg-what').hidden = compact;
  chip.querySelector('.bg-more').textContent = list.length > 1 ? `+${list.length - 1}` : '';
  chip.querySelector('.bg-more').hidden = list.length < 2;
  chip.querySelector('.bg-time').textContent = time(now - first.since);
  chip.title = `Sigue trabajando en segundo plano (Claude te avisa al terminar):\n${list.map((t) => `• ${t.label} · ${time(now - t.since)}`).join('\n')}`;
}

let ticker = null;
export function paintBackground() {
  const chip = $('#tb-bg');
  if (chip) fillChip(chip, S.activeId, false);
  for (const head of document.querySelectorAll('.pane-head')) {
    const mini = head.querySelector('.bg-chip');
    if (mini && mini.dataset.tab) fillChip(mini, mini.dataset.tab, true);
  }
  if (bgTasks.any() && !ticker) ticker = setInterval(paintBackground, 1000);
  if (!bgTasks.any() && ticker) { clearInterval(ticker); ticker = null; }
}

// El chip pequeño de una cabecera de la vista dividida (render.js lo pone con las demás piezas).
export function headChip(tabId) {
  const chip = el('span', 'bg-chip bg-mini');
  chip.dataset.tab = tabId;
  fillChip(chip, tabId, true);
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
