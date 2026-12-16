// Lo que decide ClaudHome cuando Claude va a terminar (hook Stop), en este orden:
// 1. Con SuperPowers, la pasada final (una vez por turno, si cambió algo; superpowers.js). En ella
//    pasa las pruebas, así que el recordatorio de pruebas llega después solo si no lo hizo.
// 2. Las pruebas (testcheck.js): que las pase si cambió código sin pasarlas, o que no termine sin
//    más si han fallado. Tras la pasada, solo si después volvió a cambiar código o pruebas.
// 3. Lo que dice de las pruebas, contrastado con lo visto (claims.js): si las da por buenas y
//    fallaron, se le retiene una vez; si no cuadra de otra forma, solo un aviso en el panel.
// 4. Si nada de eso le retiene, la revisión de Codex (review.js), con Claude ya parado.
// Lo decidido se anota en el propio aviso (event), que siguen la interfaz y el panel «Actividad».
// Y cada tarea que ha cambiado algo se mide al terminar de verdad, con o sin SuperPowers
// (power-stats.js): si Codex va a revisar, al saber lo que dice (reviewResult).
//
// parts(): { superpowers, testcheck, claims, review, ideas, powerStats } de ahora (main.js los crea
// después de este módulo); tabs: la tabla de pestañas.

// Lo que dice la revisión de Codex cuando ya no hay nada más (si encuentra algo, o se le pide a
// Claude quitar una clave, «secret-ask», Claude sigue).
const REVIEW_FINAL = new Set(['clean', 'nothing', 'skipped', 'secret', 'error', 'aborted', 'blocked']);

function createStopFlow({ tabs, parts }) {
  // Una tarea que ha cambiado algo termina: se mide. early: lo pide el final de la revisión de Codex.
  function measureTurn(tabId, early = false) {
    const { superpowers, testcheck, powerStats } = parts();
    if (!superpowers || !powerStats || !testcheck) return;
    const ended = superpowers.turnEnded(tabId, testcheck.verdict(tabId), { early, ran: testcheck.facts(tabId).ran });
    const folder = (tabs.get(tabId) || {}).folder;
    if (ended && folder) powerStats.record(folder, ended);
  }

  // El aviso Stop de una pestaña (que no se esté cerrando): anota en event lo que se le pide.
  function atStop(tabId, event) {
    const { superpowers, testcheck, claims, review, ideas } = parts();
    event.superAsk = superpowers.willAsk(tabId);
    // Tras la pasada final (que ya pide las pruebas), no se le vuelve a pedir pasarlas… salvo que
    // después haya cambiado código o pruebas: eso último no lo ha comprobado nadie, y se le recuerda
    // una vez. Que fallen se le dice siempre, como sin SuperPowers.
    const passed = Boolean((tabs.get(tabId) || {}).superAsked);
    event.testsAsk = !event.superAsk && testcheck.willAsk(tabId, { run: !passed || superpowers.editedAfterPass(tabId) });
    event.testFacts = testcheck.facts(tabId); // también para el panel (el contraste a fondo de SuperPowers)
    const said = event.superAsk || event.testsAsk ? null : claims.atStop(tabId, event.narr && event.narr.last, event.testFacts);
    event.claimAsk = Boolean(said && said.ask);
    event.claimWarn = said && said.warn ? said.warn : null;
    const held = event.superAsk || event.testsAsk || event.claimAsk; // ClaudHome le pide algo más: sigue
    // Codex revisa con Claude parado: lo que se comprueba antes de enviarlo es lo que ve (review.js).
    event.reviewing = !held && review.willReview(tabId, event);
    event.testsFailing = held ? null : testcheck.failing(tabId);
    if (held) return event;
    // El resumen de la pasada (panel «Actividad»): cuando ya no queda nada que pedirle.
    const verdict = testcheck.verdict(tabId);
    if (!event.reviewing) measureTurn(tabId);
    const pass = superpowers.summary(tabId, { tests: verdict, codex: event.reviewing, facts: testcheck.facts(tabId) });
    if (pass) {
      event.superPass = pass;
      if (ideas) ideas.turnDone(tabId, (tabs.get(tabId) || {}).spRequest || '');
    }
    return event;
  }

  // Un resultado de la revisión de Codex (el mismo que recibe la interfaz): lo que encuentra en las
  // tareas con SuperPowers cuenta para medir lo que aporta (sin contar dos veces lo que repite la
  // segunda ronda: superpowers.codexFound); y si no encuentra nada (o no revisa), la tarea termina
  // ahí y se mide.
  function reviewResult(tabId, result) {
    if (!result || typeof result.state !== 'string') return;
    const { superpowers, powerStats } = parts();
    const tab = tabs.get(tabId);
    if (!tab) return;
    if (result.state === 'found' && tab.superpowers && powerStats && superpowers) powerStats.codexFound(tab.folder, superpowers.codexFound(tabId, result.count, result.ids));
    if (REVIEW_FINAL.has(result.state) && !(result.state === 'blocked' && result.op !== 'review')) measureTurn(tabId, true);
  }

  return { atStop, reviewResult, measureTurn };
}

module.exports = { createStopFlow, REVIEW_FINAL };
