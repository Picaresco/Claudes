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
  assert.match(main, /if \(event\.event === 'Stop' && !isClosing\(tabId\)\) stopFlow\.atStop\(tabId, event\);/);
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

// ── La salida ordenada: la marca el proceso principal (src/main/ptys.js) ──
// Claude Code solo sale con dos Ctrl+C seguidos. Medido el 2026-12-07 con la 2.1.337: con uno cada
// 0,6 s sale; con uno cada 0,9 s o cada 1,1 s, nunca. Antes las pulsaciones las marcaba un temporizador
// de la ventana, y con la ventana tapada o minimizada Chromium los frena a uno por segundo: Claude
// Code no salía y la app acababa cerrándolo a la fuerza.
const { createPtys, EXIT } = require('../src/main/ptys');

// Un Claude Code de mentira: sale si recibe dos Ctrl+C con menos de `window` ms entre ellos; las
// `eats` primeras pulsaciones no cuentan (la que llega justo al acabar el turno).
function fakeClaude({ window = 80, eats = 0, leaves = true } = {}) {
  const state = { presses: [], other: [], exited: false };
  const pty = {
    spawn() {
      let last = -Infinity;
      let eaten = 0;
      const proc = { pid: 4321, onData() {}, onExit(fn) { proc.exit = fn; }, resize() {}, kill() {},
        write(data) {
          if (data !== '\x03') { state.other.push(data); return; }
          const now = Date.now();
          state.presses.push(now);
          if (eaten < eats) { eaten += 1; return; }
          if (leaves && now - last < window && !state.exited) { state.exited = true; setTimeout(() => proc.exit({ exitCode: 0 }), 15); }
          last = now;
        } };
      return proc;
    },
  };
  return { state, pty };
}
const quietPtys = { send: () => {}, log: () => {}, label: (id) => id };
const size = { cols: 80, rows: 24, cwd: 'C:\\x', env: {} };

test('la salida ordenada pulsa Ctrl+C seguido hasta que Claude Code sale, y no más', async () => {
  const claude = fakeClaude();
  const ptys = createPtys({ pty: claude.pty, ...quietPtys, exit: { gap: 30, presses: 6, wait: 300 } });
  ptys.spawn('t1', 'claude', [], size);
  assert.equal(await ptys.leave('t1'), true);
  assert.equal(claude.state.presses.length, 2); // la que avisa y la que cierra
  assert.ok(claude.state.presses[1] - claude.state.presses[0] < 80);
  assert.equal(ptys.has('t1'), false);
  await new Promise((resolve) => { setTimeout(resolve, 120); });
  assert.equal(claude.state.presses.length, 2); // después de salir no se pulsa nada más
  assert.deepEqual(claude.state.other, []);
});

test('si la primera pulsación no cuenta (llega al acabar el turno), sale con la siguiente pareja', async () => {
  const claude = fakeClaude({ eats: 1 });
  const ptys = createPtys({ pty: claude.pty, ...quietPtys, exit: { gap: 30, presses: 6, wait: 300 } });
  ptys.spawn('t1', 'claude', [], size);
  assert.equal(await ptys.leave('t1'), true);
  assert.equal(claude.state.presses.length, 3);
});

test('si Claude Code no hace caso, se deja de pulsar y se dice que no ha salido; sin proceso, no hay nada que esperar', async () => {
  const claude = fakeClaude({ leaves: false });
  const ptys = createPtys({ pty: claude.pty, ...quietPtys, exit: { gap: 20, presses: 4, wait: 60 } });
  ptys.spawn('t1', 'claude', [], size);
  const t0 = Date.now();
  assert.equal(await ptys.leave('t1'), false);
  assert.equal(claude.state.presses.length, 4);
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(ptys.has('t1'), true); // sigue ahí: quien llama lo termina después
  assert.equal(await ptys.leave('no-existe'), true);
  assert.equal(await ptys.leave(7), true);
});

test('con las pulsaciones demasiado separadas no saldría nunca: el ritmo de verdad va holgado', async () => {
  // Lo que pasaba con la ventana minimizada: una pulsación por segundo contra una ventana de 0,8 s.
  const slow = fakeClaude({ window: 40 });
  const tooSlow = createPtys({ pty: slow.pty, ...quietPtys, exit: { gap: 60, presses: 4, wait: 60 } });
  tooSlow.spawn('t1', 'claude', [], size);
  assert.equal(await tooSlow.leave('t1'), false);
  // El de verdad: bien por debajo de los 0,6 s con los que se midió que sale, y pulsando lo mismo que antes (unos 2,4 s).
  assert.ok(EXIT.gap <= 450, `pulsaciones cada ${EXIT.gap} ms`);
  assert.ok(EXIT.gap >= 150); // sin ametrallar
  assert.ok(EXIT.gap * EXIT.presses >= 2000 && EXIT.gap * EXIT.presses <= 3000);
  assert.ok(EXIT.wait >= 4000); // Claude Code tarda unos 3 s en cerrarse
});

test('la ventana ya no marca el ritmo de las pulsaciones: se lo pide al proceso principal', () => {
  const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
  const status = read('src/renderer/ui/status.js');
  const exit = status.slice(status.indexOf('export async function gracefulExit'));
  assert.ok(exit.length > 50);
  assert.match(exit, /api\.ptyLeave\(/);
  assert.doesNotMatch(exit, /\\x03|sleep\(|setTimeout/); // ni Ctrl+C ni esperas propias
  assert.match(read('src/preload/preload.js'), /ptyLeave: \(id\) => ipcRenderer\.invoke\('pty:leave'/);
  assert.match(read('src/main/ipc.js'), /ipcMain\.handle\('pty:leave'/);
});
