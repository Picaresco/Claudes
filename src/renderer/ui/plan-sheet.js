// ── Ficha «Ver detalle» del plan ─────────────────────────────────
// Se abre con el botón azul de la cabecera del plan: crece desde él y vuelve a él al cerrarla (con
// la X, Esc o pulsando fuera). «Resumen»: una fila por punto. «Detallado»: una tarjeta por punto,
// en carrusel (flechas, teclas ← →, pestañas o deslizando). Se actualiza sola mientras está abierta.
//
// Nunca hay barra de desplazamiento. El Resumen prueba la letra más grande que quepa y, si no
// basta, recorta los textos, se queda con lo esencial y, con muchos puntos, usa varias columnas.
// Las tarjetas hacen lo mismo y enseñan los archivos por páginas. Lo que no cabe ni así, con la
// letra aún legible, también se pasa por páginas: siempre se puede llegar a todo.
//
// Los textos son de Claude; los tiempos, archivos, pruebas y capturas, lo que ve ClaudHome
// (src/main/plan-detail.js), también lo que cambian las órdenes y los guiones (plan-files.js). Se
// señalan los cambios del propio plan con el trabajo empezado, y al pie, lo que ha cambiado sin un
// punto claro o si no se puede ver todo. Los cálculos están en plan-sheet-data.js.
import { api, $, el } from './dom.js';
import { focusTerminal } from './views.js';
import {
  NONE, STATE, timeText, titleText, namesText, testInfo, fileRows, fileChips, marks, planNotes, meterText, grid, pageOf, tabWindow, largest,
} from './plan-sheet-data.js';

const ROW_TIERS = [[], ['lean'], ['lean', 'leaner'], ['lean', 'leaner', 'leanest']]; // cómo se recorta el Resumen
const CARD_TIERS = [ // y las tarjetas (files: archivos por página)
  { files: 8, min: 0.8, cls: [] }, { files: 5, min: 0.8, cls: ['lean'] }, { files: 3, min: 0.8, cls: ['lean', 'leaner'] },
  { files: 2, min: 0.76, cls: ['lean', 'leaner', 'leanest'] }, { files: 1, min: 0.74, cls: ['lean', 'leaner', 'leanest'] },
];
const NEAR = 2; // tarjetas que se preparan a cada lado de la activa
const TAB_WIDTH = 46; // lo mínimo de una pestaña (el número y su punto de color)
const REFRESH = 200; // ms que se juntan los cambios antes de pedir los datos otra vez
const POLL = 5000; // con la ficha abierta, cada cuánto se piden (lo cambiado a mano no avisa)
const FOOT = {
  sum: 'Pulsa un punto para verlo en detalle.',
  det: 'Los textos los escribe Claude. Los tiempos, archivos, pruebas y capturas son lo que ha visto ClaudHome.',
};
const CHECK = '✓';

let tab = null; // la pestaña de la ficha abierta
let data = null; // { request, at, steps }
let drawn = ''; // lo pintado, para no repetirlo si no cambia
let view = 'sum';
let current = null; // id del punto activo en Detallado
let rowsAt = 0; // primer punto de la página del Resumen
const filesAt = new Map(); // id del punto → primer archivo de su página
const cards = new Map(); // id del punto → su tarjeta
let asked = 0; // la última petición de datos: las anteriores ya no valen
let refresh = null;
let ticker = null;
let poll = null;
let frame = 0;
let closing = false;
let byKey = false; // abierta con el teclado: al cerrarla, el foco vuelve a su botón
let switched = 0; // el último cambio de vista

const dialog = () => $('#dlg-plan');
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const indexOf = (id) => data.steps.findIndex((s) => s.id === id);
const at = () => Math.max(0, indexOf(current));
const hhmm = (ms) => new Date(ms).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
const elapsed = () => Date.now() - data.at;

// ── Piezas ──
function timeNode(step, before = '') {
  const node = el('span', 'ps-time');
  node.dataset.time = step.id;
  node.dataset.before = before;
  const text = timeText(step, elapsed());
  node.textContent = text ? `${before}${text}` : '';
  return node;
}
function pill(info) {
  const node = el('span', 'ps-pill', info.text);
  node.dataset.tone = info.tone;
  if (info.title) node.title = info.title;
  return node;
}
// Añadido, Cambiado, Reabierto: lo que ha cambiado del punto con el plan ya empezado.
const tags = (step) => marks(step).map((mark) => {
  const node = el('span', 'ps-tag', mark.text);
  node.title = mark.title;
  return node;
});
const titleOf = (step) => (step.was ? `${step.text} (antes: «${step.was}»)` : step.text);
function badge(step, time) {
  const node = el('span', 'ps-badge', STATE[step.status]);
  if (time && step.status === 'done') node.append(timeNode(step, ' · '));
  return node;
}
// «1–8 de 14» con sus flechas. move(hacia dónde).
function pager(node, from, to, total, what, move) {
  const go = (label, text, by, off) => {
    const b = el('button', 'ps-page', text);
    b.type = 'button';
    b.dataset.by = String(by);
    b.setAttribute('aria-label', `${label} ${what}`);
    b.setAttribute('aria-disabled', String(off));
    b.addEventListener('click', () => { if (!off) move(by); });
    return b;
  };
  node.replaceChildren(go('Anteriores', '‹', -1, from === 0), el('span', '', `${from + 1}–${to} de ${total}`), go('Siguientes', '›', 1, to >= total));
}
const numberOf = (step, n) => (step.status === 'done' ? CHECK : String(n + 1));
const textOf = (value) => value || NONE;

// ── Resumen ──
function rowOf(step, n) {
  const row = el('button', 'ps-row');
  row.type = 'button';
  row.dataset.s = step.status;
  row.dataset.id = step.id;
  row.title = titleOf(step);
  row.setAttribute('aria-label', `Punto ${n + 1}, ${STATE[step.status]}: ${step.text}. ${marks(step).map((m) => `${m.text}. `).join('')}Ver en detalle`);
  const main = el('span', 'ps-main');
  main.append(el('span', 'ps-name', step.text), badge(step, true), ...tags(step));
  const chips = fileChips(step);
  if (chips.length) {
    const box = el('span', 'ps-chips');
    for (const name of chips) box.append(el('span', 'ps-chip', name));
    main.append(box);
  }
  row.append(el('span', 'ps-num', numberOf(step, n)), main);
  for (const [label, value] of [['Para qué', step.why], ['Qué hace', step.work], ['Comprobación', step.check]]) {
    const cell = el('span', 'ps-cell');
    cell.append(el('b', '', label), el('span', 'ps-said', textOf(value)));
    if (label === 'Comprobación' && step.tests) cell.append(pill(testInfo(step)));
    row.append(cell);
  }
  row.addEventListener('click', () => show('det', step.id));
  return row;
}
function drawRows(from = 0, to = data.steps.length) {
  $('#ps-rows').replaceChildren(...data.steps.slice(from, to).map((step, n) => {
    const li = el('li');
    li.append(rowOf(step, from + n));
    return li;
  }));
}
function fitRows() {
  const rows = $('#ps-rows');
  const total = data.steps.length;
  const try1 = (k) => {
    rows.style.setProperty('--k', k);
    return rows.scrollHeight <= rows.clientHeight + 1 && rows.scrollWidth <= rows.clientWidth + 1;
  };
  dialog().classList.remove('paged');
  $('#ps-pager').hidden = true;
  if (rows.childElementCount !== total) drawRows();
  rows.style.setProperty('--n', total);
  for (const tier of ROW_TIERS) {
    rows.className = ['ps-rows', ...tier].join(' ');
    const k = largest(0.74, 1.15, try1);
    if (k !== null) { rows.style.setProperty('--k', k); return; }
  }
  // Muchos puntos: varias columnas, con el número, el título y el color de su estado.
  rows.className = 'ps-rows mini';
  const room = () => {
    const css = getComputedStyle(rows);
    return [rows.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight), rows.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom)];
  };
  let plan = grid(total, ...room());
  if (plan.per < total) {
    dialog().classList.add('paged'); // el pie, con las páginas, ocupa su sitio
    $('#ps-pager').hidden = false;
    plan = grid(total, ...room());
    const page = pageOf(total, plan.per, rowsAt);
    rowsAt = page.from;
    drawRows(page.from, page.to);
    pager($('#ps-pager'), page.from, page.to, total, 'puntos', (by) => {
      rowsAt = page.from + by * plan.per;
      fitRows();
      const next = $(`#ps-pager [data-by="${by}"]`);
      if (next) next.focus();
    });
  }
  rows.style.setProperty('--cols', plan.cols);
  rows.style.setProperty('--r', plan.rows);
}

// ── Detallado ──
function section(kind, title, text) {
  const box = el('div', 'ps-sec');
  box.dataset.kind = kind;
  const p = el('p', 'ps-said', textOf(text));
  if (text) p.title = text;
  box.append(el('h3', '', title), p);
  return box;
}
function fileRow(f, max) {
  const row = el('div', 'ps-file');
  if (f.more) {
    row.classList.add('more');
    row.append(el('span', 'ps-fnote', f.name));
    return row;
  }
  if (f.read) row.classList.add('read');
  if (f.kind) row.dataset.kind = f.kind;
  const name = el('span', 'ps-fname', f.name);
  name.title = f.name;
  const bar = el('span', 'ps-spark');
  bar.setAttribute('aria-hidden', 'true');
  const count = el('span', 'ps-count');
  if (f.read) count.textContent = 'leído';
  else if (f.add === null) count.textContent = 'sin contar';
  else {
    for (const [cls, value] of [['a', f.add], ['r', f.del]]) {
      const part = el('i', cls);
      part.style.width = `${(value / max) * 100}%`;
      bar.append(part);
    }
    count.append(el('span', 'ps-add', `+${f.add}`), ' ', el('span', 'ps-del', `−${f.del}`));
  }
  row.append(name, bar, count, el('span', 'ps-fnote', f.read ? 'Solo lectura' : f.note));
  return row;
}
function drawFiles(card, step, per) {
  const all = fileRows(step);
  const list = $('.ps-files', card);
  const page = pageOf(all.length, per, filesAt.get(step.id) || 0);
  const max = Math.max(1, ...all.map((f) => (f.add || 0) + (f.del || 0)));
  list.replaceChildren(...(all.length
    ? all.slice(page.from, page.to).map((f) => fileRow(f, max))
    : [el('p', 'ps-none', step.status === 'todo' ? 'Aún no ha empezado.' : 'ClaudHome no ha visto archivos en este punto.')]));
  const nav = $('.ps-pager', card);
  nav.hidden = page.pages < 2;
  if (nav.hidden) { nav.replaceChildren(); return; }
  pager(nav, page.from, page.to, all.length, 'archivos', (by) => {
    filesAt.set(step.id, page.from + by * per);
    drawFiles(card, step, per);
    const next = $(`[data-by="${by}"]`, nav);
    if (next) next.focus();
  });
}
function cardOf(step, n) {
  const card = el('article', 'ps-card');
  card.dataset.s = step.status;
  card.setAttribute('aria-label', `Punto ${n + 1}: ${step.text}`);
  const top = el('div', 'ps-top');
  const title = el('h2', '', step.text);
  title.title = titleOf(step);
  const meta = el('p', 'ps-meta');
  meta.append(badge(step, false), ...tags(step), el('span', '', `Punto ${n + 1} de ${data.steps.length}`), timeNode(step));
  if (step.startedAt !== null) meta.append(el('span', '', step.endedAt === null ? `desde las ${hhmm(step.startedAt)}` : `${hhmm(step.startedAt)} – ${hhmm(step.endedAt)}`));
  const head = el('div', 'ps-headline');
  head.append(title, meta);
  if (step.was) {
    const was = el('p', 'ps-was', `Antes: «${step.was}»`);
    was.title = step.was;
    head.append(was);
  }
  top.append(el('span', 'ps-big', numberOf(step, n)), head);

  const body = el('div', 'ps-grid');
  const check = section('check', 'Comprobación', step.check);
  const seen = el('div', 'ps-seen');
  if (step.tests) {
    const code = el('code', '', step.tests.command);
    code.title = step.tests.command;
    seen.append(code);
  }
  seen.append(pill(testInfo(step)));
  if (step.captures) seen.append(pill({ text: `${step.captures} ${step.captures === 1 ? 'captura' : 'capturas'}`, tone: 'wait' }));
  check.append(seen);
  body.append(section('why', 'Finalidad', step.why), section('result', 'Resultado', step.result), section('work', 'Trabajo', step.work), check);

  const files = el('div', 'ps-filebox');
  const bar = el('div', 'ps-sec');
  bar.dataset.kind = 'files';
  const nav = el('span', 'ps-pager');
  bar.append(el('h3', '', 'Cambios en archivos'), nav);
  files.append(bar, el('div', 'ps-files'));
  card.append(top, body, files);
  if (step.partial) card.append(el('p', 'ps-partial', 'Ya había empezado al retomar la conversación: de antes solo se conservan los textos.'));
  if (step.gap) card.append(el('p', 'ps-partial ps-gap', 'Puede faltar algún archivo: hubo órdenes mientras ClaudHome no podía mirar la carpeta.'));
  if (step.note) {
    const note = el('p', 'ps-note');
    const text = el('span', 'ps-said');
    text.title = step.note;
    text.append(el('b', '', 'Ojo: '), step.note);
    note.append(text);
    card.append(note);
  }
  return card;
}
function fitCard(card, step) {
  const try1 = (q) => {
    card.style.setProperty('--q', q);
    return card.scrollHeight <= card.clientHeight + 1 && card.scrollWidth <= card.clientWidth + 1;
  };
  const last = CARD_TIERS[CARD_TIERS.length - 1];
  for (const tier of CARD_TIERS) {
    card.className = ['ps-card', ...tier.cls].join(' ');
    drawFiles(card, step, tier.files);
    const q = largest(tier.min, 1.12, try1);
    if (q !== null || tier === last) { card.style.setProperty('--q', q === null ? tier.min : q); return; }
  }
}
// Las tarjetas de alrededor de la activa: las demás no hacen falta hasta llegar a ellas.
function drawCards({ again = false } = {}) {
  const stage = $('#ps-stage');
  const mid = at();
  drawTabs(); // antes de ajustar las tarjetas: las pestañas le quitan alto al escenario
  const near = new Map(data.steps.slice(Math.max(0, mid - NEAR), mid + NEAR + 1).map((step) => [step.id, step]));
  for (const [id, card] of cards) if (again || !near.has(id)) { card.remove(); cards.delete(id); }
  for (const [id, step] of near) {
    if (cards.has(id)) continue;
    const card = cardOf(step, indexOf(id));
    card.classList.add('still'); // aparece en su sitio, sin moverse hasta él
    cards.set(id, card);
    stage.append(card);
    fitCard(card, step);
    card.classList.add('still');
  }
  place();
  if (cards.size) void stage.offsetWidth; // se coloca antes de volver a animar
  for (const card of cards.values()) card.classList.remove('still');
}
function place() {
  const stage = $('#ps-stage');
  const mid = at();
  for (const [id, card] of cards) {
    const d = indexOf(id) - mid;
    const gap = Math.max(18, stage.clientWidth * 0.025);
    card.style.transform = `translateX(calc(-50% + ${d * (card.offsetWidth + gap)}px)) scale(${d ? 0.9 : 1})`;
    card.style.opacity = String(Math.abs(d) > 1 ? 0 : d ? 0.38 : 1);
    card.style.zIndex = String(NEAR - Math.abs(d));
    card.inert = d !== 0; // las vecinas no cogen el foco; pulsarlas es pulsar ese lado (abajo)
  }
  drawTabs();
  $('#ps-prev').setAttribute('aria-disabled', String(mid === 0));
  $('#ps-next').setAttribute('aria-disabled', String(mid === data.steps.length - 1));
}
function drawTabs() {
  const box = $('#ps-tabs');
  const total = data.steps.length;
  const focused = box.contains(document.activeElement);
  const shown = tabWindow(total, at(), Math.floor((box.clientWidth + 6) / (TAB_WIDTH + 6)));
  box.replaceChildren(...data.steps.slice(shown.from, shown.to).map((step, n) => {
    const node = el('button', 'ps-tab');
    const here = step.id === data.steps[at()].id;
    const pos = shown.from + n;
    node.type = 'button';
    node.dataset.s = step.status;
    node.title = step.text;
    node.tabIndex = here ? 0 : -1;
    node.setAttribute('role', 'tab');
    node.setAttribute('aria-selected', String(here));
    node.setAttribute('aria-label', `Punto ${pos + 1} de ${total}, ${STATE[step.status]}: ${step.text}`);
    node.append(el('i', 'ps-dot'), el('span', 'ps-tabn', String(pos + 1)), el('span', 'ps-tabt', step.text));
    node.addEventListener('click', () => go(pos));
    return node;
  }));
  box.classList.toggle('short', box.clientWidth / (shown.to - shown.from) < 110); // solo el número
  if (focused) keepFocus();
}
// Si lo que tenía el foco ya no está, no se ve (el pie se oculta en Detallado con poco alto) o queda
// en una tarjeta vecina, pasa a la pestaña elegida: si no, las flechas dejarían de funcionar.
function keepFocus() {
  const now = document.activeElement;
  if (dialog().contains(now) && now !== dialog() && !now.closest('[inert]') && now.getClientRects().length) return;
  const here = $('#ps-tabs [aria-selected="true"]');
  if (view === 'det' && here) here.focus({ preventScroll: true }); else $('#ps-close').focus();
}
function go(index) {
  const next = Math.max(0, Math.min(data.steps.length - 1, index));
  if (next === at()) return;
  const far = Math.abs(next - at()) > 1 ? Math.sign(next - at()) : 0;
  current = data.steps[next].id;
  drawCards();
  keepFocus();
  // Un salto largo no pasa por las de en medio: la tarjeta entra desde su lado.
  if (far && !still()) {
    const card = cards.get(current);
    card.animate([{ opacity: 0, transform: `${card.style.transform} translateX(${far * 60}px)` }, { opacity: 1, transform: card.style.transform }], { duration: 320, easing: 'cubic-bezier(.2,.85,.25,1)' });
  }
}

// ── Pintar ──
function drawHead() {
  $('#ps-title').textContent = titleText(data.steps, data.removed);
  $('#ps-title').title = data.removed && data.removed.total ? `Quitados: ${namesText(data.removed.names, data.removed.total - data.removed.names.length)}` : '';
  const notes = planNotes(data);
  const notice = $('#ps-notice');
  notice.hidden = !notes;
  notice.textContent = notes;
  notice.title = notes;
  dialog().classList.toggle('noted', Boolean(notes));
  const request = $('#ps-request');
  request.hidden = !data.request;
  request.textContent = data.request ? `«${data.request}»` : '';
  request.title = data.request || '';
  const bar = $('#ps-bar');
  bar.classList.toggle('many', data.steps.length > 20);
  bar.replaceChildren(...data.steps.map((step) => {
    const part = el('i');
    part.dataset.s = step.status;
    return part;
  }));
}
function fit() {
  if (!dialog().open || !data) return;
  if (view === 'sum') fitRows();
  else {
    for (const [id, card] of cards) fitCard(card, data.steps[indexOf(id)]);
    place();
  }
}
// Con varios avisos seguidos (cambia el tamaño, llegan las letras…), se ajusta una vez.
function fitSoon() {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(fit);
}
function tick() {
  if (!data) return;
  const steps = new Map(data.steps.map((step) => [step.id, step]));
  for (const node of dialog().querySelectorAll('[data-time]')) {
    const step = steps.get(node.dataset.time);
    const text = step ? timeText(step, elapsed()) : '';
    node.textContent = text ? `${node.dataset.before}${text}` : '';
  }
}
// Los datos nuevos: si solo ha pasado el tiempo, no se vuelve a pintar nada. La vista, el punto
// activo, la página y el foco se conservan.
// El medidor del pie (solo se ve en el Resumen). Cambia con cada foto: va aparte de lo demás, para no
// volver a pintar las filas por él.
function drawMeter() {
  const meter = meterText(data.meter);
  const node = $('#ps-meter');
  node.hidden = !meter;
  node.replaceChildren(...(meter ? [el('span', 'ps-meter-long', meter.text), el('span', 'ps-meter-short', meter.short)] : []));
  node.title = meter ? meter.title : '';
  node.dataset.tone = meter ? meter.tone : '';
  dialog().classList.toggle('metered', Boolean(meter));
}
function paint(next) {
  data = next;
  if (indexOf(current) < 0) current = (data.steps.find((s) => s.status === 'work') || data.steps.find((s) => s.status !== 'done') || data.steps[0]).id;
  const now = JSON.stringify([data.request, data.removed, data.loose, data.parked, data.watch, data.steps.map((step) => ({ ...step, ms: step.ms === null }))]);
  if (now !== drawn) {
    drawn = now;
    const focused = document.activeElement;
    const row = focused && focused.closest('.ps-row') ? focused.dataset.id : null;
    drawHead();
    $('#ps-rows').replaceChildren();
    if (view === 'det') drawCards({ again: true });
    else { for (const card of cards.values()) card.remove(); cards.clear(); fitRows(); }
    const same = row === null ? null : [...$('#ps-rows').querySelectorAll('.ps-row')].find((r) => r.dataset.id === row);
    if (same) same.focus(); else keepFocus();
  }
  tick();
  drawMeter();
}
async function load() {
  const mine = ++asked;
  const from = tab;
  let next;
  try { next = await api.planDetail(from); } catch { return; } // llegará con el próximo cambio
  if (mine !== asked || tab !== from || !dialog().open) return;
  if (next) paint(next); else closePlanSheet({ now: true });
}

// ── Resumen ↔ Detallado ──
function show(which, id = null) {
  if (id !== null) current = id;
  const toDetail = which === 'det';
  const same = view === which;
  view = which;
  dialog().classList.toggle('det', toDetail);
  $('#ps-to-sum').setAttribute('aria-pressed', String(!toDetail));
  $('#ps-to-det').setAttribute('aria-pressed', String(toDetail));
  $('#ps-foot').textContent = FOOT[which];
  const inn = toDetail ? $('#ps-det') : $('#ps-sum');
  const out = toDetail ? $('#ps-sum') : $('#ps-det');
  inn.hidden = false;
  inn.inert = false;
  out.inert = true;
  if (toDetail) {
    dialog().classList.remove('paged'); // las páginas del pie son del Resumen
    $('#ps-pager').hidden = true;
    drawCards();
  } else fitRows();
  const mine = ++switched;
  for (const node of [inn, out]) for (const anim of node.getAnimations()) anim.cancel();
  keepFocus();
  if (same || still()) { out.hidden = true; return; }
  const dir = toDetail ? 1 : -1;
  out.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translateX(${-40 * dir}px) scale(.98)` }], { duration: 260, easing: 'ease-in', fill: 'forwards' })
    .onfinish = (e) => { if (mine === switched) out.hidden = true; e.target.cancel(); };
  inn.animate([{ opacity: 0, transform: `translateX(${50 * dir}px) scale(.98)` }, { opacity: 1, transform: 'none' }], { duration: 380, easing: 'cubic-bezier(.2,.85,.25,1)' });
}

// ── Abrir y cerrar: la ficha crece desde el botón y vuelve a él ──
function fromButton() {
  const b = $('#plan-more').getBoundingClientRect();
  const s = dialog().getBoundingClientRect();
  if (!b.width || !s.width) return 'scale(.94)'; // el botón no se ve
  return `translate(${(b.left + b.width / 2) - (s.left + s.width / 2)}px, ${(b.top + b.height / 2) - (s.top + s.height / 2)}px) scale(${b.width / s.width}, ${b.height / s.height})`;
}
export const planSheetTab = () => tab;

// visible(): si esa pestaña se sigue viendo (puede cambiar mientras llegan los datos).
export async function openPlanSheet(tabId, { keyboard = false, visible = () => true } = {}) {
  const box = dialog();
  if (!tabId || box.open) return;
  const mine = ++asked;
  let next;
  try { next = await api.planDetail(tabId); } catch { return; }
  if (mine !== asked || !next || box.open || !visible()) return;
  tab = tabId;
  byKey = keyboard;
  closing = false;
  drawn = '';
  current = null;
  rowsAt = 0;
  filesAt.clear();
  box.showModal();
  view = 'sum';
  $('#ps-det').hidden = true;
  data = next;
  show('sum');
  paint(next);
  $('#ps-close').focus();
  ticker = setInterval(tick, 1000);
  poll = setInterval(() => { if (!refresh) load(); }, POLL); // al pedirlos, se mira la carpeta si hace rato
  if (still()) return;
  box.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: 'ease-out', pseudoElement: '::backdrop' });
  box.animate([{ transform: fromButton(), opacity: 0.3 }, { transform: 'none', opacity: 1 }], { duration: 460, easing: 'cubic-bezier(.2,.9,.25,1)' });
  const rows = [...$('#ps-rows').querySelectorAll('.ps-row')];
  const wait = Math.min(60, 420 / rows.length);
  rows.forEach((row, n) => row.animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 280, delay: 220 + n * wait, easing: 'ease-out', fill: 'backwards' }));
}

// now: sin animación (ya no hay plan, o se ve otra pestaña).
export function closePlanSheet({ now = false } = {}) {
  asked += 1; // lo que se estuviera pidiendo ya no vale
  const box = dialog();
  if (!box.open || (closing && !now)) return;
  if (now || still()) { box.close(); return; }
  closing = true;
  box.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 300, easing: 'ease-in', fill: 'forwards', pseudoElement: '::backdrop' });
  box.animate([{ transform: 'none', opacity: 1 }, { transform: fromButton(), opacity: 0 }], { duration: 320, easing: 'cubic-bezier(.5,0,.75,0)', fill: 'forwards' })
    .onfinish = () => { if (closing && box.open) box.close(); };
}

// Se ha cerrado, de la forma que sea.
function closed() {
  // También la del velo (::backdrop), que no sale con las del elemento.
  for (const anim of [...dialog().getAnimations({ subtree: true }), ...document.getAnimations().filter((a) => a.effect && a.effect.target === dialog())]) anim.cancel();
  clearInterval(ticker);
  clearInterval(poll);
  clearTimeout(refresh);
  cancelAnimationFrame(frame);
  refresh = null;
  tab = null;
  data = null;
  closing = false;
  for (const card of cards.values()) card.remove();
  cards.clear();
  $('#ps-rows').replaceChildren();
  const button = $('#plan-more');
  requestAnimationFrame(() => { if (byKey && button.offsetParent) button.focus(); else focusTerminal(); });
}

export function wirePlanSheet() {
  const box = dialog();
  const stage = $('#ps-stage');
  $('#ps-close').addEventListener('click', () => closePlanSheet());
  box.addEventListener('cancel', (e) => { e.preventDefault(); closePlanSheet(); });
  box.addEventListener('close', closed);
  // Pulsar en el velo. Solo si también se empezó a pulsar en él (no al arrastrar desde dentro).
  const outside = (e) => {
    const r = box.getBoundingClientRect();
    return e.target === box && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
  };
  let downOutside = false;
  box.addEventListener('pointerdown', (e) => { downOutside = outside(e); });
  box.addEventListener('click', (e) => { if (downOutside && outside(e)) closePlanSheet(); });
  $('#ps-to-sum').addEventListener('click', () => show('sum'));
  $('#ps-to-det').addEventListener('click', () => show('det'));
  $('#ps-prev').addEventListener('click', () => go(at() - 1));
  $('#ps-next').addEventListener('click', () => go(at() + 1));
  box.addEventListener('keydown', (e) => {
    if (view !== 'det' || closing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const to = { ArrowRight: at() + 1, ArrowLeft: at() - 1, Home: 0, End: data.steps.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    go(to);
  });
  // Deslizar (si no se está seleccionando texto) o pulsar a un lado de la tarjeta activa, donde
  // asoma la vecina.
  let downX = null;
  stage.addEventListener('pointerdown', (e) => { downX = e.clientX; });
  stage.addEventListener('pointercancel', () => { downX = null; });
  stage.addEventListener('click', (e) => {
    const moved = downX === null ? 0 : e.clientX - downX;
    downX = null;
    if (Math.abs(moved) > 50) {
      if (getSelection().isCollapsed) go(at() + (moved < 0 ? 1 : -1));
      return;
    }
    const card = cards.get(current);
    if (e.target !== stage || !card) return;
    const r = card.getBoundingClientRect();
    if (e.clientX < r.left) go(at() - 1);
    else if (e.clientX > r.right) go(at() + 1);
  });
  // Se ajusta otra vez si cambia el sitio: la ventana, las pestañas, el aviso del pie…
  const resized = new ResizeObserver(fitSoon);
  for (const node of [box, $('.ps-views'), $('#ps-stage')]) resized.observe(node);
  document.fonts.ready.then(fitSoon);
  api.onPlanChanged((tabId) => {
    if (tabId !== tab || refresh) return;
    refresh = setTimeout(() => { refresh = null; load(); }, REFRESH);
  });
}
