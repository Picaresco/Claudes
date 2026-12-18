// Cerrar la app sin dejar nada a medias, y qué se cierra si se cae la interfaz. Lo usa main.js.
//
// parts() da las piezas al momento: las que aún no se han creado (la app se cierra mientras arranca)
// llegan como null y se saltan, y stopCards puede haber cambiado desde que se creó esto.
// @ts-check

/**
 * Lo que se para; lo que aún no se ha creado llega como null.
 * Cada una, con los métodos que se usan de la pieza de verdad: si una cambia de nombre uno, falla al comprobar tipos.
 * @typedef {object} ShutdownParts
 * @property {Pick<import('electron').App, 'quit'>} app
 * @property {Pick<ReturnType<typeof import('./ptys').createPtys>, 'killAll' | 'closeAll'>} ptys
 * @property {Pick<ReturnType<typeof import('./profiles').createProfiles>, 'cancelAll'> | null} profiles
 * @property {Pick<typeof import('./codex'), 'stopReviews'>} codex
 * @property {Pick<ReturnType<typeof import('./codex-state').createCodexState>, 'stop'>} codexState
 * @property {Pick<ReturnType<typeof import('./codex-update').appCodexUpdate>, 'stop'> | null} codexUpdate
 * @property {Pick<ReturnType<typeof import('./optimize-check').createChecker>, 'stop'> | null} optimizeChecker
 * @property {Pick<ReturnType<typeof import('./optimize-prep').createPreparer>, 'stop'> | null} optimizePrep
 * @property {Pick<ReturnType<typeof import('./optimize-guard').createGuardServer>, 'stop'> | null} optimizeGuard
 * @property {Pick<ReturnType<typeof import('./ideas').createIdeas>, 'stop'> | null} ideas
 * @property {() => void} stopCards
 * @property {Pick<ReturnType<typeof import('./narrator').createNarrator>, 'stop'> | null} narrator
 * @property {Pick<ReturnType<typeof import('./workflow').createWorkflow>, 'stop' | 'closeAll'> | null} workflow
 * @property {Pick<InstanceType<typeof import('./hooks').HookServer>, 'stop'> | null} hookServer
 * @property {Pick<InstanceType<typeof import('./limits').Limits>, 'stop'> | null} limits
 * @property {Pick<InstanceType<typeof import('./system-usage').SystemUsage>, 'stop'> | null} systemUsage
 * @property {Pick<InstanceType<typeof import('./updater').Updater>, 'installOnQuit'> | null} updater
 * @property {Pick<InstanceType<typeof import('./store').Store>, 'set' | 'flush'> | null} store
 */

// Se ha cerrado la última ventana: se para todo lo que trabaja en segundo plano, se deja lista la
// versión nueva para instalarla si la hay, se guarda el estado y se sale.
/** @param {() => ShutdownParts} parts */
function quitApp(parts) {
  const p = parts();
  p.ptys.killAll();
  if (p.profiles) p.profiles.cancelAll(); // no queda abierta la ventana de Claude Code de un inicio de sesión
  p.codex.stopReviews(); // una revisión de Codex en marcha no sigue tras cerrar
  p.codexState.stop();
  if (p.codexUpdate) p.codexUpdate.stop();
  if (p.optimizeChecker) p.optimizeChecker.stop(); // una pregunta a Haiku en marcha no sigue tras cerrar
  if (p.optimizePrep) p.optimizePrep.stop(); // ni la preparación de una mejora (la oferta lista se conserva)
  if (p.optimizeGuard) p.optimizeGuard.stop();
  if (p.ideas) p.ideas.stop(); // ni la de las ideas
  p.stopCards(); // ni las de las fichas del contexto
  if (p.narrator) p.narrator.stop();
  if (p.workflow) p.workflow.stop(); // un mapa a medias no sigue tras cerrar
  if (p.hookServer) p.hookServer.stop();
  if (p.limits) p.limits.stop();
  if (p.systemUsage) p.systemUsage.stop();
  // Con una versión nueva lista, se instala ahora que la app se cierra.
  const attempt = p.updater ? p.updater.installOnQuit() : null;
  if (attempt && p.store) p.store.set('updateAttempt', attempt);
  if (p.store) p.store.flush();
  p.app.quit();
}

// La interfaz se ha caído: las sesiones se cierran (se retoman al recargarla). → lo que devuelva
// ptys.closeAll(), que window.js espera antes de recargar.
/** @param {() => Pick<ShutdownParts, 'workflow' | 'profiles' | 'ptys'>} parts */
function afterCrash(parts) {
  const { workflow, profiles, ptys } = parts();
  if (workflow) workflow.closeAll(); // los mapas que tenía abiertos ya no lo están
  if (profiles) profiles.cancelAll(); // la interfaz nueva no sabría qué inicio de sesión era suyo
  return ptys.closeAll();
}

module.exports = { quitApp, afterCrash };
