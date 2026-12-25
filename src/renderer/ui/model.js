// ── Modelo, esfuerzo y autocompactar de una pestaña ──────────────
// Se eligen en la tarjeta del proyecto (el «⋯» de la pestaña o el botón derecho sobre ella, ui/tabcard.js); la barra
// inferior solo enseña el modelo y el esfuerzo de la pestaña activa.
// Sin la casilla, el modelo y el esfuerzo solo cambian esa pestaña: ClaudHome reinicia su sesión
// con --model y --effort y retoma la misma conversación (y lo recuerda para las próximas veces).
// Con la casilla, además se guardan como predeterminados de Claude Code para las sesiones nuevas
// (~/.claude/settings.json, como hace /model), y la pestaña sigue ese predeterminado.
// El autocompactar («Automático» de serie: lo decide Claude Code) también se aplica al arrancar
// Claude: va en el mismo reinicio.
// Si Claude está trabajando, se aplica cuando termine.
import { AT_WORK, EFFORT_LEVELS } from './constants.js';
import { setModelList, modelName, followFamilies, modelsNoticeText } from './families.js';
import { api } from './dom.js';
import { codexWait } from './session-events.js';
import { bgTasks } from './background.js';
import { restartSession } from './sessions.js';
import { S, views, byId, save, toast } from './state.js';

export const BUSY = [...AT_WORK, 'starting'];
// ¿Cortaría algo reiniciar su sesión? También lo que Codex tenga a medias para ella y lo que siga en
// segundo plano (una orden que se corta al reiniciar).
export const isBusy = (view) => BUSY.includes(view.status) || Boolean(view.closing) || codexWait.pending(view.tab.id) || bgTasks.count(view.tab.id) > 0;
// Cuándo se aplicará un cambio que tiene que esperar.
export const whenFree = (view) => (codexWait.pending(view.tab.id) ? 'cuando Codex conteste y Claude termine'
  : bgTasks.count(view.tab.id) && !BUSY.includes(view.status) ? 'cuando termine lo que sigue en segundo plano' : 'cuando Claude termine lo que está haciendo');
export const DEFAULT_COMPACT = null; // «Automático», el de todos los proyectos (src/main/project-card.js)

// Los modelos de Codex de ahora ({ review, map }), para el indicador de la barra de arriba (codex.js).
let codexPicks = null;
const codexListeners = [];
export const codexModels = () => codexPicks;
export const onCodexModels = (fn) => { codexListeners.push(fn); };

// Lo que dice el proceso principal de los modelos (al abrir la ventana y cada vez que lo comprueba).
function applyModels(snap) {
  if (!snap || typeof snap !== 'object') return;
  setModelList(snap.claude);
  codexPicks = snap.codex && typeof snap.codex === 'object' ? snap.codex : codexPicks;
  for (const fn of codexListeners) fn();
  // Solo con lo que ha dicho Claude Code: con la lista de siempre no se sabe a qué modelo lleva cada familia.
  if (snap.claudeKnown === true && followFamilies(S.tabs)) save();
  const news = Array.isArray(snap.news) ? snap.news.filter((text) => typeof text === 'string' && text) : [];
  if (!news.length) return;
  toast(modelsNoticeText(news), 14000); // con el de «Codex se ha actualizado» delante, si acaba de salir
  api.modelsSeen();
}
export function wireModels() {
  api.onModelsUpdate(applyModels);
  api.modelsGet().then(applyModels).catch(() => { /* se sigue con los de siempre */ });
}
const effortName = (level) => (EFFORT_LEVELS.find((e) => e.level === level) || { label: level }).label;
// ¿La pestaña sigue el predeterminado que se guardó desde la tarjeta? (la casilla, marcada)
export const followsDefault = (tab) => Boolean(tab && tab.modelDefault && !tab.model && !tab.effort);
export const compactOf = (tab) => (tab && Number.isFinite(tab.compact) ? tab.compact : DEFAULT_COMPACT);
const compactText = (pct) => (pct === null ? 'autocompactar automático' : `autocompactar al ${pct} %`);

// Reinicia la sesión de la pestaña con lo elegido (retoma su conversación).
function restartWith(view) {
  view.pendingModel = false;
  restartSession(view);
}

// Al terminar el turno (session-events.js): si había un cambio esperando, se aplica ahora.
export function applyPendingModel(view) {
  if (view && view.pendingModel && view.started && !isBusy(view) && views.has(view.tab.id)) restartWith(view);
}

// Aplica a la pestaña lo elegido en su tarjeta. `picked`: { model, effort, saveDefault, compact };
// `changed`: { model, compact } (qué ha cambiado de verdad). Un solo reinicio para todo.
export async function applyTabChoices(tabId, picked, changed) {
  const tab = byId(tabId);
  const view = views.get(tabId);
  if (!tab || !view) return;
  const what = [];
  if (changed.model) {
    if (picked.saveDefault) {
      const res = await api.modelSaveDefault({ model: picked.model, effort: picked.effort });
      if (!res || !res.ok) { toast(`No se ha podido guardar como predeterminado: ${(res && res.error) || 'error desconocido'}.`); return; }
      // La pestaña sigue el predeterminado (ya es lo elegido), y la casilla se queda marcada.
      tab.model = null;
      tab.effort = null;
      tab.modelDefault = true;
    } else {
      tab.model = picked.model;
      tab.effort = picked.effort;
      tab.modelDefault = false;
    }
    what.push(`${modelName(picked.model)} con esfuerzo ${effortName(picked.effort)}`);
  }
  if (changed.compact) {
    tab.compact = Number.isFinite(picked.compact) ? picked.compact : null;
    what.push(compactText(tab.compact));
  }
  save();
  if (!what.length) return;
  const text = what.join(' y ');
  if (!view.started || view.exited) { toast(`«${tab.name}» usará ${text} al abrirse.`); return; }
  if (isBusy(view)) {
    view.pendingModel = true;
    toast(`«${tab.name}» pasará a ${text} ${whenFree(view)}.`);
    return;
  }
  toast(`«${tab.name}» pasa a ${text}: se reinicia y sigue con la misma conversación.${changed.model && picked.saveDefault ? ' El modelo también queda como predeterminado para las sesiones nuevas.' : ''}`);
  restartWith(view);
}
