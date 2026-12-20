// ── «Deshacer la última mejora» de «Optimiza» ─────────────────────
// Optimiza ya no prepara mejoras (se quitó el 2026-12-19). Queda, en la rueda de opciones, deshacer
// la que se aplicó antes en el proyecto de la pestaña, si la hay (src/main/optimize-undo.js).
import { $, api } from './dom.js';
import { renderToolbar } from './render.js';
import { S, views, toast, optimizeHints } from './state.js';

// «Deshacer la última mejora» (la rueda de opciones), con confirmación.
export async function undoLast() {
  const view = views.get(S.activeId);
  const hint = view ? optimizeHints.get(view.tab.id) : null;
  if (!view || !hint || !hint.undo) return;
  const choice = await api.choose({
    message: `Deshacer la mejora de «${view.tab.name}»`,
    detail: `${hint.undo.reason}.\n\nLos archivos vuelven a como estaban antes de la mejora, con un commit nuevo que la deshace (el historial se conserva). Lo que hayas cambiado después se queda; si choca con la mejora, no se toca nada y te lo dice.`,
    buttons: ['Deshacer', 'Cancelar'],
  });
  if (choice !== 0) return;
  const result = await api.optimizeUndo(view.tab.id);
  toast(result && result.ok ? `Mejora deshecha en «${view.tab.name}».` : (result && result.reason) || 'No se ha podido deshacer la mejora.', 12000);
  setOptimizeHint(view.tab.id, await api.optimizeHint(view.tab.id));
}

// Lo que dice el proceso principal del proyecto de una pestaña: { undo }.
export function setOptimizeHint(tabId, hint) {
  if (!hint || typeof hint !== 'object') return;
  optimizeHints.set(tabId, hint);
  if (tabId === S.activeId) renderToolbar();
}

// La fila de la rueda (y su sección), si el proyecto de la pestaña tiene una mejora que deshacer (render.js).
export function paintOptimize(tab) {
  const hint = (tab && optimizeHints.get(tab.id)) || {};
  const undo = $('#optimize-undo-btn');
  undo.hidden = !(tab && tab.cwd && hint.undo);
  // La sección «Este proyecto» solo tiene esta fila: sin ella, tampoco sale su título.
  $('#project-label').hidden = undo.hidden;
  $('#project-sep').hidden = undo.hidden;
  if (hint.undo) undo.querySelector('.opt-desc').textContent = hint.undo.reason;
}
