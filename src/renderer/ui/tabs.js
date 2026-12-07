// ── Acciones sobre pestañas ──────────────────────────────────────
import { forgetActivity } from './activity.js';
import { saveAll } from './closing.js';
import { AT_WORK, MAX_RECENTS, MAX_TABS } from './constants.js';
import { api, $, el } from './dom.js';
import { renderAll, layout } from './render.js';
import { codexWait, promptWatch } from './session-events.js';
import { forgetBackground, bgTasks, backgroundLost } from './background.js';
import { createView, restartSession } from './sessions.js';
import { S, views, terms, mru, setMru, renamingId, setRenamingId, byId, newId, save, toast, touchMru, folders } from './state.js';

// El contexto de la carpeta (el mismo para todas sus pestañas); lo que traiga de antes se le junta.
const folderContext = (cwd, legacy) => { if (legacy) folders.adopt(cwd, legacy); return folders.of(cwd); };
import { wrapUp, askFailed, cancelWrapUp, gracefulExit } from './status.js';
import { focusTerminal } from './views.js';

// ¿Hay algo a medias en esa sesión? De Claude, de Codex para ella (aunque Claude se haya parado) o
// en segundo plano (eso solo lo corta cerrar, y se pregunta).
const claudeBusy = (view) => AT_WORK.includes(view.status) || codexWait.pending(view.tab.id);
const working = (view) => claudeBusy(view) || bgTasks.count(view.tab.id) > 0;
const codexLost = (id, what) => (codexWait.pending(id) ? `Codex está trabajando para ella: si ${what}, se para y su respuesta se pierde. ` : '');

export function activate(id, side) {
  if (!byId(id)) return;
  if (S.split) {
    const target = side || S.focusSide;
    const other = target === 'left' ? 'right' : 'left';
    if (!side && S.split[other] === id) {
      S.focusSide = other; // ya está a la vista en el otro lado: solo cambia el foco
    } else {
      if (S.split[other] === id) S.split[other] = S.split[target];
      S.split[target] = id;
      S.focusSide = target;
    }
  }
  S.activeId = id;
  touchMru(id);
  layout();
  save();
}

export function cycle(direction) {
  if (S.tabs.length < 2) return;
  const index = S.tabs.findIndex((t) => t.id === S.activeId);
  const next = S.tabs[(index + direction + S.tabs.length) % S.tabs.length];
  activate(next.id);
}

// ¿Cabe otro proyecto? Si ya hay MAX_TABS abiertos, lo avisa y devuelve false.
export function roomForTab() {
  if (S.tabs.length < MAX_TABS) return true;
  api.choose({
    message: `Ya tienes ${S.tabs.length} proyectos abiertos`,
    detail: `El máximo es ${MAX_TABS}, para no saturar la barra superior. Cierra alguno (botón derecho sobre su pestaña → «Cerrar la pestaña») y vuelve a intentarlo: queda en «Recientes» con su conversación, y lo puedes reabrir cuando quieras.`,
    buttons: ['Entendido'],
  }).catch(() => { /* sin diálogo */ });
  return false;
}

export function addTab(fields, mode) {
  if (!roomForTab()) return null;
  const tab = {
    id: newId(),
    name: fields.name,
    cwd: fields.cwd,
    color: fields.color || '',
    shell: fields.shell || 'powershell',
    sessionId: fields.sessionId || null,
    owner: fields.owner || null, // de qué cuenta es esa conversación (account-switch.js)
    fresh: fields.fresh || null, // y con cuál le toca empezar otra
    zoom: fields.zoom || 1,
    extraOpen: false,
    extraHeight: fields.extraHeight || 0,
    context: folderContext(fields.cwd, fields.context),
    contextOpen: false,
  };
  S.tabs.push(tab);
  createView(tab, mode);
  activate(tab.id);
  return tab;
}

function addRecent(tab) {
  const same = (r) => r.cwd.toLowerCase() === tab.cwd.toLowerCase() && r.name === tab.name;
  S.recents = [
    { name: tab.name, cwd: tab.cwd, color: tab.color, shell: tab.shell, sessionId: tab.sessionId, owner: tab.owner || null, fresh: tab.fresh || null, zoom: tab.zoom, extraHeight: tab.extraHeight },
    ...S.recents.filter((r) => !same(r)),
  ].slice(0, MAX_RECENTS);
}

const savingTabs = new Map(); // pestañas que guardan su estado para cerrarse → promesa con 'close' o 'cancel'
let closingAll = false; // y la app entera

export async function closeTab(id) {
  const tab = byId(id);
  const view = views.get(id);
  if (!tab || !view) return;
  if (view.closing) {
    if (view.closing.result) return; // ya se está cerrando, o hay una pregunta abierta
    // Segundo intento mientras guarda su estado: se ofrece no esperar.
    const now = await api.confirm({
      message: `«${tab.name}» está guardando su estado`,
      detail: 'Claude está dejando anotado por dónde iba. Puedes cerrar ya, sin esperar a que termine.',
      confirmLabel: 'Cerrar ya',
    });
    if (now && view.closing) view.closing.finish('forced');
    return;
  }
  if (working(view)) {
    const choice = await api.choose({
      message: claudeBusy(view) ? `Claude está trabajando en «${tab.name}»` : `«${tab.name}» tiene algo trabajando en segundo plano`,
      detail: `${codexLost(id, 'la cierras')}${backgroundLost(id, 'la cierras')}«Guardar estado y cerrar» pide a Claude que pare y deje anotado por dónde iba, para retomarlo al reabrir la sesión desde Recientes. `
        + '«Cerrar ya» interrumpe el trabajo en el punto en que esté; la conversación queda guardada igualmente.',
      buttons: ['Guardar estado y cerrar', 'Cerrar ya', 'Cancelar'],
    });
    if (choice === 2 || !views.has(id) || view.closing) return;
    if (choice === 0) {
      const saving = saveAndClose(view).finally(() => savingTabs.delete(id));
      savingTabs.set(id, saving);
      await saving;
      return;
    }
  }
  removeTab(id);
}

async function saveAndClose(view) {
  const { id } = view.tab;
  const decision = await saveAll([view], { start: wrapUp, ask: askFailed });
  if (!views.has(id)) return 'close';
  if (decision === 'cancel') { cancelWrapUp(view); return 'cancel'; }
  if (view.closing && view.closing.result === 'saved') await gracefulExit(view);
  if (views.has(id)) removeTab(id);
  return 'close';
}

// Cierre de la app con «Guardar estado y cerrar»: cada sesión que trabaja deja anotado su
// estado y, cuando todas han terminado, la app se cierra. Si alguna no puede, se pregunta una
// vez por todas; hasta que se decide, ninguna se cierra.
export async function closeAll() {
  if (closingAll) return;
  closingAll = true;
  try {
    // Las pestañas que ya se estaban cerrando siguen con lo suyo (y con su pregunta, si hace falta).
    const mine = [...views.values()].filter((view) => view.started && !savingTabs.has(view.tab.id) && working(view));
    const waiting = mine.length + savingTabs.size;
    if (waiting) toast(waiting === 1 ? 'Claude está guardando su estado antes de cerrar…' : 'Las sesiones están guardando su estado antes de cerrar…', true);
    const decisions = await Promise.all([saveAll(mine, { start: wrapUp, ask: askFailed }), ...savingTabs.values()]);
    if (decisions.includes('cancel')) {
      mine.forEach(cancelWrapUp);
      api.closeCancelled(); // si era para actualizar, ya no se reinicia
      toast('No se ha cerrado ClaudHome: tus sesiones siguen abiertas.');
      return;
    }
    await Promise.all(mine.map((view) => (views.has(view.tab.id) && view.closing && view.closing.result === 'saved' ? gracefulExit(view) : null)));
    api.closeNow();
  } finally {
    closingAll = false;
  }
}

function removeTab(id) {
  const tab = byId(id);
  const view = views.get(id);
  if (!tab || !view) return;

  views.delete(id);
  promptWatch.stop(id);
  forgetActivity(id);
  codexWait.forget(id);
  forgetBackground(id);
  terms.delete(id);
  terms.delete(`${id}:sh`);
  api.ptyKill(id);
  api.ptyKill(`${id}:sh`);
  view.el.remove();
  view.term.dispose();
  if (view.extra) view.extra.term.dispose();

  addRecent(tab);
  const index = S.tabs.indexOf(tab);
  S.tabs.splice(index, 1);
  setMru(mru.filter((x) => x !== id));
  if (S.split && (S.split.left === id || S.split.right === id)) {
    S.activeId = S.split.left === id ? S.split.right : S.split.left;
    S.split = null;
  } else if (S.activeId === id) {
    const fallback = S.tabs[Math.min(index, S.tabs.length - 1)];
    S.activeId = mru.find((x) => byId(x)) || (fallback ? fallback.id : null);
  }
  layout();
  save();
}

export async function newConversation(id = S.activeId) {
  const view = views.get(id);
  if (!view) return;
  // Empezar otra reinicia la sesión y cortaría lo que sigue en segundo plano: eso solo lo corta cerrar.
  if (bgTasks.count(id)) {
    toast(`«${view.tab.name}» tiene algo trabajando en segundo plano: podrás empezar una conversación nueva cuando termine.`, 8000);
    return;
  }
  const ok = await api.confirm({
    message: `¿Empezar una conversación nueva en «${view.tab.name}»?`,
    detail: `${codexLost(id, 'empiezas otra')}La conversación actual queda guardada: puedes volver a ella con /resume dentro de Claude.`,
    confirmLabel: 'Empezar nueva',
  });
  if (!ok || !views.has(id)) return;
  // Puede haber pasado algo a segundo plano mientras se preguntaba.
  if (bgTasks.count(id)) {
    toast(`«${view.tab.name}» tiene algo trabajando en segundo plano: podrás empezar una conversación nueva cuando termine.`, 8000);
    return;
  }
  await restartSession(view, { prepare: () => { view.mode = 'new'; view.tab.sessionId = null; save(); } });
}

export function startRename(id) {
  const tab = byId(id);
  const node = tab && $(`#tabs .tab[data-id="${id}"]`);
  if (!node || renamingId) return;
  const input = el('input', 'tab-edit');
  input.type = 'text';
  input.value = tab.name;
  input.maxLength = 60;
  input.setAttribute('aria-label', 'Nombre de la pestaña');
  setRenamingId(id);
  $('.tab-main', node).replaceWith(input);
  input.focus();
  input.select();

  let finishedEditing = false;
  const finish = (commit) => {
    if (finishedEditing) return;
    finishedEditing = true;
    const value = input.value.trim();
    if (commit && value) tab.name = value;
    setRenamingId(null);
    renderAll();
    save();
    focusTerminal();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') finish(true);
    else if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
}

export function moveTab(id, targetId, before) {
  const from = S.tabs.findIndex((t) => t.id === id);
  if (from < 0 || id === targetId) return;
  const [tab] = S.tabs.splice(from, 1);
  let to = S.tabs.findIndex((t) => t.id === targetId);
  if (to < 0) { S.tabs.splice(from, 0, tab); return; }
  if (!before) to += 1;
  S.tabs.splice(to, 0, tab);
  save();
}
