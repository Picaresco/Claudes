// ── Panel «Actividad» ────────────────────────────────────────────
// A la derecha: lo que va haciendo Claude en la pestaña activa, contado como lo contaría un
// compañero (src/main/narrator.js). Cada paso sale al momento en gris; a los pocos segundos,
// Haiku lo cuenta con sus palabras. Abajo, lo que está haciendo ahora mismo y desde cuándo.
// La rueda de opciones la activa o desactiva (desactivada, Haiku no cuenta nada y no hay
// pestaña); la pestaña lateral solo muestra u oculta la columna (oculta, sigue contando).
import { api, $, el } from './dom.js';
import { previewAt, hidePreview } from './preview.js';
import { focusAfterToggle } from './settings.js';
import { renderPlan, forgetPlan, wirePlan } from './plan.js';
import { S, byId, applySwatch, toast, save, clamp, startDrag } from './state.js';
import { queueFit } from './views.js';

// Un icono por tipo de paso (trazos de 16×16).
const ICONS = {
  user: '<circle cx="8" cy="5" r="2.6"/><path d="M3 14c.5-3 2.5-4.5 5-4.5s4.5 1.5 5 4.5"/>',
  think: '<path d="M4 8h.01M8 8h.01M12 8h.01" stroke-width="2.4"/>',
  read: '<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="1.8"/>',
  search: '<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/>',
  write: '<path d="M4 1.5h5l3 3v10H4z"/><path d="M8 7.5v4.5M5.8 9.8h4.4"/>',
  edit: '<path d="M11 2.5 13.5 5 6 12.5 2.8 13.2l.7-3.2z"/>',
  command: '<path d="M2.5 4.5 6 8l-3.5 3.5M8 12h5.5"/>',
  tests: '<path d="M6 1.5h4M6.8 1.5v4.2L2.8 13a1 1 0 0 0 .9 1.5h8.6a1 1 0 0 0 .9-1.5L9.2 5.7V1.5"/><path d="M4.6 10h6.8"/>',
  web: '<circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c1.8 1.8 2.6 3.8 2.6 6S9.8 12.2 8 14M8 2C6.2 3.8 5.4 5.8 5.4 8s.8 4.2 2.6 6"/>',
  agent: '<rect x="3" y="5" width="10" height="8" rx="2"/><path d="M8 2.5V5M6 9h.01M10 9h.01"/>',
  plan: '<path d="M6 4h7.5M6 8h7.5M6 12h7.5M2.5 4h.01M2.5 8h.01M2.5 12h.01"/>',
  ask: '<path d="M2.5 3h11v7.5H8l-3 2.5v-2.5H2.5z"/><path d="M8 8.4h.01"/><path d="M6.6 5.4a1.4 1.4 0 1 1 1.4 1.6"/>',
  wait: '<path d="M4.5 2h7M4.5 14h7M5.2 2c0 3.6 5.6 3.8 5.6 6s-5.6 2.4-5.6 6M10.8 2c0 3.6-5.6 3.8-5.6 6s5.6 2.4 5.6 6"/>',
  codex: '<path d="M8 1.8 9.4 6.6 14.2 8 9.4 9.4 8 14.2 6.6 9.4 1.8 8 6.6 6.6z"/>',
  tool: '<path d="M10.4 2a3.1 3.1 0 0 0-2.7 4.3L2.4 11.6l2 2 5.3-5.3A3.1 3.1 0 0 0 14 5.6l-1.9 1.9-1.9-.4-.4-1.9z"/>',
  fail: '<circle cx="8" cy="8" r="6"/><path d="M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2"/>',
  say: '<path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"/>',
  done: '<circle cx="8" cy="8" r="6"/><path d="M5.3 8.2l1.9 1.9 3.6-3.8"/>',
  error: '<path d="M8 2 14.5 13.5h-13z"/><path d="M8 6.5v3.2M8 11.6h.01"/>',
  power: '<path d="M9.2 1.5 3.5 9h4l-1 5.5L12.5 7h-4z"/>',
  link: '<path d="M9 2.5h4.5V7"/><path d="M13.5 2.5 7.5 8.5"/><path d="M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3"/>',
};
const icon = (kind) => {
  const span = el('span', 'act-ico');
  span.innerHTML = `<svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${ICONS[kind] || ICONS.say}</svg>`;
  return span;
};

const data = new Map(); // id de pestaña → { entries, tasks, now }
const seen = new Set(); // líneas ya pintadas (las nuevas entran con una animación)
const expanded = new Set(); // tareas anteriores desplegadas («pestaña|tarea»)
const openAgents = new Set(); // agentes con su trabajo a la vista (su id)
let enabled = false; // activada en la rueda de opciones
let open = false; // la columna, a la vista
let shownTab = null;
let painted = []; // lo pintado, una clave por línea (id, si es gris, tipo y texto)

// Seguir lo último: la lista baja sola con cada línea nueva mientras se esté viendo el final.
// Si el usuario sube a leer (rueda, teclado o barra), se queda donde está; al volver abajo del
// todo, sigue otra vez. Lo que crece después de pintar (una miniatura que llega, una línea que
// pasa a dos renglones, la de «ahora» que aparece y quita sitio, la columna que se vuelve a
// mostrar) también la baja: antes, eso la dejaba a medias y dejaba de seguir.
const NEAR = 24; // px: «abajo del todo», con un poco de margen
let follow = true;
let lastTop = 0;
const nearEnd = (list) => list.scrollHeight - list.scrollTop - list.clientHeight <= NEAR;
function toEnd() {
  const list = $('#act-list');
  if (!follow || !list.clientHeight) return; // oculta: ya bajará al mostrarse
  list.scrollTop = list.scrollHeight;
  lastTop = list.scrollTop;
}
const grows = new ResizeObserver(() => toEnd()); // la lista y cada una de sus líneas

const hhmm = (ms) => new Date(ms).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
function dur(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}
const since = (ms) => dur(Date.now() - ms);

// ── Lo hecho, con datos (narrator.js: facts de cada línea y tasks) ──
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
function diffSpan(d) {
  const s = el('span', 'act-diff');
  s.append(el('span', 'act-add', `+${d.add}`), ' ', el('span', 'act-del', `−${d.del}`));
  return s;
}
function chipRow(list, make) {
  const row = el('div', 'act-chips');
  for (const x of list) row.append(make(x));
  return row;
}
function testsBar(t) {
  const row = el('div', 'act-tests');
  const total = t.pass + t.fail;
  const bar = el('span', 'act-tbar');
  if (!t.fail) bar.classList.add('ok');
  const fill = el('i');
  fill.style.width = `${total ? (t.pass / total) * 100 : 0}%`;
  bar.append(fill);
  row.append(bar, el('span', 'act-tlab', t.fail ? `${t.pass} ✓ · ${t.fail} ✗` : `${t.pass} ✓`));
  row.title = `Pruebas: ${plural(t.pass, 'pasa', 'pasan')}${t.fail ? `, ${plural(t.fail, 'falla', 'fallan')}` : ''}`;
  return row;
}
// El trabajo de un agente, plegado: cuántos pasos, cuánto lleva y, al desplegar, los últimos.
function agentBox(a) {
  const box = el('details', 'act-agent');
  box.open = openAgents.has(a.id);
  box.addEventListener('toggle', () => { if (box.open) openAgents.add(a.id); else openAgents.delete(a.id); });
  const time = a.endedAt ? dur(a.endedAt - a.startedAt) : 'trabajando…';
  box.append(el('summary', '', `Agente ${a.name} · ${plural(a.count, 'paso', 'pasos')}${a.fails ? ` · ${plural(a.fails, 'fallido', 'fallidos')}` : ''} · ${time}`));
  const list = el('ul', 'act-sub');
  for (const s of a.sub) list.append(el('li', '', s));
  if (a.count + a.fails > a.sub.length) list.prepend(el('li', 'act-sub-more', '…'));
  box.append(list);
  return box;
}
// Los datos de una línea, debajo de su texto: archivos leídos, líneas cambiadas, pruebas, agentes.
function factsBlock(facts) {
  if (!facts) return null;
  const box = el('div', 'act-facts');
  if (facts.files && facts.files.length > 1) box.append(chipRow(facts.files, (f) => el('span', 'act-chip', f)));
  if (facts.diffs) box.append(chipRow(facts.diffs, (d) => { const c = el('span', 'act-chip'); c.append(`${d.name} `, diffSpan(d)); return c; }));
  if (facts.tests) box.append(testsBar(facts.tests));
  for (const a of facts.agents || []) box.append(agentBox(a));
  return box.childElementCount ? box : null;
}

// La tarea en curso (la última): lo pedido y cuánto lleva o cuánto duró.
const ENDED = { done: 'hecha', stopped: 'parada', error: 'con error' };
function taskTime(task) {
  const time = el('time', 'act-task-time');
  if (task.state === 'running') {
    time.dataset.start = String(task.startedAt); // el reloj lo mueve el intervalo de abajo
    time.textContent = since(task.startedAt);
  } else {
    time.textContent = `${ENDED[task.state] || ''} · ${dur((task.endedAt || task.startedAt) - task.startedAt)}`;
  }
  return time;
}
function taskCard(task) {
  const li = el('li', 'act-task');
  li.dataset.state = task.state;
  li.title = task.request;
  li.append(el('p', 'act-task-q', `«${task.request}»`), taskTime(task));
  return li;
}
// Una tarea anterior, plegada en una línea con su resultado; al pulsarla se despliega.
function foldRow(task, tabId, open) {
  const li = el('li', 'act-fold');
  li.dataset.state = task.state;
  const button = el('button', 'act-fold-btn');
  button.type = 'button';
  button.setAttribute('aria-expanded', String(open));
  button.title = open ? 'Plegar esta tarea' : 'Ver lo que pasó en esta tarea';
  const meta = [task.endedAt ? dur(task.endedAt - task.startedAt) : 'sin cerrar'];
  if (task.files.length) meta.push(plural(task.files.length, 'archivo', 'archivos'));
  button.append(icon({ done: 'done', error: 'error' }[task.state] || 'wait'), el('span', 'act-fold-q', task.request || 'Tarea'), el('span', 'act-fold-meta', meta.join(' · ')));
  button.addEventListener('click', () => {
    const key = `${tabId}|${task.id}`;
    if (expanded.has(key)) expanded.delete(key); else expanded.add(key);
    renderActivity();
  });
  li.append(button);
  return li;
}
// Al terminar: lo cambiado, archivo a archivo, y las cifras de la tarea.
function summaryOf(task) {
  const kpis = [];
  if (task.tests) kpis.push(['Pruebas', `${task.tests.pass}/${task.tests.pass + task.tests.fail}`, task.tests.fail ? 'bad' : 'ok']);
  if (task.captures) kpis.push(['Capturas', String(task.captures)]);
  if (task.images) kpis.push(['Imágenes', String(task.images)]);
  if (task.agents) kpis.push(['Agentes', String(task.agents)]);
  if (!task.files.length && !kpis.length) return null;
  return { files: task.files, kpis, time: (task.endedAt || task.startedAt) - task.startedAt };
}
function summaryCard(sum) {
  const li = el('li', 'act-sum');
  const head = el('p', 'act-sum-head');
  head.append(el('span', '', 'Hecho'), el('span', 'act-sum-time', dur(sum.time)));
  li.append(head);
  for (const f of sum.files.slice(0, 6)) {
    const row = el('p', 'act-sum-file');
    row.title = f.name;
    row.append(el('span', 'act-sum-name', f.name), diffSpan(f));
    li.append(row);
  }
  if (sum.files.length > 6) li.append(el('p', 'act-sum-more', `y ${plural(sum.files.length - 6, 'archivo', 'archivos')} más`));
  if (sum.kpis.length) {
    const row = el('p', 'act-sum-kpis');
    for (const [label, value, state] of sum.kpis) {
      const k = el('span', 'act-kpi');
      if (state) k.dataset.state = state;
      k.append(`${label} `, el('b', '', value));
      row.append(k);
    }
    li.append(row);
  }
  return li;
}

// La miniatura de lo que enseña Claude (una imagen o la primera página de un PDF), debajo de
// su línea. Pulsarla lo abre. Se pide una vez por archivo. Con ella a la vista, pasar el ratón
// no abre además la vista grande (sí en la terminal, donde no se ve la imagen).
// Se guarda por línea (no por ruta): si el archivo cambia, una línea nueva enseña lo de ahora
// (el proceso principal ya guarda cada vista previa por fecha y tamaño del archivo).
const thumbs = new Map(); // id de la línea → promesa de la imagen (data URL) o null
function thumbnail(key, target) {
  if (!thumbs.has(key)) {
    if (thumbs.size > 200) thumbs.clear();
    thumbs.set(key, api.preview(target)
      .then((data) => (data && data.image && (data.kind === 'image' || data.kind === 'page') ? data.image : null))
      .catch(() => null));
  }
  return thumbs.get(key);
}
function addThumb(li, target, key, shown = () => {}) {
  const box = el('button', 'act-thumb');
  box.type = 'button';
  box.hidden = true;
  box.title = `Abrir ${target}`;
  box.addEventListener('click', () => { hidePreview(); api.openPath(target); });
  li.append(box);
  thumbnail(key, target).then((image) => {
    if (!image) return;
    const img = el('img');
    img.alt = '';
    img.src = image;
    box.replaceChildren(img);
    box.hidden = false;
    li.dataset.thumb = 'true';
    shown();
    hidePreview(); // si se estaba viendo en grande mientras cargaba
  });
}

// Una imagen que ha mirado Claude o uno de sus agentes, o una captura de pantalla suya
// (narrator.js, looked y captured), con su miniatura. La línea solo aparece si hay miniatura.
function seenItem(entry) {
  const li = el('li', 'act-item act-seen');
  li.dataset.kind = entry.kind;
  li.dataset.src = 'seen';
  if (!seen.has(entry.id)) { li.classList.add('fresh'); seen.add(entry.id); }
  li.title = `${hhmm(entry.at)} · ${entry.text}`;
  li.hidden = true;
  li.append(icon(entry.kind), el('p', 'act-text', entry.text), el('time', 'act-time', hhmm(entry.at)));
  addThumb(li, entry.link.target, entry.id, () => { li.hidden = false; });
  return li;
}

// SuperPowers: la tarjeta de la pasada final, con lo que ha visto ClaudHome (no con lo que diga
// Claude: lo pedido y las mejoras están en su respuesta). narrator.js, addPass.
const MARKS = { ok: '✓', warn: '!', bad: '✗', run: '◌', off: '○', info: '◇' };
function passRows(pass) {
  const visual = (pass.visual || []).slice(0, 3).join(', ');
  return [
    ({
      ok: ['ok', 'Pruebas: pasadas después del último cambio'],
      partial: ['warn', 'Pruebas: solo ha pasado una parte (no la batería entera)'],
      launched: ['warn', 'Pruebas: lanzadas en segundo plano; no se ha visto cómo acaban'],
      failing: ['bad', 'Pruebas: fallan (lo explica en su respuesta)'],
      pending: ['warn', 'Pruebas: hay cambios sin probar después'],
      none: ['off', 'Pruebas: no ha pasado ninguna (no hay o no hacía falta)'],
    })[pass.tests] || ['off', 'Pruebas: no se ha podido saber cómo han ido'],
    ['info', 'Lo pedido, punto por punto: lo repasa en su respuesta'],
    ({
      ok: ['ok', `Revisión visual: ${pass.captured === 1 ? '1 captura' : `${pass.captured} capturas`} de pantalla`],
      partial: ['warn', `Revisión visual a medias: falta la captura de ${(pass.lacking || []).join(' y ') || 'algún tamaño'}`],
      missing: ['warn', `Ha cambiado ${visual || 'algo que se ve'} y no lo ha capturado después`],
    })[pass.captures] || ['off', 'Revisión visual: no hacía falta (nada que se vea)'],
    // Si parecía un fallo: ¿se vio fallar una prueba antes del arreglo y pasar después?
    ...(({
      ok: [['ok', 'Fallo reproducido: una prueba falló antes del arreglo y pasa después']],
      missing: [['warn', 'No se ha visto reproducir el fallo con una prueba antes de arreglarlo']],
    })[pass.repro] || []),
    ({
      running: ['run', 'Codex revisa el resultado…'],
      clean: ['ok', 'Codex: sin objeciones'],
      found: ['warn', `Codex: ${pass.found === 1 ? 'un posible problema' : `${pass.found || 0} posibles problemas`}; Claude lo revisa`],
      nothing: ['off', 'Codex: no había cambios pendientes que revisar'],
      none: ['off', 'Codex no ha podido revisar esta vez'],
    })[pass.codex] || ['off', 'Codex no revisa esta vez'],
    // Lo que dice su respuesta, contrastado por Haiku con lo visto (claims.js), al cerrar la tarea.
    ...(({
      running: [['run', 'Haiku contrasta lo que dice con lo comprobado…']],
      ok: [['ok', 'Lo que dice cuadra con lo comprobado']],
      found: (pass.claimItems || []).map((c) => ['warn', `Dice «${c.said}»${c.seen ? `; visto: ${c.seen}` : ''}`]),
      none: [['off', 'No se ha podido contrastar lo que dice']],
    })[pass.claims] || []),
  ];
}
function passCard(entry) {
  const li = el('li', 'act-item act-pass');
  li.dataset.kind = 'pass';
  li.dataset.src = 'pass';
  if (!seen.has(entry.id)) { li.classList.add('fresh'); seen.add(entry.id); }
  li.title = entry.text;
  const head = el('p', 'act-pass-head');
  head.innerHTML = `<svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16"><path d="M9.2 1.5 3.5 9h4l-1 5.5L12.5 7h-4z" fill="currentColor"/></svg>`;
  head.append(el('span', '', 'Pasada final · SuperPowers'), el('time', 'act-time', hhmm(entry.at)));
  li.append(head);
  for (const [state, text] of passRows(entry.pass)) {
    const row = el('p', 'act-pass-row');
    row.dataset.state = state;
    row.append(el('span', 'act-pass-mark', MARKS[state]), el('span', '', text));
    li.append(row);
  }
  const s = Number(entry.pass.seconds) || 0;
  li.append(el('p', 'act-pass-foot', `${s < 60 ? `${s} s` : `${Math.round(s / 60)} min`} de pasada · las mejoras, si merecen la pena, en su respuesta`));
  return li;
}

function item(entry, looked = new Set()) {
  if (entry.kind === 'pass' && entry.pass) return passCard(entry);
  if (entry.src === 'seen' && entry.link && entry.link.target) return seenItem(entry);
  const li = el('li', 'act-item');
  li.dataset.kind = entry.kind;
  li.dataset.src = entry.src;
  if (entry.pending) li.dataset.pending = 'true';
  if (!seen.has(entry.id)) { li.classList.add('fresh'); seen.add(entry.id); }
  li.title = `${hhmm(entry.at)} · ${entry.text}`; // entera, aunque no quepa en dos renglones
  li.append(icon(entry.kind));
  const text = el('p', 'act-text', entry.src === 'user' ? `«${entry.text}»` : entry.text);
  // «Pincha aquí para ver…»: «aquí» abre la imagen, el PDF, la página o la web.
  if (entry.link && entry.link.target && entry.text.includes('aquí')) {
    const at = entry.text.indexOf('aquí');
    const here = el('button', 'act-link', 'aquí');
    here.type = 'button';
    here.title = entry.link.target;
    here.addEventListener('click', () => { hidePreview(); api.openPath(entry.link.target); });
    // Al pasar el ratón, la vista previa grande (la de las rutas de la terminal); las webs, no.
    if (!/^https?:\/\//i.test(entry.link.target)) {
      // Sin miniatura (p. ej. una página), al pasar el ratón se ve en grande; con ella, ya se ve.
      here.addEventListener('mouseenter', (e) => { if (li.dataset.thumb !== 'true') previewAt(entry.link.target, e); });
      here.addEventListener('mouseleave', () => hidePreview());
    }
    text.replaceChildren(entry.text.slice(0, at), here, entry.text.slice(at + 4));
  }
  if (entry.src === 'user') li.append(el('span', 'act-who', 'Tú'));
  li.append(text);
  if (entry.src !== 'local') li.append(el('time', 'act-time', hhmm(entry.at)));
  const facts = factsBlock(entry.facts);
  if (facts) li.append(facts);
  // La miniatura, salvo que ya se vea más arriba (lo que ha mirado y ahora ofrece abrir).
  const target = entry.link && entry.link.target;
  if (target && !/^https?:\/\//i.test(target) && !looked.has(target.toLowerCase())) addThumb(li, target, entry.id);
  return li;
}

// Lo que se pinta, fila a fila y con una clave que cambia si cambia lo que enseña: por tareas
// (cada una desde lo que pidió el usuario), la última abierta con su tarjeta y las anteriores
// plegadas en una línea (desplegables), y al final de cada una, si ha terminado, su resumen.
// Lo que no tiene tarea (de antes de abrir la app, o ya olvidada) sale tal cual.
function buildRows(tabId, snap) {
  const tasks = new Map((snap.tasks || []).map((t) => [t.id, t]));
  const current = tasks.size ? Math.max(...tasks.keys()) : -1;
  const groups = new Map();
  for (const e of snap.entries) {
    const turn = e.turn || 0;
    if (!groups.has(turn)) groups.set(turn, []);
    groups.get(turn).push(e);
  }
  const looked = new Set(snap.entries.filter((e) => e.src === 'seen' && e.link && e.link.target).map((e) => e.link.target.toLowerCase()));
  const line = (e) => ({ key: `${e.id}|${e.pending ? 1 : 0}|${e.kind}|${e.text}|${e.facts ? JSON.stringify(e.facts) : ''}|${e.pass ? JSON.stringify(e.pass) : ''}`, make: () => item(e, looked) });
  const rows = [];
  for (const turn of [...groups.keys()].sort((a, b) => a - b)) {
    const entries = groups.get(turn);
    const task = tasks.get(turn);
    if (!task) { rows.push(...entries.map(line)); continue; }
    const isCurrent = turn === current;
    const open = isCurrent || expanded.has(`${tabId}|${turn}`);
    const ended = `${task.state}|${task.endedAt}|${task.request}`;
    rows.push(isCurrent
      ? { key: `task|${turn}|${ended}`, make: () => taskCard(task) }
      : { key: `fold|${turn}|${open ? 1 : 0}|${ended}|${task.files.length}`, make: () => foldRow(task, tabId, open) });
    if (!open) continue;
    rows.push(...entries.filter((e) => e.src !== 'user').map(line));
    const sum = task.state === 'done' ? summaryOf(task) : null;
    if (sum) rows.push({ key: `sum|${turn}|${JSON.stringify(sum)}`, make: () => summaryCard(sum) });
  }
  return rows;
}

function renderNow(snap) {
  const now = snap && snap.now;
  $('#act-now').hidden = !now;
  if (!now) return;
  $('#act-now').dataset.kind = now.kind;
  $('#act-now-text').textContent = now.text;
  $('#act-now-time').textContent = since(now.since);
}

export function renderActivity() {
  const tab = byId(S.activeId);
  const panel = $('#activity');
  // El interruptor de la rueda de opciones.
  const button = $('#activity-btn');
  button.hidden = false;
  button.setAttribute('aria-checked', String(enabled));
  button.title = enabled
    ? 'Actividad: activada. Haiku cuenta lo que hace Claude, aunque ocultes la columna con su pestaña lateral (gasta muy poco de tu plan). Pulsa para desactivarla.'
    : 'Actividad: desactivada. Pulsa para que Haiku te cuente en una pestaña lateral lo que va haciendo Claude.';
  // La pestaña lateral: muestra u oculta la columna; oculta, el punto dice si Claude está trabajando.
  const toggle = $('#act-toggle');
  toggle.hidden = !tab || !enabled;
  toggle.setAttribute('aria-expanded', String(open));
  toggle.title = open ? 'Ocultar la columna (Haiku sigue contando; se desactiva en la rueda de opciones)' : 'Mostrar la actividad: lo que va haciendo Claude, contado en palabras sencillas';
  const busy = Boolean(tab && (data.get(tab.id) || {}).now);
  $('#act-toggle-dot').hidden = open || !busy;
  panel.hidden = !enabled || !open || !tab;
  if (panel.hidden) { lastTop = 0; return; } // oculta, la lista vuelve arriba (no es que haya subido el usuario)
  applySwatch($('#act-swatch'), tab.color);
  $('#act-tab').textContent = tab.name;
  const snap = data.get(tab.id) || { entries: [], now: null };
  renderNow(snap);
  // La lista cambia por el final (líneas nuevas, grises que Haiku sustituye) y, pasadas las
  // 150, por el principio (se van las más viejas): se quitan las que ya no están, se dejan tal
  // cual las que no cambian (no se pierde lo seleccionado, no se vuelven a anunciar y sus
  // miniaturas no se recargan) y se rehacen desde la primera distinta. Al cambiar de pestaña, entera.
  const list = $('#act-list');
  const rows = buildRows(tab.id, snap);
  const keys = rows.map((r) => r.key);
  const sameTab = shownTab === tab.id && list.children.length === painted.length;
  const drop = (li) => { grows.unobserve(li); li.remove(); };
  if (sameTab) {
    const wanted = new Set(keys);
    const kept = [];
    [...list.children].forEach((li, i) => { if (wanted.has(painted[i])) kept.push(painted[i]); else drop(li); });
    painted = kept;
  } else {
    // Al cambiar de pestaña, lo que ya había no entra con animación, y se ve lo último.
    if (seen.size > 5000) seen.clear();
    for (const entry of snap.entries) seen.add(entry.id);
    painted = [];
    follow = true;
  }
  let from = 0;
  while (from < keys.length && from < painted.length && keys[from] === painted[from]) from += 1;
  while (list.children.length > from) drop(list.lastElementChild);
  const fresh = rows.slice(from).map((r) => r.make());
  list.append(...fresh);
  for (const li of fresh) grows.observe(li);
  painted = keys;
  shownTab = tab.id;
  $('#act-empty').hidden = snap.entries.length > 0;
  renderPlan(tab.id); // el plan, al pie (quita sitio a la lista: después se baja al final)
  toEnd();
}

export function setActivity(tabId, snap) {
  if (!snap || typeof snap !== 'object') return;
  data.set(tabId, snap);
  if (tabId === S.activeId) renderActivity(); // cerrado, por el punto de la pestaña lateral
}

// Se olvida lo de una pestaña cerrada (aquí y en el proceso principal).
export function forgetActivity(tabId) {
  data.delete(tabId);
  forgetPlan(tabId);
  api.activityForget(tabId);
}

const take = (r) => { if (r && typeof r === 'object') { enabled = Boolean(r.enabled); open = Boolean(r.open); } };

// La pestaña lateral: la columna, a la vista u oculta (Haiku sigue contando).
async function toggleActivity(force) {
  const want = typeof force === 'boolean' ? force : !open;
  try { take(await api.activitySetOpen(want)); } catch { open = want; }
  renderActivity();
}

// La rueda de opciones: activar o desactivar la actividad.
async function switchActivity() {
  try { take(await api.activitySetEnabled(!enabled)); } catch { return; }
  if (enabled && S.activeId) {
    // Lo que haya pasado mientras estaba desactivada (con sus palabras fijas).
    try { setActivity(S.activeId, await api.activityGet(S.activeId)); } catch { /* llegará con el próximo paso */ }
  }
  renderActivity();
  toast(enabled
    ? 'Actividad activada: Haiku te cuenta lo que hace Claude. La pestaña lateral muestra u oculta la columna.'
    : 'Actividad desactivada: Haiku deja de contar y no gasta nada.');
  focusAfterToggle($('#activity-btn'));
}

// Para Amancio, cuando el usuario se lo pide por voz (ui/voice-call.js): ¿se ve la columna? Abrirla la
// activa si estaba desactivada (lo mismo que pulsar la rueda y luego la pestaña lateral); cerrarla solo
// la oculta, como la pestaña lateral (Haiku sigue contando).
export const activityShown = () => enabled && open;
export async function showActivity(want) {
  if (want && !enabled) await switchActivity();
  if (want && !enabled) return; // no se ha podido activar
  await toggleActivity(Boolean(want));
}

// El ancho de la columna: arrastrando su borde izquierdo, del 80 % al 120 % del normal (el texto
// se recoloca solo). Con las flechas, de 5 en 5 %; doble clic, el normal. Se recuerda (state.json).
const MIN_SCALE = 0.8;
const MAX_SCALE = 1.2;
function applyActivityWidth() {
  $('#activity').style.setProperty('--act-scale', String(S.actScale || 1));
  const handle = $('#act-resize');
  handle.setAttribute('aria-valuenow', String(Math.round((S.actScale || 1) * 100)));
  handle.setAttribute('aria-valuemin', String(MIN_SCALE * 100));
  handle.setAttribute('aria-valuemax', String(MAX_SCALE * 100));
}
function setScale(value) {
  const next = Math.round(clamp(value, MIN_SCALE, MAX_SCALE) * 100) / 100;
  if (next === S.actScale) return;
  S.actScale = next;
  applyActivityWidth();
  queueFit(); // la terminal, al hueco que queda
}
function wireResize() {
  const handle = $('#act-resize');
  handle.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const aside = $('#activity');
    const startX = e.clientX;
    const startScale = S.actScale || 1;
    const normal = aside.getBoundingClientRect().width / startScale; // el ancho al 100 %
    if (!normal) return; // la columna no se ve
    startDrag(e, 'col-resize', (ev) => setScale(startScale + (startX - ev.clientX) / normal), () => save());
  });
  handle.addEventListener('dblclick', () => { setScale(1); save(); });
  handle.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: 0.05, ArrowRight: -0.05 }[e.key];
    if (step) { e.preventDefault(); setScale((S.actScale || 1) + step); save(); }
    else if (e.key === 'Home' || e.key === 'Enter') { e.preventDefault(); setScale(1); save(); }
  });
  applyActivityWidth();
}

export function wireActivity() {
  wireResize();
  $('#act-toggle').addEventListener('click', () => { toggleActivity(); });
  $('#activity-btn').addEventListener('click', () => { switchActivity(); });
  api.onActivity(setActivity);
  // El plan de la tarea, al pie: se repinta con la columna si es la pestaña que se ve.
  wirePlan((tabId) => { if (tabId === S.activeId) renderActivity(); });
  // Cuándo deja de seguir lo último y cuándo vuelve (ver `follow`).
  const list = $('#act-list');
  grows.observe(list); // su alto cambia con la línea de «ahora», la ventana o al mostrarse
  list.addEventListener('scroll', () => {
    const top = list.scrollTop;
    if (nearEnd(list)) follow = true; // ha vuelto abajo del todo
    else if (top < lastTop - 1) follow = false; // ha subido (barra, arrastrando, táctil)
    lastTop = top;
  }, { passive: true });
  // La rueda y el teclado, al momento: si llega una línea mientras sube, no se le baja de golpe.
  list.addEventListener('wheel', (e) => { if (e.deltaY < 0 && list.scrollTop > 0) follow = false; }, { passive: true });
  list.addEventListener('keydown', (e) => { if (['ArrowUp', 'PageUp', 'Home'].includes(e.key)) follow = false; });
  api.activityGet().then((r) => { take(r); renderActivity(); }).catch(() => { /* sin actividad */ });
  // El «desde hace…» de la línea de ahora.
  setInterval(() => {
    if (!enabled || !open || !S.activeId) return;
    const snap = data.get(S.activeId);
    if (snap && snap.now) $('#act-now-time').textContent = since(snap.now.since);
    // El reloj de la tarea en curso (solo su texto: la tarjeta no se repinta).
    for (const time of document.querySelectorAll('#act-list .act-task-time[data-start]')) time.textContent = since(Number(time.dataset.start));
  }, 1000);
}
