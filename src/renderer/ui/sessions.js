// La vista de cada pestaña y sus procesos: la sesión de Claude y la terminal extra.
import { freshFor } from './account-switch.js';
import { loadIdea } from './ideas.js';
import { AT_WORK, SVG } from './constants.js';
import { termLook } from './theme.js';
import { buildContextPanel, syncContextPanel, wireDropChoice } from './context.js';
import { api, el } from './dom.js';
import { restart, afterStart, afterRefusal, keyAfterExit, wrapText } from './lifecycle.js';
import { registerPreviewLinks } from './preview.js';
import { renderToolbar, renderTabs } from './render.js';
import { codexWait, promptWatch } from './session-events.js';
import { autoBackground, forgetBackground } from './background.js';
import { forgetCrons } from './crons.js';
import { S, views, terms, info, clamp, visibleIds, save, startDrag, toast } from './state.js';
import { setStatus } from './status.js';
import { makeTerminal, wireKeys, wireHost } from './terminals.js';
import { queueFit, toggleExtra } from './views.js';

export function createView(tab, mode) {
  const view = {
    tab, mode, status: 'asleep', started: false, opened: false, exited: false,
    resumed: false, startedAt: 0, extra: null, lastFocus: 'claude',
    images: new Map(), // n de [Image #n] → imagen pegada, mientras dura la sesión de Claude
  };
  view.el = el('div', 'tabview');
  view.main = el('div', 'tabmain'); // Claude y, debajo, la terminal extra
  const wrap = el('div', 'term-wrap');
  view.host = el('div', 'term-host');
  wrap.append(view.host);
  view.term = makeTerminal(tab.zoom, termLook(false));
  view.fit = new FitAddon.FitAddon();
  view.term.loadAddon(view.fit);
  view.extraEl = buildExtraPanel(view);
  view.main.append(wrap, view.extraEl);
  view.ctxEl = buildContextPanel(view); // a la derecha: contexto del proyecto
  view.el.append(view.main, view.ctxEl);
  wireDropChoice(view, wrap);
  if (tab.contextOpen) syncContextPanel(view);

  terms.set(tab.id, view.term);
  view.term.onData((data) => {
    view.lastActive = Date.now();
    if (view.started) {
      api.ptyWrite(tab.id, data);
      autoBackground.key(tab.id, data); // tu Intro (para el Ctrl+B por ti, background.js)
      if (['\x1b', '\x03'].includes(data) && [...AT_WORK, 'closing'].includes(view.status)) api.maybeInterrupted(tab.id); // Esc o Ctrl+C
    } else {
      const what = keyAfterExit(view, data);
      if (what === 'new') view.mode = 'new';
      // Intro tras «sigue abierta en segundo plano»: es el sí para traerla, y vale solo para lo ofrecido.
      if (what) { view.term.reset(); startClaude(view, what === 'back' ? { takeBack: view.away } : {}); }
    }
  });
  // Claude Code gira el título mientras trabaja y lo deja en «✳» al parar: hace falta para saber si
  // lo has parado antes de que empezara a responder (src/main/interrupted.js).
  let resting = null;
  view.term.onTitleChange((title) => {
    const still = title.startsWith('✳');
    if (still !== resting) api.claudeResting(tab.id, still);
    resting = still;
  });
  // Al contestar a una petición de permiso, la sesión vuelve a estar trabajando (o se para, si
  // la respuesta es que no). El aviso de la cuenta no es un permiso: tras contestarlo, Claude espera.
  view.term.onKey(({ domEvent }) => {
    if (view.status !== 'needs' || view.accountPrompt || !/^(Enter|Escape|[0-9])$/.test(domEvent.key)) return;
    setStatus(view, 'working');
    api.maybeInterrupted(tab.id);
  });
  view.term.onResize(({ cols, rows }) => { if (view.started) api.ptyResize(tab.id, cols, rows); });
  wireKeys(view.term, tab.id, view, true);
  wireHost(view.host, view.term, tab.id, view, true);
  registerPreviewLinks(view.term, view, true);

  views.set(tab.id, view);
  return view;
}

function shellName(key) {
  const found = info.shells.find((s) => s.key === key);
  return found ? found.name : 'PowerShell';
}

function buildExtraPanel(view) {
  const panel = el('div', 'extra');
  panel.hidden = true;
  if (view.tab.extraHeight) panel.style.height = `${view.tab.extraHeight}px`;

  const grip = el('div', 'extra-grip');
  grip.addEventListener('mousedown', (e) => startDrag(e, 'row-resize', (ev) => {
    const box = view.el.getBoundingClientRect();
    const height = Math.round(clamp(box.bottom - ev.clientY, 120, Math.max(120, box.height - 140)));
    panel.style.height = `${height}px`;
    view.tab.extraHeight = height;
    queueFit();
  }, save));

  const head = el('div', 'extra-head');
  head.innerHTML = `${SVG.terminal}<strong>Terminal</strong>`;
  head.append(el('span', 'sub', `${shellName(view.tab.shell)} · misma carpeta que la sesión`));
  const hide = el('button', 'icon-btn');
  hide.setAttribute('aria-label', 'Ocultar la terminal');
  hide.title = 'Ocultar la terminal (Ctrl+ñ)';
  hide.innerHTML = SVG.close;
  hide.addEventListener('click', () => toggleExtra(view));
  head.append(hide);

  const wrap = el('div', 'term-wrap');
  view.extraHost = el('div', 'term-host');
  wrap.append(view.extraHost);
  panel.append(grip, head, wrap);
  return panel;
}

export function ensureExtra(view) {
  if (view.extra) return view.extra;
  const ptyId = `${view.tab.id}:sh`;
  const term = makeTerminal(view.tab.zoom, termLook(true));
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  const extra = { term, fit, ptyId, opened: false, started: false, exited: false };
  term.onData((data) => {
    if (extra.started) api.ptyWrite(ptyId, data);
    else if (extra.exited && data === '\r') { term.reset(); startShell(view); }
  });
  term.onResize(({ cols, rows }) => { if (extra.started) api.ptyResize(ptyId, cols, rows); });
  wireKeys(term, ptyId, view, false);
  wireHost(view.extraHost, term, ptyId, view, false);
  registerPreviewLinks(term, view, false);
  terms.set(ptyId, term);
  view.extra = extra;
  return extra;
}

export async function startShell(view) {
  const extra = view.extra;
  extra.started = true;
  extra.exited = false;
  const res = await api.ptyCreate({
    id: extra.ptyId, kind: 'shell', shell: view.tab.shell, cwd: view.tab.cwd,
    cols: extra.term.cols, rows: extra.term.rows,
  });
  if (!views.has(view.tab.id)) { api.ptyKill(extra.ptyId); return; }
  if (!res.ok) {
    extra.started = false;
    extra.exited = true;
    extra.term.writeln(`\x1b[31m${res.error}\x1b[0m`);
    extra.term.writeln('\x1b[2mPulsa Intro para reintentar.\x1b[0m');
  }
}

// takeBack: lo que has aceptado traer del segundo plano de Claude Code ({ session, job }, lo ofrecido).
export async function startClaude(view, { takeBack = null } = {}) {
  const tab = view.tab;
  const mode = view.mode || 'resume';
  const run = (view.run || 0) + 1;
  view.run = run;
  view.started = true;
  view.exited = false;
  view.resumeFailed = false;
  view.away = null; // lo ofrecido era para el arranque anterior
  if (takeBack) view.term.writeln('\x1b[2mCerrando la conversación en segundo plano para traerla aquí…\x1b[0m');
  view.startedAt = Date.now();
  view.images = new Map(); // otra sesión de Claude: su numeración de imágenes empieza de nuevo
  view.usage = null; // llenado de la conversación: llega con la línea de estado
  view.keepAwake = false; // pasa a true si Claude deja algo en marcha (no se duerme)
  view.quietNoted = false; // lo que vigila Claude Code por su cuenta se anota una vez por sesión
  view.pendingModel = false; // ya arranca con lo que se haya elegido
  setStatus(view, 'starting');
  // Una misma conversación no se abre en dos pestañas a la vez.
  const exclude = S.tabs.filter((t) => t.id !== tab.id && t.sessionId).map((t) => t.sessionId);
  const initGit = gitWanted.has(tab.id);
  const res = await api.ptyCreate({
    id: tab.id, kind: 'claude', name: tab.name, cwd: tab.cwd, sessionId: tab.sessionId, mode, exclude, context: tab.context,
    model: tab.model || null, effort: tab.effort || null, // los elegidos para la pestaña (su tarjeta)
    superpowers: tab.superpowers === true, // el botón «SuperPowers» de la barra (ui/superpowers.js)
    fresh: freshFor(tab), // la cuenta con la que le toca empezar una conversación nueva (account-switch.js)
    takeBack, // el sí para cerrar en segundo plano la conversación y traerla (src/main/handoff.js)
    initGit, // recién encendido con Codex: git local si la carpeta no tiene (src/main/git-init.js)
    // Autocompactar (null: «Automático») y el tamaño del contexto que se vio la última vez.
    compact: Number.isFinite(tab.compact) ? tab.compact : null, ctxSize: tab.ctxSize || null,
    cols: view.term.cols, rows: view.term.rows,
  });
  if (!views.has(tab.id)) { api.ptyKill(tab.id); return; } // se cerró mientras arrancaba
  if (view.run !== run) return; // se ha reiniciado entretanto: vale lo que conteste ese arranque
  if (!res.ok) {
    view.started = false;
    view.exited = true;
    setStatus(view, 'exited');
    // (Si la conversación sigue abierta en segundo plano en Claude Code, se explica y se ofrece traerla.)
    const said = afterRefusal(view, res);
    const write = (text, on = '', off = '') => { for (const line of wrapText(text, view.term.cols - 1)) view.term.writeln(`${on}${line}${off}`); };
    if (said.error) write(said.error, '\x1b[31m', '\x1b[0m');
    if (said.note) write(said.note);
    write(said.hint, '\x1b[2m', '\x1b[0m');
    if (said.changed) save();
    return;
  }
  view.startedAt = Date.now(); // Claude acaba de lanzarse: «no ha podido retomar» se mide desde aquí, no desde los preparativos
  view.resumed = Boolean(res.resumed);
  // Al retomar una conversación de otra cuenta, Claude Code lo pregunta en la terminal: se mira.
  if (res.resumed) promptWatch.start(tab.id);
  view.codex = Boolean(res.codex); // arrancó con la herramienta de imágenes de Codex
  view.compactApplied = Number.isFinite(res.compact) ? res.compact : null; // con el que arrancó
  view.gitRepo = typeof res.repo === 'boolean' ? res.repo : null; // con SuperPowers: sin git, Codex no revisa
  view.gitReason = res.git && res.git.reason ? res.git.reason : ''; // por qué no se creó (ventanita de SuperPowers)
  if (initGit) gitWanted.delete(tab.id);
  if (res.git) gitNotice(tab, res.git);
  const next = afterStart(tab.sessionId, res, mode);
  // Otra conversación (una nueva, o la que empieza con otra cuenta): las tareas programadas eran de la
  // anterior. Al retomar la misma se conservan: Claude Code las recupera (ui/cron-jobs.js).
  if (tab.sessionId && next.sessionId !== tab.sessionId && forgetCrons(tab.id)) renderTabs();
  tab.sessionId = next.sessionId;
  view.mode = next.mode;
  save();
  if (view.status === 'starting') setStatus(view, 'idle');
  if (tab.superpowers) loadIdea(tab.id); // SuperPowers: una idea para el proyecto que esperaba
  renderToolbar();
}

// SuperPowers recién encendido con Codex: en el próximo arranque, git local si la carpeta no tiene.
const gitWanted = new Set();
export function wantGit(tabId, on) { if (on) gitWanted.add(tabId); else gitWanted.delete(tabId); }
export function gitNotice(tab, git) {
  if (git.state === 'created') {
    const out = [
      git.excluded ? `${git.excluded === 1 ? 'Un archivo que parece llevar una clave se ha quedado' : `${git.excluded} archivos que parecen llevar una clave se han quedado`} fuera.` : '',
      git.unchecked ? `${git.unchecked === 1 ? 'Otro se ha quedado fuera porque no se ha podido revisar' : `${git.unchecked} se han quedado fuera porque no se han podido revisar`} (por ejemplo, por su tamaño).` : '',
    ].filter(Boolean).map((text) => ` ${text}`).join('');
    // (Con carpetas fuera por su nombre —dist, build…— hay más que leer: se queda más rato a la vista.)
    toast(`«${tab.name}»: la carpeta no tenía git y he creado uno local con una foto del proyecto tal como está, para que Codex pueda revisar lo que cambie Claude. No tiene remoto: no se sube a ningún sitio.${out}${git.left ? ` ${git.left}` : ''}`, git.left ? 20000 : 12000);
  } else if (git.state === 'skipped' || git.state === 'failed') {
    toast(`«${tab.name}»: Codex no podrá revisar los cambios aquí, porque la carpeta no tiene git y no lo he creado: ${git.reason}.`, 12000);
  }
}

// Reinicia Claude en la pestaña conservando su conversación (para que tome ajustes que solo
// se aplican al arrancar, como la herramienta de Codex). prepare(): lo que cambia para el
// próximo arranque; rest: el estado en el que queda si la pestaña no está a la vista.
export function restartSession(view, { prepare, rest = 'asleep' } = {}) {
  const id = view.tab.id;
  codexWait.forget(id);
  forgetBackground(id);
  promptWatch.stop(id);
  return restart(view, {
    kill: () => api.ptyKill(id),
    exists: () => views.has(id),
    prepare,
    reset: () => view.term.reset(),
    start: () => {
      if (visibleIds().includes(id) && view.opened) startClaude(view);
      else setStatus(view, rest);
    },
  });
}
