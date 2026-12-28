// ── «Git»: las ramas y los commits del proyecto, de un vistazo ─────
// El botón de al lado de Workflow abre la historia de git de la pestaña de delante (src/main/git-history.js):
// arriba, cómo está (la rama, los cambios pendientes, lo subido a GitHub, la versión); en el lateral, una
// tarjeta por rama que lleva a su punto en la principal (git-branches.js); en medio, la lista de commits con
// el árbol a la izquierda (el diseño B que eligió el usuario el 2026-12-21) y, a la derecha, el detalle del elegido. Solo enseña: unir, subir o crear una pull request se lo pide el usuario
// a Claude. Lo que viene de git (mensajes, nombres, ramas) se pone siempre como texto (textContent) y el
// árbol se dibuja con createElementNS: nunca como HTML.
import { $, api, el } from './dom.js';
import { S, byId } from './state.js';
import { paintBranches } from './git-branches.js';
import { when, labels, chips, branchPlace, startText } from './git-words.js';

const ROW_H = 34; // alto de cada fila (px)
const LANE_W = 16; // ancho de cada carril del árbol
const PAD = 10;
const NS = 'http://www.w3.org/2000/svg';

// branches: lo de git:branches; mark: la rama elegida en el lateral { name, target, own, text, missing }.
let current = null; // { tabId, scope, limit, data, selected, ask, pick, branches, mark }
// Cada petición lleva su número, una cuenta para la lista (ask) y otra para el detalle (pick): una respuesta
// vieja no pinta nada, y elegir una fila mientras llega la lista no la tira (lo vio Codex).
let asked = 0;
let picked = 0;
let went = 0; // cada pulsación en una rama: si se elige otra mientras se cargan commits, manda la última

// El árbol de una fila (layoutLanes de git-history.js), en SVG. hollow: no es un commit, sino una rama que
// aún no tiene ninguno (el punto, a trazos).
function laneSvg(row, width, { head = false, hollow = false } = {}) {
  const w = PAD * 2 + Math.max(1, width) * LANE_W;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', String(w));
  svg.setAttribute('height', String(ROW_H));
  svg.setAttribute('aria-hidden', 'true');
  const x = (lane) => PAD + lane * LANE_W + LANE_W / 2;
  const mid = ROW_H / 2;
  const line = (d, color, extra = '') => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); p.setAttribute('class', `gp-ln gp-c${color}${extra}`); svg.appendChild(p); };
  const curve = (x1, y1, x2, y2) => (x1 === x2 ? `M${x1} ${y1}V${y2}` : `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`);
  // main, donde aún no tiene commits: a trazos, por su carril.
  if (row.idle) line(`M${x(0)} ${row.idle === 'start' ? mid : 0}V${row.idle === 'end' ? mid : ROW_H}`, 0, ' gp-idle');
  for (const t of row.through) line(`M${x(t.lane)} 0V${ROW_H}`, t.color);
  for (const i of row.into) line(curve(x(i.from), 0, x(row.lane), mid), i.color);
  for (const o of row.out) line(curve(x(row.lane), mid, x(o.to), ROW_H), o.color);
  for (const m of row.moves || []) line(curve(x(m.from), 0, x(m.to), ROW_H), m.color);
  if (head) { const ring = document.createElementNS(NS, 'circle'); ring.setAttribute('cx', String(x(row.lane))); ring.setAttribute('cy', String(mid)); ring.setAttribute('r', '8'); ring.setAttribute('class', `gp-ring gp-c${row.color}`); svg.appendChild(ring); }
  const dot = document.createElementNS(NS, 'circle');
  dot.setAttribute('cx', String(x(row.lane)));
  dot.setAttribute('cy', String(mid));
  dot.setAttribute('r', row.color === 0 ? '5' : '4.5');
  dot.setAttribute('class', `gp-dot gp-c${row.color}${row.color === 0 ? ' gp-fill' : ''}${hollow ? ' gp-hollow' : ''}`);
  svg.appendChild(dot);
  return svg;
}

function paintEmpty(text) {
  $('#git-main').hidden = true;
  $('#git-chips').replaceChildren();
  const box = $('#git-empty');
  box.hidden = false;
  box.textContent = text;
}

// La rama en la que estás cuando aún no tiene commits: una fila que no se elige, en su propio carril.
function startRow(d, width) {
  const row = el('div', 'gp-start');
  const tree = el('span', 'gp-tree');
  tree.appendChild(laneSvg(d.start.row, width, { head: true, hollow: true }));
  const here = labels(d.commits.find((c) => c.hash === d.head) || {}, d).find((l) => l.kind === 'here');
  const what = el('span', 'gp-what');
  what.append(el('span', 'gp-tag gp-t-here', here ? here.text : d.start.name), el('span', 'gp-subj', startText(d)));
  row.append(tree, what);
  row.title = `${d.start.name}\n${startText(d)}`;
  return row;
}

function paint() {
  const d = current && current.data;
  if (!d) return;
  if (!d.ok) {
    paintEmpty(d.reason === 'nogitprogram' ? 'Git no está instalado en este equipo, así que no se puede ver la historia.' : d.reason === 'error' ? 'No se ha podido leer la historia de git (ha fallado o ha tardado demasiado). Prueba con «Actualizar».' : 'Este proyecto aún no usa git. Si quieres guardar versiones de tu trabajo, pídele a Claude que lo prepare.');
    return;
  }
  if (d.empty) { paintEmpty('Este proyecto tiene git, pero aún no hay ningún commit guardado.'); return; }
  $('#git-empty').hidden = true;
  $('#git-main').hidden = false;
  $('#git-chips').replaceChildren(...chips(d).map((c) => { const s = el('span', `gp-chip gp-k-${c.kind}`, c.text); if (c.title) s.title = c.title; return s; }));
  current.scope = d.scope || current.scope; // sin principal conocida, «solo la principal» se queda en todas
  for (const b of document.querySelectorAll('#dlg-git .gp-pill')) {
    b.setAttribute('aria-pressed', String(b.dataset.scope === current.scope));
    if (b.dataset.scope === 'main') { b.disabled = !d.main; b.title = d.main ? `Solo la historia de ${d.main}` : 'No se sabe cuál es la rama principal (ni main, ni master, ni la que diga GitHub)'; }
  }
  const { start } = d;
  const width = Math.max(1, ...d.rows.map((r) => r.width), start ? start.row.width : 0);
  const list = $('#git-list');
  list.style.setProperty('--gp-tree', `${PAD * 2 + width * LANE_W}px`);
  const rows = d.commits.map((c, i) => {
    const row = el('button', 'gp-row');
    row.type = 'button';
    row.dataset.hash = c.hash;
    row.setAttribute('aria-pressed', String(current.selected === c.hash));
    const tree = el('span', 'gp-tree');
    tree.appendChild(laneSvg(d.rows[i], width, { head: c.hash === d.head && !start }));
    const what = el('span', 'gp-what');
    // Una rama, del color de su línea.
    const tags = labels(c, d).filter((l) => !start || l.kind !== 'here'); // la tuya, en su propia fila
    for (const l of tags) what.appendChild(el('span', `gp-tag gp-t-${l.kind}${l.kind === 'branch' ? ` gp-tc${d.rows[i].color}` : ''}`, l.text));
    what.appendChild(el('span', 'gp-subj', c.subject || '(sin mensaje)'));
    row.append(tree, what, el('span', 'gp-who', c.author), el('span', 'gp-when', when(c.at)));
    row.title = `${tags.length ? `${tags.map((l) => l.text).join(' · ')}\n` : ''}${c.subject}\n${c.author} · ${new Date(c.at).toLocaleString('es-ES')} · ${c.hash.slice(0, 7)}`;
    row.addEventListener('click', () => select(c.hash));
    return row;
  });
  if (start) rows.unshift(startRow(d, width));
  list.replaceChildren(...rows);
  $('#git-count').textContent = `Los ${d.commits.length} commits más recientes${current.scope === 'all' ? ' de todas las ramas' : current.scope === 'main' ? ` de ${d.main || 'la principal'}` : ' de tu rama'}`;
  $('#git-more').hidden = !d.more;
  search();
  paintMark();
  if (!d.commits.length) { list.replaceChildren(el('span', 'gp-wait', 'No hay commits que enseñar con este filtro.')); $('#git-commit').replaceChildren(); return; }
  if (!current.selected || !d.commits.some((c) => c.hash === current.selected)) select(d.commits[0].hash);
  else select(current.selected);
}

// Las tarjetas del lateral, con el color de la línea de cada rama si su punta está a la vista. No salen hasta
// que está la lista: antes no habría a dónde ir y la pulsación se perdería.
function paintCards() {
  if (!current) return;
  const d = current.data && current.data.ok ? current.data : null;
  const colorOf = (b) => { if (d && d.start && b.current) return d.start.row.color; const i = d && d.commits ? d.commits.findIndex((c) => c.hash === b.hash) : -1; return i < 0 ? null : d.rows[i].color; };
  paintBranches(d && current.branches, { chosen: current.mark ? current.mark.name : null, colorOf, onGo: (b) => { goTo(b).catch(() => {}); }, onTip: (b) => show(b.hash) });
}

// La rama elegida, en la lista: sus commits, resaltados, y una etiqueta en su punto de la principal.
function paintMark() {
  const mark = current && current.mark;
  for (const r of document.querySelectorAll('#git-list .gp-row')) {
    r.classList.toggle('gp-own', Boolean(mark && mark.own.has(r.dataset.hash)));
    const old = r.querySelector('.gp-t-point');
    if (old) old.remove();
    if (mark && mark.text && r.dataset.hash === mark.target) r.querySelector('.gp-what').prepend(el('span', 'gp-tag gp-t-point', mark.text));
  }
  $('#git-where').textContent = mark && mark.missing ? `El punto de ${mark.name} queda más atrás de lo que enseña este panel.` : '';
  paintCards();
}

// Lleva la lista a un commit y lo elige.
function show(hash) {
  const row = [...document.querySelectorAll('#git-list .gp-row')].find((r) => r.dataset.hash === hash);
  if (!row) return;
  row.scrollIntoView({ block: 'center' });
  select(hash);
}

// Al pulsar una tarjeta: a su punto en la principal. Si no está entre lo que se ve, se quita el filtro y se cargan
// commits anteriores hasta dar con él (o hasta el tope del panel).
async function goTo(b) {
  const mine = (went += 1);
  const mainTip = (current.branches.branches.find((x) => x.main) || {}).hash || '';
  for (;;) {
    const d = current.data;
    if (!d || !d.ok) return;
    const place = branchPlace(b, d.commits, mainTip);
    if (place.target || (d.scope === 'all' && !d.more)) {
      current.mark = { name: b.name, ...place, missing: !place.target };
      paintMark();
      show(place.target || b.hash);
      return;
    }
    if (d.scope === 'all') current.limit = d.commits.length * 3;
    current.scope = 'all';
    if (!(await load()) || mine !== went) return;
  }
}

// El detalle del commit elegido, pedido al elegirlo.
async function select(hash) {
  if (!current) return;
  current.selected = hash;
  for (const r of document.querySelectorAll('#git-list .gp-row')) r.setAttribute('aria-pressed', String(r.dataset.hash === hash));
  const card = $('#git-commit');
  const c = current.data.commits.find((x) => x.hash === hash);
  card.replaceChildren(el('span', 'gp-k', 'El commit elegido'), el('h2', 'gp-title', c ? c.subject : ''), el('span', 'gp-meta', 'Leyendo sus archivos…'));
  const mine = (current.pick = (picked += 1));
  const tabId = current.tabId;
  const res = await api.gitCommit(tabId, hash).catch(() => null);
  if (!current || current.pick !== mine || current.tabId !== tabId || current.selected !== hash) return;
  if (!res || !res.ok) { card.querySelector('.gp-meta').textContent = 'No se ha podido leer este commit.'; return; }
  const meta = el('span', 'gp-meta', `${res.author} · ${new Date(res.at).toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' })} · ${res.hash.slice(0, 7)}`);
  const parts = [el('span', 'gp-k', 'El commit elegido'), el('h2', 'gp-title', res.subject || '(sin mensaje)'), meta];
  // Los saltos a mitad de párrafo (los mensajes se suelen cortar a 72 columnas) se juntan.
  if (res.body) parts.push(el('p', 'gp-body-text', res.body.replace(/([^\n])\n(?!\n)/g, '$1 ')));
  const files = el('div', 'gp-files');
  for (const f of res.files) {
    const line = el('span', 'gp-file');
    line.appendChild(el('span', 'gp-path', f.from ? `${f.from} → ${f.path}` : f.path));
    const n = el('span', 'gp-num');
    if (f.added === null) n.textContent = 'binario';
    else { n.append(el('span', 'gp-add', `+${f.added}`), document.createTextNode(' '), el('span', 'gp-del', `−${f.removed}`)); }
    line.appendChild(n);
    files.appendChild(line);
  }
  if (res.filesError) files.appendChild(el('span', 'gp-meta', 'No se han podido leer sus archivos (puede que sea demasiado grande).'));
  else if (!res.files.length) files.appendChild(el('span', 'gp-meta', 'No cambia ningún archivo.'));
  if (res.moreFiles) files.appendChild(el('span', 'gp-meta', 'Y más archivos.'));
  if (!res.filesError) parts.push(el('span', 'gp-k', `${res.files.length}${res.moreFiles ? ' o más' : ''} ${res.files.length === 1 ? 'archivo' : 'archivos'}`));
  parts.push(files);
  card.replaceChildren(...parts);
}

// Buscar: resalta las filas que coinciden (por mensaje, autor, hash o rama) sin esconder el árbol; Intro
// va a la siguiente.
let hits = [];
let hitAt = -1;
function search() {
  const q = String($('#git-search').value || '').trim().toLowerCase();
  hits = [];
  hitAt = -1;
  const d = current && current.data;
  for (const r of document.querySelectorAll('#git-list .gp-row')) {
    const c = d && d.commits.find((x) => x.hash === r.dataset.hash);
    const hit = Boolean(q && c && [c.subject, c.author, c.hash, ...(c.refs || []).map((x) => x.name)].some((t) => String(t).toLowerCase().includes(q)));
    r.classList.toggle('gp-hit', hit);
    r.classList.toggle('gp-dim', Boolean(q) && !hit);
    if (hit) hits.push(r);
  }
  $('#git-found').textContent = q ? (hits.length ? `${hits.length} ${hits.length === 1 ? 'coincide' : 'coinciden'} · Intro para ir` : 'Ninguno coincide') : '';
}
function nextHit() {
  if (!hits.length) return;
  hitAt = (hitAt + 1) % hits.length;
  hits[hitAt].scrollIntoView({ block: 'center' });
  hits[hitAt].click();
  hits[hitAt].focus();
}

// → true si lo pintado es lo que se acaba de pedir (y no otra petición más nueva).
async function load() {
  if (!current) return false;
  const mine = (asked += 1);
  current.ask = mine;
  const { tabId, scope, limit } = current;
  $('#git-refresh').disabled = true;
  const data = await api.gitHistory(tabId, { scope, limit }).catch(() => ({ ok: false, reason: 'nogit' }));
  if (!current || current.ask !== mine || current.tabId !== tabId) return false;
  $('#git-refresh').disabled = false;
  current.data = data;
  paint();
  return true;
}

// Las ramas van aparte: son más órdenes de git y la lista no tiene que esperarlas.
async function loadBranches() {
  const asker = current;
  const res = await api.gitBranches(asker.tabId).catch(() => null);
  if (current !== asker) return;
  current.branches = res || { ok: false };
  if (current.mark && !(current.branches.branches || []).some((b) => b.name === current.mark.name)) current.mark = null;
  paintMark();
}

function openGit() {
  const tab = byId(S.activeId);
  if (!tab) return;
  const again = current && current.tabId === tab.id;
  current = { tabId: tab.id, scope: again ? current.scope : 'all', limit: 0, data: null, selected: again ? current.selected : null, ask: 0, pick: 0, branches: null, mark: null };
  $('#git-proj').textContent = tab.name ? `· ${tab.name}` : '';
  $('#git-list').replaceChildren(el('span', 'gp-wait', 'Leyendo la historia…'));
  $('#git-commit').replaceChildren();
  paintMark();
  const dialog = $('#dlg-git');
  if (!dialog.open) dialog.showModal();
  load().catch(() => {});
  loadBranches().catch(() => {});
}

export function wireGit() {
  $('#btn-git').addEventListener('click', openGit);
  $('#git-close').addEventListener('click', () => $('#dlg-git').close());
  $('#git-refresh').addEventListener('click', () => { if (!current) return; load().catch(() => {}); loadBranches().catch(() => {}); });
  $('#git-more').addEventListener('click', () => { if (current && current.data) { current.limit = current.data.commits.length + 200; load().catch(() => {}); } });
  for (const b of document.querySelectorAll('#dlg-git .gp-pill')) b.addEventListener('click', () => { if (!current) return; current.scope = b.dataset.scope; current.limit = 0; load().catch(() => {}); });
  $('#git-search').addEventListener('input', search);
  $('#git-search').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); nextHit(); } });
  // Flechas arriba y abajo por la lista.
  $('#git-list').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = [...document.querySelectorAll('#git-list .gp-row')];
    const i = rows.indexOf(/** @type {any} */ (document.activeElement));
    const next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (next) { e.preventDefault(); next.focus(); next.click(); }
  });
  $('#dlg-git').addEventListener('close', () => { current = current ? { ...current, data: null, ask: -1, pick: -1 } : null; });
}
