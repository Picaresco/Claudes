// ── Tarjeta del proyecto (el «⋯» de una pestaña o el botón derecho sobre ella) ──
// Sustituye al menú de antes: quién es (nombre, carpeta, estado, compartir la dirección en
// GitHub), cuánto lleva, el modelo y el esfuerzo, cuándo se compacta la conversación y las
// acciones de siempre (renombrar, color, nueva conversación, carpeta, cerrar).
// El modelo, el esfuerzo y el autocompactar se aplican juntos con «Aplicar» (un solo reinicio,
// ui/model.js). La tarjeta queda fijada a la pestaña pulsada aunque cambie la activa.
// Cabe entera, sin barras de desplazamiento (diseño A, elegido por el usuario el 2026-12-25): dos columnas con
// todo a la vista y, si la ventana es pequeña, las mismas partes repartidas en pestañas (place()).
import { statusOf } from './account-switch.js';
import { COLORS, EFFORT_LEVELS, colorHex } from './constants.js';
import { api, el } from './dom.js';
import { limitsSnap } from './limits.js';
import { modelName, modelKey, modelList, onModelList } from './families.js';
import { applyTabChoices, followsDefault, compactOf, isBusy, DEFAULT_COMPACT } from './model.js';
import { renderAll } from './render.js';
import { codexWait } from './session-events.js';
import { views, byId, save, toast } from './state.js';
import { startRename, closeTab, newConversation } from './tabs.js';
import { mins, powerLines, tokens } from './tabcard-words.js';
import { focusTerminal } from './views.js';

const MIN = 30;
const MAX = 95;
const PRESETS = [50, 70, 85, MAX];
const WIDE = 780; // el ancho de las dos columnas (.tc en styles.css)
const GAP = 8; // lo que se deja libre a los lados
const PARTS = [['acc', 'Acciones'], ['mod', 'Modelo'], ['com', 'Autocompactar'], ['pow', 'SuperPowers']]; // en una ventana pequeña
let card = null; // { id, node, choice, changed, x, y }
let onOpen = () => {}; // la ayuda del «⋯» (ui/tab-tip.js) se quita en cuanto se abre
let opened = 0; // cada apertura: lo que llega tarde de una anterior no abre nada

const ico = (d, size = 15) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICON = {
  share: '<circle cx="12" cy="3.5" r="1.8"/><circle cx="4" cy="8" r="1.8"/><circle cx="12" cy="12.5" r="1.8"/><path d="M5.6 7.1l4.8-2.6M5.6 8.9l4.8 2.6"/>',
  rename: '<path d="M11 2.5 13.5 5 6 12.5 2.8 13.2l.7-3.2z"/>',
  newconv: '<circle cx="8" cy="8" r="6"/><path d="M8 5v6M5 8h6"/>',
  folder: '<path d="M2 5h5l1.5-2H14v10H2z"/>',
  close: '<path d="M4 4l8 8M12 4l-8 8"/>',
};
const clampPct = (v) => Math.min(MAX, Math.max(MIN, Math.round(Number(v) || 50)));

// El «⋯» de una pestaña.
const dotsOf = (id) => document.querySelector(`#tabs .tab[data-id="${id}"] .tab-dots`);
function markDots(id, on) {
  const dots = dotsOf(id);
  if (dots) dots.setAttribute('aria-expanded', String(on));
}

function closeTabCard() {
  opened += 1; // y lo que estuviera abriéndose, ya no se abre
  if (!card) return false;
  card.node.remove();
  markDots(card.id, false);
  card = null;
  return true;
}

// El modelo y el esfuerzo con los que está (o estará) la pestaña. El modelo, como su familia (opus,
// sonnet…) si es el de ahora de alguna: es lo que se elige y lo que se guarda.
function current(tab, view) {
  const m = (view && view.model) || {};
  return { model: modelKey(m.id || tab.model || null), effort: m.effort || tab.effort || null };
}

// La lista de modelos ha cambiado con la tarjeta abierta (acaba de llegar la de ahora, o se ha
// cambiado de cuenta): lo que estuviera elegido y ya no se ofrezca vuelve a ser lo que tiene la pestaña.
onModelList(() => {
  if (!card) return;
  const tab = byId(card.id);
  const view = views.get(card.id);
  if (!tab || !view) { closeTabCard(); return; }
  const now = current(tab, view);
  card.choice.model = modelKey(card.choice.model);
  if (card.choice.model !== now.model && !modelList().some((m) => m.alias === card.choice.model)) card.choice.model = now.model || modelList()[0].alias;
  paint();
  place(); // con más modelos crece
});

function paint() {
  if (!card) return;
  const { id, node, choice } = card;
  const tab = byId(id);
  const view = views.get(id);
  if (!tab || !view) { closeTabCard(); return; }
  const now = current(tab, view);
  // Modelo
  const list = modelList().map((m) => ({ key: m.alias, name: m.name, desc: m.desc }));
  if (now.model && !list.some((m) => m.key === now.model)) list.push({ key: now.model, name: (view.model && view.model.id === now.model && view.model.name) || modelName(now.model) }); // uno antiguo, o de otra cuenta: con el nombre que le da su sesión
  node.querySelector('.tc-models').replaceChildren(...list.map((m) => {
    const b = el('button', 'tc-model');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(choice.model === m.key));
    b.title = m.desc || m.name;
    b.append(el('span', 'tc-model-name', m.name));
    if (now.model === m.key) b.append(el('span', 'tc-now', 'ahora'));
    b.addEventListener('click', () => { choice.model = m.key; paint(); });
    return b;
  }));
  node.querySelector('.tc-efforts').replaceChildren(...EFFORT_LEVELS.map((e) => {
    const b = el('button', 'mm-effort', e.label);
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(choice.effort === e.level));
    b.title = `${e.label[0].toUpperCase()}${e.label.slice(1)}: ${e.desc}`;
    b.addEventListener('click', () => { choice.effort = e.level; paint(); });
    return b;
  }));
  // Autocompactar
  const usage = view.usage && view.usage.pct !== null ? view.usage : null;
  const pct = choice.compact; // null: «Automático» (lo decide Claude Code)
  const auto = pct === null;
  node.querySelector('.tc-ac-value').textContent = auto ? 'Automático' : `${pct} %`;
  node.querySelector('.tc-track').classList.toggle('tc-auto', auto);
  node.querySelector('.tc-used').style.width = `${usage ? Math.min(100, usage.pct) : 0}%`;
  const zone = node.querySelector('.tc-zone');
  zone.hidden = auto;
  if (!auto) zone.style.left = `${pct}%`;
  const range = node.querySelector('.tc-range');
  if (!auto && Number(range.value) !== pct) range.value = String(pct);
  range.setAttribute('aria-valuetext', auto ? 'Automático' : `${pct} %`);
  node.querySelector('.tc-legend-now').textContent = usage ? `Ahora al ${usage.pct} %` : 'Aún sin medir';
  node.querySelector('.tc-legend-at').textContent = auto ? 'La resume cuando decide Claude Code' : `Se resume sola al ${pct} %`;
  for (const b of node.querySelectorAll('.tc-preset')) b.classList.toggle('on', b.dataset.v === 'auto' ? auto : Number(b.dataset.v) === pct);
  // ¿Hay algo que aplicar?
  const modelChanged = choice.model !== now.model || choice.effort !== now.effort || choice.saveDefault !== followsDefault(tab);
  const applied = view.started && !view.exited ? view.compactApplied : null;
  const compactChanged = pct !== compactOf(tab) || (applied !== null && applied !== pct);
  const changed = modelChanged || compactChanged;
  node.querySelector('.tc-apply-btn').disabled = !changed; // el pie está siempre: así la tarjeta no cambia de alto
  const running = view.started && !view.exited;
  node.querySelector('.tc-apply-text').textContent = !changed
    ? 'El modelo, el esfuerzo y el autocompactar se cambian con «Aplicar».'
    : !running ? 'Se usará al abrir la pestaña.'
    : isBusy(view) ? `Se aplicará cuando ${codexWait.pending(card.id) ? 'Codex conteste' : 'Claude termine'}.` : 'Se reinicia y sigue con la misma conversación.';
  card.changed = { model: modelChanged, compact: compactChanged };
}

// La «i» de un título: su explicación sale al pasar el ratón o al llegar con el teclado, sin ocupar sitio.
const more = (what, tip) => `<button class="tc-more" type="button" aria-label="Más sobre ${what}" aria-describedby="${tip}">i</button>`;

function build(id) {
  const tab = byId(id);
  const view = views.get(id);
  const st = statusOf(view);
  const hex = colorHex(tab.color) || '#8B929D';
  const node = el('div', 'tc');
  node.setAttribute('role', 'dialog');
  node.setAttribute('aria-label', `Proyecto «${tab.name}»`);
  node.style.setProperty('--c', hex);
  const usage = view && view.usage && view.usage.pct !== null ? view.usage : null;
  const spent = limitsSnap.conversations[id];
  node.innerHTML = `
    <div class="tc-head">
      <div class="tc-sw" aria-hidden="true"></div>
      <div class="tc-id"><div class="tc-name"></div><div class="tc-path"></div></div>
      <span class="tc-state"></span>
      <button class="tc-share" type="button" disabled aria-label="Copiar la dirección del proyecto en GitHub">${ico(ICON.share)}</button>
    </div>
    <div class="tc-tabs" role="tablist" aria-label="Partes de la tarjeta">${PARTS.map(([key, name]) => `<button class="tc-tab" type="button" role="tab" data-at="${key}">${name}</button>`).join('')}</div>
    <div class="tc-body">
      <div class="tc-col">
        <div class="tc-sec" data-part="mod">
          <h4>Modelo</h4>
          <div class="tc-models" role="radiogroup" aria-label="Modelo"></div>
          <h4>Esfuerzo</h4>
          <div class="mm-seg tc-efforts" role="radiogroup" aria-label="Esfuerzo"></div>
          <p class="tc-note tc-power-effort" hidden>Con SuperPowers trabaja como mínimo con esfuerzo alto, elijas el que elijas.</p>
          <label class="mm-check" title="Lo guarda como tu configuración de Claude Code"><input class="tc-default" type="checkbox"> <span>Usar también en las sesiones nuevas</span></label>
        </div>
        <div class="tc-sec" data-part="com">
          <div class="tc-ac-top"><h4>Autocompactar</h4>${more('autocompactar', 'tc-tip-com')}<b class="tc-ac-value"></b></div>
          <div class="tc-track">
            <div class="tc-rail"><i class="tc-used"></i><i class="tc-zone"></i></div>
            <input class="tc-range" type="range" min="0" max="100" step="1" aria-label="Autocompactar al llegar a este porcentaje de la conversación">
          </div>
          <div class="tc-legend"><span class="tc-legend-now"></span><span class="tc-legend-at"></span></div>
          <div class="tc-presets"><button type="button" class="tc-preset" data-v="auto">Automático</button>${PRESETS.map((v) => `<button type="button" class="tc-preset" data-v="${v}">${v} %</button>`).join('')}</div>
          <p id="tc-tip-com" class="tc-tip tc-tip-up" role="tooltip">Al llenarse, Claude resume la conversación y sigue. «Automático», el de serie, usa el punto que elige Claude Code (hoy, hacia los 400 000 tokens en las sesiones de 1 M). Con un porcentaje, más bajo gasta menos (cada mensaje lleva menos historia) y más alto recuerda más detalle. Solo esta pestaña.</p>
        </div>
      </div>
      <div class="tc-col">
        <div class="tc-sec tc-stats" data-part="acc">
          <div class="tc-stat"><small>Conversación</small><span class="tc-conv"></span></div>
          <div class="tc-stat"><small>Gastado en ella</small><span class="tc-spent"></span></div>
        </div>
        <div class="tc-sec tc-power" data-part="pow" hidden></div>
        <div class="tc-acts" data-part="acc">
          <button class="tc-row" data-act="rename" type="button">${ico(ICON.rename)}Cambiar nombre<kbd>F2</kbd></button>
          <button class="tc-row" data-act="newconv" type="button">${ico(ICON.newconv)}Nueva conversación</button>
          <button class="tc-row" data-act="folder" type="button">${ico(ICON.folder)}Abrir la carpeta en el Explorador</button>
          <div class="tc-colors" role="radiogroup" aria-label="Color de la pestaña"><span>Color</span></div>
          <button class="btn tc-close" data-act="close" type="button" title="Cerrar pestaña (Ctrl+Mayús+W)">${ico(ICON.close)}Cerrar pestaña</button>
        </div>
      </div>
    </div>
    <div class="tc-apply"><span class="tc-apply-text"></span><button class="btn btn-primary tc-apply-btn" type="button">Aplicar</button></div>
`;
  node.querySelector('.tc-sw').textContent = (tab.name.trim()[0] || '?').toUpperCase();
  node.querySelector('.tc-name').textContent = tab.name;
  const where = node.querySelector('.tc-path');
  where.textContent = tab.cwd;
  where.title = tab.cwd;
  const state = node.querySelector('.tc-state');
  state.textContent = st.label.split(',')[0];
  state.title = st.label;
  if (st.tone) state.dataset.tone = st.tone;
  else if (view && ['working', 'reviewing', 'planreview', 'consulting'].includes(view.status)) state.dataset.tone = 'work';
  node.querySelector('.tc-conv').textContent = usage ? `${usage.pct} %${usage.used !== null && usage.used !== undefined ? ` · ${tokens(usage.used)}` : ''}` : '—';
  node.querySelector('.tc-spent').textContent = spent && spent.total ? `${tokens(spent.total)} tokens` : '—';
  const colors = node.querySelector('.tc-colors');
  for (const c of COLORS) {
    const b = el('button', 'tc-color');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String((tab.color || '') === c.key));
    b.title = c.name;
    b.setAttribute('aria-label', c.name);
    if (c.hex) b.style.background = c.hex;
    else b.classList.add('none');
    b.addEventListener('click', () => {
      tab.color = c.key;
      renderAll();
      save();
      node.style.setProperty('--c', c.hex || '#8B929D');
      for (const other of colors.querySelectorAll('.tc-color')) other.setAttribute('aria-checked', String(other === b));
    });
    colors.append(b);
  }
  return node;
}

// La sección «SuperPowers en este proyecto»: tareas con y sin, lo que tardan y lo que ha visto ClaudHome (powerLines).
function fillPower(box, s) {
  box.replaceChildren();
  const head = el('div', 'tc-ac-top');
  head.innerHTML = `<h4 class="tc-power-h"><svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16"><path d="M9.2 1.5 3.5 9h4l-1 5.5L12.5 7h-4z" fill="currentColor"/></svg>SuperPowers en este proyecto</h4>${more('cómo se mide', 'tc-tip-pow')}`;
  const sides = el('div', 'tc-power-sides');
  const side = (label, x, cls) => {
    const d = el('div', `tc-power-side ${cls}`);
    d.append(el('small', '', label), el('b', '', x.turns === 1 ? '1 tarea' : `${x.turns} tareas`), el('span', '', x.turns ? ` · ${mins(x.minutes)}` : ''));
    if (x.turns) d.title = `${mins(x.minutes)} de media por tarea`;
    return d;
  };
  sides.append(side('Con SuperPowers', s.with, 'on'), side('Sin', s.without, 'off'));
  const lines = el('ul', 'tc-power-lines');
  lines.append(...powerLines(s).map((text) => el('li', '', text)));
  const tip = el('p', 'tc-tip', 'Solo cuenta las tareas que cambian algo; el tiempo es la media de cada una. Lo mide ClaudHome con lo que ve (pruebas, cambios, revisiones), no con lo que dice Claude. De lo que señala Codex no se sabe cuánto era un problema de verdad. No es una comparación exacta: tú eliges en qué tareas lo enciendes.');
  tip.id = 'tc-tip-pow';
  tip.setAttribute('role', 'tooltip');
  box.append(head, sides, lines, tip);
  box.hidden = false;
  card.node.querySelector('.tc-tab[data-at="pow"]').hidden = false;
}

// La parte que se ve en una ventana pequeña.
function showPart(at) {
  const { node } = card;
  node.dataset.at = at;
  for (const b of node.querySelectorAll('.tc-tab')) {
    b.setAttribute('aria-selected', String(b.dataset.at === at));
    b.tabIndex = b.dataset.at === at ? 0 : -1;
  }
}

// Sitio: bajo la pestaña y sin salirse de la ventana. En dos columnas si caben; si no, por partes.
function place() {
  const { id, node, x, y } = card;
  const strip = document.querySelector(`#tabs .tab[data-id="${id}"]`);
  const top = strip ? strip.getBoundingClientRect().bottom + 4 : y + 8;
  const room = window.innerHeight - top - 12;
  node.style.maxHeight = 'none';
  node.dataset.look = 'wide';
  if (window.innerWidth < WIDE + 2 * GAP || node.offsetHeight > room) node.dataset.look = 'parts';
  node.style.maxHeight = `${Math.round(room)}px`;
  node.style.top = `${Math.round(top)}px`;
  node.style.left = `${Math.round(Math.max(GAP, Math.min(x - 40, window.innerWidth - node.offsetWidth - GAP)))}px`;
}

function act(what) {
  const id = card && card.id;
  const tab = byId(id);
  if (!tab) return;
  closeTabCard();
  if (what === 'rename') startRename(id);
  else if (what === 'newconv') newConversation(id);
  else if (what === 'folder') api.openPath(tab.cwd);
  else if (what === 'close') closeTab(id);
}

// Abre la tarjeta de la pestaña `id` junto al punto (x, y) donde se pulsó.
export async function openTabCard(id, x, y) {
  closeTabCard();
  const mine = opened;
  // Lo que ha aportado SuperPowers en este proyecto (si se ha usado). Se espera un momento, para que la tarjeta no
  // cambie de tamaño nada más abrirse; si tarda más, se añade al llegar.
  const asked = api.powerStats(id).catch(() => null);
  const stats = await Promise.race([asked, new Promise((done) => { setTimeout(done, 150); })]);
  if (mine !== opened) return;
  const tab = byId(id);
  const view = views.get(id);
  if (!tab || !view) return;
  const now = current(tab, view);
  const choice = {
    model: now.model || modelList()[0].alias,
    effort: now.effort || 'high',
    saveDefault: followsDefault(tab),
    compact: compactOf(tab),
  };
  const node = build(id);
  card = { id, node, choice, changed: { model: false, compact: false }, x, y };
  document.body.append(node);
  markDots(id, true);
  onOpen();

  node.querySelector('.tc-default').checked = choice.saveDefault;
  node.querySelector('.tc-default').addEventListener('change', (e) => { choice.saveDefault = e.target.checked; paint(); });
  const range = node.querySelector('.tc-range');
  range.addEventListener('input', () => { choice.compact = clampPct(range.value); paint(); });
  // En Automático, pulsar en la barra elige ese punto aunque coincida con el valor que tenía (sin «input»).
  range.addEventListener('pointerup', () => { if (choice.compact === null) { choice.compact = clampPct(range.value); paint(); } });
  for (const b of node.querySelectorAll('.tc-preset')) b.addEventListener('click', () => { choice.compact = b.dataset.v === 'auto' ? DEFAULT_COMPACT : Number(b.dataset.v); paint(); });
  node.querySelector('.tc-apply-btn').addEventListener('click', () => {
    const picked = { ...choice };
    const changed = { ...card.changed };
    closeTabCard();
    applyTabChoices(id, picked, changed).catch((err) => api.log(`tarjeta: ${err.message}`));
  });
  for (const b of node.querySelectorAll('[data-act]')) b.addEventListener('click', () => act(b.dataset.act));
  node.querySelector('.tc-power-effort').hidden = tab.superpowers !== true;
  const tabs = [...node.querySelectorAll('.tc-tab')];
  tabs.find((b) => b.dataset.at === 'pow').hidden = true; // hasta que haya algo que contar
  for (const b of tabs) {
    b.addEventListener('click', () => showPart(b.dataset.at));
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const seen = tabs.filter((other) => !other.hidden);
      const next = seen[(seen.indexOf(b) + (e.key === 'ArrowRight' ? 1 : -1) + seen.length) % seen.length];
      e.preventDefault();
      showPart(next.dataset.at);
      next.focus();
    });
  }
  showPart('acc');
  if (stats) fillPower(node.querySelector('.tc-power'), stats);
  else asked.then((late) => { if (late && card && card.node === node) { fillPower(node.querySelector('.tc-power'), late); place(); } });
  // La dirección en GitHub la sabe el proceso principal (git).
  const share = node.querySelector('.tc-share');
  share.title = 'Buscando la dirección del proyecto en GitHub…';
  api.tabRepo(id, tab.cwd).then((url) => {
    if (!card || card.id !== id) return;
    if (!url) { share.title = 'Este proyecto no está en GitHub (su carpeta no tiene un remoto de github.com).'; return; }
    share.disabled = false;
    share.title = `Copiar la dirección del proyecto en GitHub para compartirla:\n${url}`;
    share.onclick = () => { api.clipboardWrite(url); toast(`Dirección del proyecto copiada: ${url}`); };
  }).catch(() => { share.title = 'No se ha podido mirar si el proyecto está en GitHub.'; });
  paint();
  place();
  const first = node.querySelector(node.dataset.look === 'wide' ? '.tc-models [aria-checked="true"]' : '.tc-tab[aria-selected="true"]');
  if (first) first.focus();
}

export const onTabCard = (fn) => { onOpen = fn; };

// La abre el «⋯» de su pestaña (ui/events.js) o la ayuda que lo presenta. Con la suya ya abierta, la cierra.
export function openCardFrom(id) {
  if (card && card.id === id) { closeTabCard(); focusTerminal(); return; }
  const tab = document.querySelector(`#tabs .tab[data-id="${id}"]`);
  if (!tab) return;
  const box = tab.getBoundingClientRect();
  openTabCard(id, box.left + 40, box.bottom).catch((err) => api.log(`tarjeta: ${err.message}`)); // place() resta esos 40: queda alineada con la pestaña
}

export function wireTabCard() {
  document.addEventListener('mousedown', (e) => {
    if (!card || card.node.contains(e.target)) return;
    const dots = dotsOf(card.id);
    if (e.button === 0 && dots && dots.contains(e.target)) return; // su «⋯»: la cierra el clic (si no, se cerraría y se volvería a abrir)
    closeTabCard();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && closeTabCard()) { focusTerminal(); e.preventDefault(); e.stopPropagation(); }
  }, true);
  window.addEventListener('resize', () => { if (card) place(); }); // sigue abierta, con lo elegido, y cabe en el tamaño nuevo
  // Si la pestaña se cierra o cambia mucho mientras está abierta, se repinta o se cierra sola.
  setInterval(() => { if (card && !byId(card.id)) closeTabCard(); }, 1000);
}
