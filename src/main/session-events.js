// Lo que pasa con varias piezas a la vez cuando ocurre algo en una sesión, fuera de los avisos de
// Claude Code (esos los reparte hook-routes.js): su proceso sale, sus órdenes de terminal cambian
// archivos o llega el resultado de una revisión de Codex. Lo crea main.js.
//
// parts() da las piezas al momento: algunas se crean después de arrancar (el panel «Actividad», el plan…),
// y no se leen hasta que hacen falta.
// @ts-check

// Lo que se envía a la interfaz desde los procesos de terminal (ptys.js). Si el proceso de Claude de
// una pestaña termina sin avisar de que paraba, el panel «Actividad» deja de decir que está trabajando,
// el tiempo de su punto del plan deja de correr (si el turno seguía abierto, quedó a medias), ya no
// trabaja (no se crea un git local ni se deshace una mejora con Claude trabajando), no tiene una orden en marcha y no hay que guardar la foto de su carpeta.
// parts() → { narrator, planTracker, autoBackground, shellChanges } · turnsOpen: pestañas con un turno abierto.
/**
 * @param {object} o
 * @param {(channel: string, ...args: any[]) => void} o.send
 * @param {Set<string>} o.turnsOpen
 * @param {() => { narrator?: Pick<ReturnType<typeof import('./narrator').createNarrator>, 'exited'> | null, planTracker?: Pick<ReturnType<typeof import('./plan').createPlanTracker>, 'exited'> | null,
 *   autoBackground: Pick<ReturnType<typeof import('./auto-background').createAutoBackground>, 'forget'>, shellChanges?: Pick<ReturnType<typeof import('./shell-changes').createShellChanges>, 'forget'> | null }} o.parts
 */
function ptyEvents({ send, turnsOpen, parts }) {
  return (channel, ...args) => {
    const { narrator, planTracker, autoBackground, shellChanges } = parts();
    if (channel === 'pty:exit' && narrator && typeof args[0] === 'string' && !args[0].includes(':')) {
      narrator.exited(args[0]);
      if (planTracker) planTracker.exited(args[0], turnsOpen.has(args[0]));
      turnsOpen.delete(args[0]);
      autoBackground.forget(args[0]);
      if (shellChanges) shellChanges.forget(args[0]);
    }
    send(channel, ...args);
  };
}

// Con SuperPowers, lo que cambia una orden de la terminal también cuenta como un cambio del turno
// (shell-changes.js lo encuentra): tiene su pasada final y, si es código, la revisión de Codex (que lo
// trata como una edición). parts() → { superpowers, review, testcheck, narrator }.
/**
 * @param {object} o
 * @param {Pick<InstanceType<typeof import('./tabs').Tabs>, 'get'>} o.tabs
 * @param {() => { superpowers: Pick<ReturnType<typeof import('./superpowers').createSuperpowers>, 'shellChanged'>,
 *   review: Pick<ReturnType<typeof import('./review').createReview>, 'toolUsed'>,
 *   testcheck: Pick<ReturnType<typeof import('./testcheck').createTestReminder>, 'toolUsed'>,
 *   narrator: Pick<ReturnType<typeof import('./narrator').createNarrator>, 'shellChanged'> | null }} o.parts
 */
function shellFound({ tabs, parts }) {
  return (tabId, files, diffs, { tests = false } = {}) => {
    const { superpowers, review, testcheck, narrator } = parts();
    const mine = superpowers.shellChanged(tabId, files, diffs); // lo que cuenta: código y lo que se ve
    const folder = (tabs.get(tabId) || {}).folder;
    if (!mine.length || !folder) return;
    for (const { file } of mine) {
      // Codex lo revisa, pero no se da por escrito por Claude: puede haberlo cambiado otro a la vez.
      review.toolUsed(tabId, 'Edit', file, folder, { inferred: true });
      // Para el recordatorio de pruebas es un cambio más, posterior a las que ya se hubieran
      // pasado… salvo que entre esas órdenes fueran unas pruebas: entonces no se sabe si lo cambiado
      // es de antes de pasarlas (un formateador y las pruebas en la misma orden) o lo dejan ellas
      // (lo que construyen), y pedirle pasarlas otra vez sería un aviso de más en cada tarea.
      if (!tests) testcheck.toolUsed(tabId, 'Edit', { file }, { cwd: folder });
    }
    // Y consta entre los archivos cambiados de la tarea (el contraste de lo que dice, panel «Actividad»).
    if (narrator) narrator.shellChanged(tabId, mine);
  };
}

// Lo que el revisor (review.js) envía a la interfaz. El resultado también le llega al panel «Actividad»
// (si no hay nada, la tarea termina ahí), en orden con los avisos de los hooks, que el panel también
// procesa con setImmediate; y a stop-flow.js, para medir lo que aporta SuperPowers.
// parts() → { narrator, stopFlow }.
/**
 * @param {object} o
 * @param {(channel: string, ...args: any[]) => void} o.send
 * @param {() => { narrator: Pick<ReturnType<typeof import('./narrator').createNarrator>, 'review'> | null,
 *   stopFlow: Pick<ReturnType<typeof import('./stop-flow').createStopFlow>, 'reviewResult'> }} o.parts
 */
function reviewEvents({ send, parts }) {
  return (channel, ...args) => {
    const { narrator, stopFlow } = parts();
    if (channel === 'review:result' && narrator) setImmediate(() => narrator.review(args[0], args[1]));
    if (channel === 'review:result') stopFlow.reviewResult(args[0], args[1]);
    send(channel, ...args);
  };
}

module.exports = { ptyEvents, shellFound, reviewEvents };
