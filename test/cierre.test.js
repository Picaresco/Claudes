// «Guardar estado y cerrar»: cuándo se da por guardado el resumen de una sesión
// (src/renderer/ui/closing.js), qué se pregunta si alguna no puede, y la ventana (window.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { fakeWindow, settle } = require('./fake-window');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'closing.js')).href);

// Una petición con un reloj a mano: tick(ms) hace pasar el tiempo.
function scene(askSummary, options = {}) {
  const done = [];
  let now = 0;
  let timers = [];
  const closing = askSummary({
    ...options,
    interrupt: () => done.push('esc'),
    paste: () => done.push('pega'),
    enter: () => done.push('intro'),
    after: (ms, fn) => { const timer = { at: now + ms, fn }; timers.push(timer); return () => { timers = timers.filter((t) => t !== timer); }; },
  });
  const tick = (ms) => {
    now += ms;
    for (const timer of timers.filter((t) => t.at <= now).sort((a, b) => a.at - b.at)) { timers = timers.filter((t) => t !== timer); timer.fn(); }
  };
  return { closing, done, tick, pending: () => timers.length };
}
const hook = (event, extra = {}) => ({ event, ...extra });
const request = () => hook('UserPromptSubmit', { wrapUp: true }); // la petición del resumen (hooks.js la reconoce)

test('el resumen está guardado cuando Claude termina de responder a la petición, y no antes', async () => {
  const { askSummary } = await load();
  const { closing, done, tick, pending } = scene(askSummary);
  assert.deepEqual(done, ['esc']);
  closing.event(hook('Stop')); // el final de lo que estaba haciendo
  tick(1500);
  closing.event(hook('UserPromptSubmit')); // algo que el usuario tenía en cola: aún no se ha pulsado Intro
  closing.event(hook('Stop'));
  assert.equal(closing.result, null);
  tick(400);
  assert.deepEqual(done, ['esc', 'pega', 'intro']);
  closing.event(hook('UserPromptSubmit', { agentReport: true })); // el informe de un agente no es la petición
  closing.event(hook('Stop'));
  assert.equal(closing.result, null);
  closing.event(request());
  closing.event(hook('PostToolUse'));
  assert.equal(closing.result, null);
  closing.event(hook('Stop'));
  assert.equal(await closing.promise, 'saved');
  assert.equal(pending(), 0);
  closing.finish('failed');
  assert.equal(closing.result, 'saved'); // lo primero es lo que vale
});

test('solo cuenta la respuesta a la petición, no a otro mensaje que llegue antes', async () => {
  const { askSummary } = await load();
  const { WRAPUP_PROMPT } = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'constants.js')).href);
  assert.ok(WRAPUP_PROMPT.startsWith(require('../src/main/review').WRAPUP_START)); // por lo que la reconoce hooks.js
  const { closing, tick } = scene(askSummary);
  tick(1900); // ya se ha pulsado Intro, pero Claude atiende antes lo que el usuario tenía en cola
  for (const other of [{ request: 'y arregla también el menú', wrapUp: false }, {}]) {
    closing.event(hook('UserPromptSubmit', other));
    closing.event(hook('Stop'));
    assert.equal(closing.result, null);
  }
  closing.event(request());
  closing.event(hook('Stop'));
  assert.equal(await closing.promise, 'saved');
});

test('si no llega ningún aviso, la sesión sigue como estaba', async () => {
  const { askSummary, statusBefore } = await load();
  // Trabajando o esperándote, igual. Con Codex: si opinaba, Claude sigue; si revisaba, ya había acabado.
  assert.deepEqual(['working', 'needs', 'consulting', 'planreview', 'reviewing', 'idle'].map(statusBefore), ['working', 'needs', 'working', 'working', 'idle', 'idle']);
  const { closing, tick } = scene(askSummary, { status: 'needs' });
  tick(1900 + 15000);
  assert.deepEqual([await closing.promise, closing.why, closing.status], ['failed', 'unread', 'needs']);
  const status = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'status.js'), 'utf8');
  assert.match(status, /status: view\.closing \? view\.closing\.status : before,/); // al reintentarlo, como iba
  // Si solo espera a Codex, el turno ya había acabado. Y si al final no se cierra, sigue esperándolo.
  assert.match(status, /const before = codexWait\.waits\(view\.tab\.id\) \? 'idle' : statusBefore\(view\.status\);/);
  assert.match(status, /export function cancelWrapUp[^}]*\}?[^}]*\n {2}settle\(view\);\n\}/);
  assert.match(status, /interrupt: \(\) => \{[^}]*ptyWrite\([^}]*api\.maybeInterrupted\(view\.tab\.id\)/); // y se mira si el Esc lo ha parado
});

test('si Claude se cierra antes de acabar el resumen, se pregunta, y no se ofrece repetirlo si no se puede', async () => {
  const { failedQuestion } = await load();
  const gone = failedQuestion([{ name: 'Web', why: 'gone' }]);
  assert.match(gone.detail, /Claude se ha cerrado/);
  assert.deepEqual([gone.buttons, gone.answers], [['Cerrar sin el resumen', 'No cerrar'], ['close', 'cancel']]);
  // Con otra que sí puede, sí.
  const both = failedQuestion([{ name: 'Web', why: 'gone' }, { name: 'Api', why: 'error' }]);
  assert.deepEqual([both.buttons.length, both.answers], [3, ['retry', 'close', 'cancel']]);
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'ui', file), 'utf8');
  assert.match(read('session-events.js'), /view\.closing\.finish\('failed', 'gone'\)/);
  assert.match(read('status.js'), /if \(!view\.started\) return Promise\.resolve\('gone'\);/); // la que ya estaba cerrada no pregunta
});

test('si ClaudHome le pide algo más a Claude al pararse, todavía no ha terminado', async () => {
  const { askSummary } = await load();
  for (const extra of [{ superAsk: true }, { testsAsk: true }]) {
    const { closing, tick } = scene(askSummary);
    tick(1900);
    closing.event(request());
    closing.event(hook('Stop', extra));
    assert.equal(closing.result, null);
    closing.event(hook('Stop'));
    assert.equal(await closing.promise, 'saved');
  }
});

test('un error de Claude, una petición que no le llega y una espera agotada son fallos, cada uno con su motivo', async () => {
  const { askSummary } = await load();
  const error = scene(askSummary);
  error.closing.event(hook('StopFailure')); // de lo de antes: no cuenta
  error.tick(1900);
  error.closing.event(request());
  error.closing.event(hook('StopFailure'));
  assert.deepEqual([await error.closing.promise, error.closing.why, error.closing.status], ['failed', 'error', 'failed']);

  const unread = scene(askSummary);
  unread.tick(1900);
  unread.tick(14999);
  assert.equal(unread.closing.result, null);
  unread.tick(1);
  assert.deepEqual([await unread.closing.promise, unread.closing.why], ['failed', 'unread']);

  const slow = scene(askSummary);
  slow.tick(1900);
  slow.closing.event(request());
  slow.tick(60000);
  assert.equal(slow.closing.result, null);
  slow.tick(120000);
  assert.deepEqual([await slow.closing.promise, slow.closing.why, slow.closing.status], ['failed', 'slow', 'working']);
});

test('al volver a intentarlo, lo que llegue tarde del intento anterior no cuenta', async () => {
  const { askSummary } = await load();
  const again = scene(askSummary);
  again.closing.event(hook('PostToolUse'));
  again.closing.event(hook('Stop')); // el resumen del primer intento, que tardaba
  again.tick(1900);
  again.closing.event(hook('StopFailure'));
  assert.equal(again.closing.result, null);
  again.closing.event(request());
  again.closing.event(hook('Stop'));
  assert.equal(await again.closing.promise, 'saved');
});

test('mientras tanto se lleva la cuenta de cómo está la sesión, por si al final no se cierra', async () => {
  const { statusAfter } = await load();
  assert.equal(statusAfter(hook('UserPromptSubmit')), 'working');
  assert.equal(statusAfter(hook('PreToolUse')), 'working');
  assert.equal(statusAfter(hook('PermissionRequest')), 'needs');
  assert.equal(statusAfter(hook('Notification', { notificationType: 'permission_prompt' })), 'needs');
  assert.equal(statusAfter(hook('Notification', { notificationType: 'otra' })), null);
  assert.equal(statusAfter(hook('Stop')), 'idle');
  assert.equal(statusAfter(hook('Stop', { superAsk: true })), 'working');
  assert.equal(statusAfter(hook('StopFailure')), 'failed');
  assert.equal(statusAfter(hook('SessionStart')), null);
});

test('si alguna no puede, se pregunta una sola vez por todas, y solo se repiten esas', async () => {
  const { saveAll } = await load();
  const results = { a: ['saved'], b: ['failed', 'failed', 'saved'], c: ['failed', 'saved'], d: ['forced'], e: ['gone'] };
  const asked = [];
  const started = [];
  const start = async (view) => { started.push(view); return results[view].shift(); };
  const decision = await saveAll(['a', 'b', 'c', 'd', 'e'], { start, ask: async (failed) => { asked.push(failed); return 'retry'; } });
  assert.equal(decision, 'close');
  assert.deepEqual(asked, [['b', 'c'], ['b']]);
  assert.deepEqual(started, ['a', 'b', 'c', 'd', 'e', 'b', 'c', 'b']);
  // Las demás respuestas se devuelven tal cual, sin más intentos.
  for (const answer of ['close', 'cancel']) {
    let times = 0;
    assert.equal(await saveAll(['x'], { start: async () => { times += 1; return 'failed'; }, ask: async () => answer }), answer);
    assert.equal(times, 1);
  }
  // Si todas guardan (o no hay ninguna), no se pregunta nada.
  const never = async () => assert.fail('no hay nada que preguntar');
  assert.equal(await saveAll(['a'], { start: async () => 'saved', ask: never }), 'close');
  assert.equal(await saveAll([], { start: never, ask: never }), 'close');
});

test('la pregunta dice qué ha pasado y que la conversación está guardada', async () => {
  const { failedQuestion } = await load();
  const one = failedQuestion([{ name: 'Web', why: 'error' }]);
  assert.match(one.message, /«Web»/);
  assert.match(one.detail, /error/);
  assert.match(one.detail, /conversación.*guardada/);
  assert.deepEqual(one.buttons, ['Volver a intentarlo', 'Cerrar sin el resumen', 'No cerrar']);
  assert.deepEqual(one.answers, ['retry', 'close', 'cancel']);
  assert.match(failedQuestion([{ name: 'Web', why: 'unread' }]).detail, /pregunta/);
  assert.match(failedQuestion([{ name: 'Web', why: 'slow' }]).detail, /3 minutos/);
  const two = failedQuestion([{ name: 'Web', why: 'slow' }, { name: 'Api', why: 'error' }]);
  assert.match(two.message, /2 sesiones/);
  assert.match(two.detail, /«Web».*3 minutos[\s\S]*«Api».*error/);
});

test('las acciones de cerrar usan esa lógica', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');
  const tabs = read('renderer/ui/tabs.js');
  assert.equal((tabs.match(/saveAll\(/g) || []).length, 2); // una pestaña y toda la app
  assert.match(tabs, /api\.closeCancelled\(\)/);
  assert.match(read('renderer/renderer.js'), /api\.onWrapUpAll\(closeAll\)/);
  assert.match(read('renderer/ui/session-events.js'), /view\.closing\.event\(ev\)/);
  // Al cerrar no se piden las pruebas, la pasada de SuperPowers ni la revisión de Codex.
  const main = read('main/main.js');
  assert.match(main, /if \(event\.event === 'Stop' && !isClosing\(tabId\)\) \{/);
  assert.match(main, /if \(eventName === 'Stop'\) \{\s+if \(isClosing\(tabId\)\) return null;/);
});

// ── La ventana ──
test('mientras se guarda el estado, volver a cerrar ofrece no esperar y no empieza otro cierre', async () => {
  const { wm, state } = fakeWindow();
  wm.setBusy(2);
  state.answers = [0];
  wm.close();
  await settle();
  assert.deepEqual(state.sent, [['app:wrapup']]);
  // Otra vez la X: seguir esperando.
  state.answers = [1];
  wm.close();
  await settle();
  assert.deepEqual(state.questions[1].buttons, ['Cerrar ya', 'Seguir esperando']);
  assert.equal(state.questions[1].cancelId, 1);
  assert.deepEqual(state.sent, [['app:wrapup']]);
  assert.deepEqual([state.closed, state.cancelled], [0, 0]);
  // Y otra: cerrar ya.
  state.answers = [0];
  wm.close();
  await settle();
  assert.equal(state.closed, 1);
});

test('si al final no se cierra, se olvida el reinicio pendiente y se puede volver a cerrar', async () => {
  const { wm, state } = fakeWindow();
  wm.setBusy(1);
  state.answers = [0];
  wm.close();
  await settle();
  wm.closeCancelled();
  assert.equal(state.cancelled, 1);
  assert.equal(state.closed, 0);
  state.answers = [2];
  wm.close();
  await settle();
  assert.deepEqual(state.questions[1].buttons, ['Guardar estado y cerrar', 'Cerrar ya', 'Cancelar']);
  assert.equal(state.cancelled, 2);
  wm.closeNow();
  assert.equal(state.closed, 1);
});
