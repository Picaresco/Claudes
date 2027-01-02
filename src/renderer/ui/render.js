// ── Pintado ──────────────────────────────────────────────────────
import { renderActivity } from './activity.js';
import { arrange } from './arrange.js';
import { renderPowerButton, BOLT } from './superpowers.js';
import { codexInfo } from './codex.js';
import { statusOf } from './account-switch.js';
import { AT_WORK, colorHex, SIDES, SVG, EFFORT_LEVELS } from './constants.js';
import { paintContextButton, paintContextTab } from './context.js';
import { api, $, el } from './dom.js';
import { limitsSnap, tokensBreakdown, renderPlanLimits, setPieces } from './limits.js';

// El esfuerzo de razonamiento, en palabras de todos los días.
const EFFORTS = Object.fromEntries(EFFORT_LEVELS.map((e) => [e.level, e.label]));
import { logEntriesOf } from './log.js';
import { hidePreview } from './preview.js';
import { acknowledge, codexWait } from './session-events.js';
import { sleepAfterMs } from './sleep.js';
import {
  S, views, renamingId, draggingId, lastBusy, setLastBusy, panes, byId, clamp, visibleIds,
  applySwatch, swatch,
} from './state.js';
import { showView, focusTerminal } from './views.js';
import { paintOptimize } from './optimize.js';
import { paintBackground, headChip, bgTasks } from './background.js';
import { cronChip, paintCronChip } from './crons.js';

// Los elementos de cada pestaña se conservan de un pintado a otro: así, aunque algo cambie a mitad, no
// se corta la animación al elegir otra.
const DOTS = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><circle cx="3" cy="8" r="1.5"/><circle cx="8" cy="8" r="1.5"/><circle cx="13" cy="8" r="1.5"/></svg>';
const tabParts = new Map(); // pestaña → { node, shape (la línea de color y el fondo), main, cron (el reloj de sus tareas programadas), dots (el «⋯» de sus opciones), bar, fill, look }

function partsOf(id) {
  if (!tabParts.has(id)) {
    const parts = { node: el('div', 'tab'), shape: el('span', 'tab-shape'), main: el('button', 'tab-main'), cron: cronChip(id), dots: el('button', 'tab-dots'), bar: el('span', 'tab-usage'), fill: el('i'), look: '' };
    parts.node.dataset.id = id;
    parts.shape.setAttribute('aria-hidden', 'true');
    parts.main.setAttribute('role', 'tab');
    parts.dots.type = 'button';
    parts.dots.title = 'Opciones de la pestaña';
    parts.dots.setAttribute('aria-haspopup', 'dialog');
    parts.dots.setAttribute('aria-expanded', 'false');
    parts.dots.innerHTML = DOTS;
    parts.bar.append(parts.fill);
    tabParts.set(id, parts);
  }
  return tabParts.get(id);
}

function paintTab(tab, shown) {
  const view = views.get(tab.id);
  const st = statusOf(view);
  const parts = partsOf(tab.id);
  const { node, shape, main, cron, dots, bar, fill } = parts;
  if (main.parentNode !== node) node.replaceChildren(shape, main, cron, dots, bar); // nueva, o recién renombrada
  const hex = colorHex(tab.color);
  if (hex) node.style.setProperty('--c', hex);
  else node.style.removeProperty('--c');
  node.classList.toggle('shown', shown);
  node.classList.toggle('attn', Boolean(st.tone));

  main.setAttribute('aria-selected', String(tab.id === S.activeId));
  // El reloj con el número de tareas programadas de la sesión (ui/crons.js); sin ninguna, no sale.
  const crons = paintCronChip(cron, tab.id);
  const usage = view && view.usage && view.usage.pct !== null ? view.usage : null;
  main.setAttribute('aria-label', `${tab.name}, ${st.label.toLowerCase()}${tab.superpowers ? ', con SuperPowers' : ''}${usage ? `, conversación al ${usage.pct} %` : ''}${crons ? `, ${crons.split(':')[0]}` : ''}`);
  dots.setAttribute('aria-label', `Opciones de ${tab.name}`);
  const spent = limitsSnap.conversations[tab.id];
  main.title = `${tab.name} · ${st.label}\n${tab.cwd}${usage ? `\n${usageText(usage)}` : ''}${spent ? `\nTokens usados en esta conversación: ${nf.format(spent.total)} (${tokensBreakdown(spent)}).` : ''}\nBotón «⋯» o botón derecho: sus opciones (cerrar, cambiar nombre, color…)`;
  // Lo de dentro, solo si es otro: así tampoco se cortan el giro ni el parpadeo del icono.
  const look = JSON.stringify([st.icon, tab.name, Boolean(tab.superpowers)]);
  if (look !== parts.look) {
    parts.look = look;
    main.innerHTML = SVG[st.icon];
    // Los puntos de «te necesita» y «ha terminado» parpadean a la vez: la fase sale del reloj.
    const attnDot = main.querySelector('.dot-attn');
    if (attnDot) attnDot.style.animationDelay = `-${Date.now() % 1200}ms`;
    main.append(el('span', 'tab-name', tab.name));
    if (tab.superpowers) { // SuperPowers: un rayo que brilla
      const bolt = el('span', 'tab-bolt');
      bolt.innerHTML = BOLT;
      main.append(bolt);
    }
  }
  // Sin × en la pestaña: se cierra desde sus opciones («⋯» o botón derecho, ui/tabcard.js), con
  // Ctrl+Mayús+W o con el botón central del ratón.
  // Barrita de llenado de la conversación, en la parte de abajo de la pestaña.
  bar.hidden = !usage;
  if (usage) {
    bar.dataset.level = usageLevel(usage.pct);
    fill.style.width = `${clamp(usage.pct, 0, 100)}%`;
  }
  return node;
}

// Cuánto ocupa la conversación: «bajo» hasta el 60 %, «medio» hasta el 85 %, «alto» después.
export const usageLevel = (pct) => (pct >= 85 ? 'high' : pct >= 60 ? 'mid' : 'low');
export const nf = new Intl.NumberFormat('es-ES');

function usageText(usage) {
  const tokens = usage.used !== null ? ` (${nf.format(usage.used)} de ${nf.format(usage.size)} tokens)` : '';
  return `Conversación: ${usage.pct} % del contexto${tokens}`;
}

export function renderTabs() {
  if (renamingId || draggingId) return; // al terminar de renombrar o arrastrar se repintan
  const shown = new Set(visibleIds());
  const strip = $('#tabs');
  for (const id of tabParts.keys()) if (!byId(id)) tabParts.delete(id);
  const nodes = S.tabs.map((tab) => paintTab(tab, shown.has(tab.id)));
  const opened = strip.children.length > 0 && nodes.some((node) => !node.isConnected);
  arrange(strip, nodes);
  // La elegida sube y las demás bajan (styles.css). Una recién abierta se coloca antes abajo, para
  // que también suba; al arrancar la app, no se mueve ninguna.
  if (opened) strip.getBoundingClientRect();
  for (const node of nodes) node.classList.toggle('selected', node.dataset.id === S.activeId);
  fitStrip();
  const active = S.activeId && strip.querySelector(`.tab[data-id="${S.activeId}"]`);
  if (active) active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// La barra superior: las pestañas se estrechan hasta un mínimo; si aun así no caben (por
// ejemplo, al salir «Actualizar»), se compacta lo demás, paso a paso, hasta que quepan:
// 1) «Actualizar a vX» pasa a «Actualizar»; 2) sin el número de versión de la app; 3) pestañas
// más estrechas; 4) «Actualizar» y «Codex», solo con su icono o punto; 5) sin el nombre de la app;
// 6) las pestañas que no son la elegida, hasta quedarse en su icono con su color. Si ni así, la fila se desplaza.
const MAX_STRIP = 6;
let lastStrip = '';
function fitStrip() {
  const strip = $('#strip');
  const tabs = $('#tabs');
  const signature = [strip.clientWidth, tabs.children.length, $('#update-btn').hidden, $('#update-btn').textContent, $('#codex-status').hidden, $('#codex-status').textContent].join('|');
  if (signature === lastStrip) return;
  lastStrip = signature;
  for (let level = 0; level <= MAX_STRIP; level += 1) {
    strip.dataset.compact = String(level);
    if (tabs.scrollWidth <= tabs.clientWidth + 1) break;
  }
}
window.addEventListener('resize', () => fitStrip());
// Lo que cambia de ancho sin que cambien las pestañas: el botón de actualizar y el indicador de Codex.
new ResizeObserver(() => fitStrip()).observe($('#update-btn'));
new ResizeObserver(() => fitStrip()).observe($('#codex-status'));

export function renderToolbar() {
  const tab = byId(S.activeId);
  $('#toolbar').hidden = !tab;
  document.title = tab ? `${tab.name} · ClaudHome` : 'ClaudHome'; // lo que se ve en la barra de tareas
  if (!tab) return;
  applySwatch($('#tb-swatch'), tab.color);
  $('#tb-name').textContent = tab.name;
  $('#tb-path').textContent = tab.cwd;
  $('#tb-path').title = tab.cwd;
  paintBackground(); // «En segundo plano · 2 · 4 min», si sigue algo trabajando
  $('#btn-terminal').setAttribute('aria-pressed', String(Boolean(tab.extraOpen)));
  renderPowerButton();
  const logCount = logEntriesOf(tab).length;
  $('#log-badge').hidden = logCount === 0;
  $('#log-badge').textContent = logCount > 999 ? '999+' : String(logCount);
  paintContextButton(tab);
  for (const view of views.values()) paintContextTab(view);
  const activeView = views.get(tab.id);
  $('#tb-codex').hidden = !(activeView && activeView.codex && activeView.started && codexInfo && codexInfo.active);
  // «Deshacer la última mejora» de «Optimiza», en la rueda, si la hay (ui/optimize.js).
  paintOptimize(tab);
  $('#btn-swap').hidden = !S.split;
  $('#btn-split-label').textContent = S.split ? 'Cerrar división' : 'Dividir';
  $('#split-line').style.display = S.split ? 'none' : '';
}

export function renderHeads() {
  for (const side of SIDES) {
    const pane = panes[side];
    const view = S.split ? views.get(S.split[side]) : null;
    pane.el.classList.toggle('focused', Boolean(S.split) && S.focusSide === side);
    if (!view) { pane.head.replaceChildren(); continue; }
    const st = statusOf(view);
    const status = el('span', 'ph-status');
    if (st.tone) status.dataset.tone = st.tone;
    status.innerHTML = SVG[st.icon];
    status.append(st.label);
    pane.head.replaceChildren(
      swatch(view.tab.color),
      el('span', 'ph-name', view.tab.name),
      el('span', 'ph-path', view.tab.cwd),
      headChip(view.tab.id),
      status,
    );
  }
}

// La barra inferior, en una sola línea: si no cabe todo, se compacta por pasos (estilos de
// #statusbar[data-compact]) hasta que cabe: 1 sin la pista de atajos · 2 con las fechas
// abreviadas · 3 sin el esfuerzo del modelo · 4 de la CPU y la memoria, solo los números · 5 sin las
// fechas · 6 sin la CPU ni la memoria, el recuento de sesiones ni las barras del gasto, y en una
// línea pase lo que pase: si aun así no cabe, la parte izquierda se recorta (su texto entero queda
// en el texto emergente). Al haber sitio, vuelve a mostrarlo todo.
const ONE_LINE = 40; // px: más alto que esto es que ha saltado a otra línea
const MAX_COMPACT = 6;
let lastFit = '';
export function fitStatusbar() {
  const bar = $('#statusbar');
  // Solo se vuelve a medir si ha cambiado el ancho, el texto o lo que se ve.
  const shown = [...bar.querySelectorAll('.sb-item, .sb-usage, #sb-zoom')].map((node) => (node.hidden ? '0' : '1')).join('');
  const signature = `${bar.clientWidth}|${shown}|${bar.textContent}`;
  if (signature === lastFit) return;
  lastFit = signature;
  let level = 0;
  for (; level <= MAX_COMPACT; level += 1) {
    bar.dataset.compact = String(level);
    if (level === MAX_COMPACT || bar.offsetHeight <= ONE_LINE) break;
  }
  // En el último paso lo que no cabe se recorta: que se pueda leer entero al pasar el ratón.
  const left = bar.querySelector('.sb-left');
  left.title = level === MAX_COMPACT ? [...left.children].filter((node) => !node.hidden).map((node) => node.textContent.trim()).filter(Boolean).join(' · ') : '';
}
window.addEventListener('resize', () => fitStatusbar());

export function renderStatusbar() {
  let working = 0;
  let attn = 0;
  let done = 0;
  let failed = 0;
  let sleeping = 0;
  for (const view of views.values()) {
    if (['working', 'reviewing', 'planreview', 'consulting', 'closing'].includes(view.status)) working += 1;
    if (view.status === 'needs') attn += 1;
    if (view.status === 'done') done += 1;
    if (view.status === 'failed') failed += 1;
    if (view.status === 'sleeping') sleeping += 1;
  }
  const n = S.tabs.length;
  $('#sb-count').textContent = n === 0 ? 'Sin sesiones abiertas' : n === 1 ? '1 sesión abierta' : `${n} sesiones abiertas`;

  const workingEl = $('#sb-working');
  workingEl.hidden = working === 0;
  workingEl.innerHTML = SVG.working;
  workingEl.append(`${working} trabajando`);

  const attnEl = $('#sb-attn');
  attnEl.hidden = attn === 0;
  attnEl.innerHTML = SVG.attn;
  attnEl.append(attn === 1 ? '1 te necesita' : `${attn} te necesitan`);

  const doneEl = $('#sb-done');
  doneEl.hidden = done === 0;
  doneEl.innerHTML = SVG.done;
  doneEl.append(done === 1 ? '1 ha terminado' : `${done} han terminado`);

  const failedEl = $('#sb-failed');
  failedEl.hidden = failed === 0;
  failedEl.innerHTML = SVG.failed;
  failedEl.append(failed === 1 ? '1 con error' : `${failed} con error`);

  const sleepingEl = $('#sb-sleeping');
  sleepingEl.hidden = sleeping === 0;
  sleepingEl.innerHTML = SVG.off;
  sleepingEl.append(sleeping === 1 ? '1 dormida' : `${sleeping} dormidas`);
  sleepingEl.title = `Sesiones que llevaban ${Math.round(sleepAfterMs / 60000)} min esperando sin que las miraras: se han cerrado para liberar memoria y se retoman solas al abrir su pestaña.`;

  const tab = byId(S.activeId);
  const zoom = $('#sb-zoom');
  zoom.hidden = !tab;
  if (tab) zoom.textContent = `${Math.round((tab.zoom || 1) * 100)} %`;

  renderPlanLimits();

  // El modelo y el esfuerzo de la pestaña activa: «Opus 5.6 · esfuerzo muy alto». Si no cabe,
  // el esfuerzo es lo primero que se quita (se ve al pasar el ratón).
  const modelEl = $('#sb-model');
  const model = tab && views.get(tab.id) && views.get(tab.id).model;
  modelEl.hidden = !model;
  if (model) {
    const effort = model.effort ? EFFORTS[model.effort] || model.effort : null;
    setPieces(modelEl, [{ text: model.name }, effort ? { kind: 'extra', text: ` · esfuerzo ${effort}` } : null, model.fast ? { kind: 'extra', text: ' · rápido' } : null]);
    modelEl.title = `Modelo de esta pestaña: ${model.name}${model.id ? ` (${model.id})` : ''}.${effort ? `\nEsfuerzo de razonamiento: ${effort}${effort !== model.effort ? ` (${model.effort})` : ''}.` : ''}${model.fast ? '\nModo rápido activado.' : ''}\nSe cambian con el botón derecho sobre la pestaña.`;
  }
  // La conversación de cada pestaña ya se ve en su barrita (y sus tokens, al pasar el ratón):
  // la barra inferior solo lleva el uso semanal de Claude y de Codex.
  $('#sb-hint').textContent = S.split
    ? 'Ctrl+Alt+flechas cambia de lado · Ctrl+Tab cambia de pestaña'
    : 'Ctrl+Tab cambia de pestaña · Ctrl+1…9 va directa';
  fitStatusbar();

  // El proceso principal lo usa para avisar antes de cerrar con trabajo en curso (también lo que
  // sigue en segundo plano: cerrar la app es lo único que lo corta, y se pregunta).
  const busy = [...views.values()].filter((view) => AT_WORK.includes(view.status) || view.status === 'closing' || codexWait.pending(view.tab.id) || bgTasks.count(view.tab.id) > 0).length;
  if (busy !== lastBusy) {
    setLastBusy(busy);
    api.setSummary({ working: busy });
  }
}

export function renderAll() {
  renderTabs();
  renderToolbar();
  renderHeads();
  renderStatusbar();
  renderActivity();
}

// Coloca cada vista en su lado y actualiza todo lo demás.
export function layout() {
  hidePreview();
  if (S.split && (!byId(S.split.left) || !byId(S.split.right) || S.split.left === S.split.right)) S.split = null;
  if (!byId(S.activeId)) S.activeId = S.tabs[0] ? S.tabs[0].id : null;
  if (S.split) S.activeId = S.split[S.focusSide];

  const workspace = $('#workspace');
  workspace.classList.toggle('split', Boolean(S.split));
  if (S.split) workspace.style.setProperty('--ratio', String(S.split.ratio || 0.5));
  $('#empty').hidden = S.tabs.length > 0;
  $('#divider').hidden = !S.split;

  const assigned = S.split ? { left: S.split.left, right: S.split.right } : { left: S.activeId, right: null };
  for (const side of SIDES) {
    const pane = panes[side];
    const view = assigned[side] ? views.get(assigned[side]) : null;
    pane.el.hidden = !view;
    if (!view) pane.body.replaceChildren();
    else if (view.el.parentNode !== pane.body) pane.body.replaceChildren(view.el);
  }

  renderAll();
  requestAnimationFrame(() => {
    for (const id of visibleIds()) {
      const view = views.get(id);
      if (view) showView(view);
    }
    acknowledge();
    focusTerminal();
  });
}
