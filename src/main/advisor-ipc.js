// Canales de Codex y SuperPowers: cómo está Codex, el interruptor «Codex asesora», «Crear git aquí»,
// las ideas para el proyecto y lo que ha aportado SuperPowers. (El escudo, con su comprobación de la
// ventana, está en ipc.js y guard-ipc.js.) Los registra ipc.js.
// @ts-check

/**
 * Lo que usan estos canales de cada pieza (solo esos métodos: uno mal escrito falla al comprobar tipos).
 * @typedef {object} AdvisorDeps
 * @property {{ ipcMain: import('electron').IpcMain }} electron
 * @property {Pick<typeof import('./codex'), 'configPath'>} codex
 * @property {Pick<ReturnType<typeof import('./codex-state').createCodexState>, 'status' | 'setEnabled' | 'advisorUsable' | 'state'>} codexState
 * @property {Pick<ReturnType<typeof import('./review').createReview>, 'enabled' | 'MODEL' | 'EFFORT'>} review
 * @property {Pick<ReturnType<typeof import('./ideas').createIdeas>, 'get' | 'act'>} ideas
 * @property {Pick<ReturnType<typeof import('./power-stats').createPowerStats>, 'get'>} powerStats
 * @property {(tabId: string) => Promise<unknown>} gitHere
 * @property {Pick<ReturnType<typeof import('./review-git').createReviewGit>, 'offer' | 'answer'>} reviewGit
 * @property {Pick<InstanceType<typeof import('./tabs').Tabs>, 'get'>} tabs
 * @property {(text: string) => void} appLog
 */

/** @param {AdvisorDeps} deps */
function registerAdvisorIpc({ electron: { ipcMain }, codex, codexState, review, ideas, powerStats, gitHere, reviewGit, tabs, appLog }) {
  // Codex: cómo está (como mucho una comprobación por minuto, salvo que se pida) y el
  // interruptor de imágenes.
  ipcMain.handle('codex:status', (_e, refresh) => codexState.status(refresh));
  ipcMain.handle('codex:setEnabled', (_e, on) => codexState.setEnabled(on));

  // Interruptor «Codex asesora»: apagarlo vale al momento; encenderlo, desde el siguiente turno.
  const reviewInfo = () => ({ enabled: review.enabled, usable: codexState.advisorUsable(), model: review.MODEL, effort: review.EFFORT, sandbox: codexState.state.sandbox !== false, codexConfig: codex.configPath() });
  ipcMain.handle('review:get', () => reviewInfo());
  ipcMain.handle('review:set', (_e, on) => {
    review.enabled = Boolean(on) && codexState.advisorUsable();
    appLog(`revisión de Codex ${review.enabled ? 'activada' : 'desactivada'}`);
    return reviewInfo();
  });

  // SuperPowers: la idea para el proyecto que espera respuesta y lo que decide el usuario (ideas.js).
  ipcMain.handle('ideas:get', (_e, tabId) => ideas.get(String(tabId)));
  ipcMain.handle('ideas:act', (_e, tabId, id, action) => (['try', 'later', 'no'].includes(action) ? ideas.act(String(tabId), String(id), action) : { ok: false }));
  // …y lo que ha aportado en el proyecto de la pestaña (tarjeta del proyecto; power-stats.js).
  ipcMain.handle('superpowers:stats', (_e, tabId) => powerStats.get((tabs.get(String(tabId)) || {}).folder));
  // «Crear git aquí»: git local para que Codex pueda revisar (git-here.js, con git-init.js).
  ipcMain.handle('superpowers:git', (_e, tabId) => gitHere(String(tabId)));
  // «Codex no puede revisar aquí» (review-git.js): ¿se ofrece crear git?, y la respuesta a la tarjeta.
  ipcMain.handle('review:gitOffer', (_e, tabId) => reviewGit.offer(String(tabId)));
  ipcMain.handle('review:gitAnswer', (_e, tabId, choice) => (['crear', 'luego', 'nunca'].includes(choice) ? reviewGit.answer(String(tabId), choice) : { state: 'failed', reason: 'respuesta desconocida', repo: false }));
}

module.exports = { registerAdvisorIpc };
