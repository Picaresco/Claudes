// Claude espera a Codex con el turno terminado (src/renderer/ui/codex-wait.js).
// La lógica de la interfaz es un módulo ESM: se carga con import().
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ui = path.join(__dirname, '..', 'src', 'renderer', 'ui');
const load = () => import(pathToFileURL(path.join(ui, 'codex-wait.js')));

const OPINION = { kind: 'advise', what: 'segunda opinión de seguridad', tabId: 't1', background: false, startedAt: 1 };
const IMAGE = { kind: 'draw', what: 'imagen', tabId: 't1', background: false, startedAt: 2 };

async function makeWait() {
  const { createCodexWait, ANSWER_LIMIT } = await load();
  const timers = new Set();
  const over = [];
  const wait = createCodexWait({
    after: (ms, fn) => { const timer = { ms, fn }; timers.add(timer); return () => timers.delete(timer); },
    over: (id) => over.push(id),
  });
  const hook = (event, extra = {}) => wait.hook('t1', { event, ...extra });
  return {
    wait, timers, over, hook, ANSWER_LIMIT,
    // Pasa el tiempo: salta lo que hubiera programado.
    pass: () => { for (const timer of [...timers]) { timers.delete(timer); timer.fn(); } },
    // Los avisos de Claude Code, como llegan a la interfaz.
    message: () => hook('UserPromptSubmit'),
    later: (task) => hook('PostToolUse', { backgroundTask: task }),
    answer: (...tasks) => hook('UserPromptSubmit', { agentReport: true, finishedTasks: tasks }),
    agent: (event = 'PostToolUse') => hook(event, { toolName: 'Read', fromAgent: true }),
  };
}

test('si el turno acaba y Codex sigue con lo que le pidió Claude, la pestaña no está libre', async () => {
  const { wait, over, pass, timers } = await makeWait();
  assert.equal(wait.turnOver('t1'), null); // sin nada de Codex, termina como siempre
  for (const job of [OPINION, IMAGE]) {
    wait.update([job]);
    assert.equal(wait.turnOver('t1'), 'waiting');
    assert.equal(wait.waits('t1'), true);
    assert.equal(wait.turnOver('t2'), null); // las demás pestañas no esperan nada
    assert.equal(wait.waits('t2'), false);
  }
  // Mientras Codex trabaja no hay nada que contar, por mucho que tarde.
  wait.update([IMAGE]);
  assert.equal(timers.size, 0);
  pass();
  assert.deepEqual(over, []);
});

test('no se espera a lo que no ha pedido Claude con una herramienta', async () => {
  const { wait } = await makeWait();
  wait.update([
    { ...OPINION, what: 'revisión del código' }, // al terminar el turno
    { ...OPINION, what: 'crítica de un plan' },
    { ...OPINION, background: true }, // lo pide la app por su cuenta
    { kind: 'map', what: 'mapa', tabId: 't1', background: true, startedAt: 3 },
  ]);
  assert.equal(wait.turnOver('t1'), null);
});

test('lo que contesta en el mismo turno no hace esperar', async () => {
  const { wait, hook } = await makeWait();
  wait.update([OPINION]);
  wait.update([]);
  hook('PostToolUse', { backgroundTask: null });
  assert.equal(wait.turnOver('t1'), null);
});

test('cuando Codex contesta, se deja a Claude un momento para seguir', async () => {
  const { wait, timers, over, pass, later, answer, ANSWER_LIMIT } = await makeWait();
  wait.update([OPINION]);
  later('k1');
  wait.turnOver('t1');
  wait.update([]);
  assert.equal(wait.waits('t1'), true); // la respuesta le llega unos segundos después
  assert.deepEqual([...timers].map(({ ms }) => ms), [ANSWER_LIMIT]);
  assert.ok(ANSWER_LIMIT >= 10000);
  wait.update([]); // otro cambio (p. ej. el uso de Codex) no vuelve a empezar la cuenta
  assert.equal(timers.size, 1);
  assert.equal(answer('k1'), false); // Claude sigue con la respuesta
  assert.equal(wait.waits('t1'), false);
  assert.equal(timers.size, 0);
  pass();
  assert.deepEqual(over, []);
  assert.equal(wait.turnOver('t1'), null); // y, al acabar, termina de verdad
});

test('si la respuesta no llega a Claude, la pestaña no se queda esperando', async () => {
  const { wait, over, pass, later } = await makeWait();
  wait.update([OPINION]);
  later('k1');
  wait.turnOver('t1');
  wait.update([]);
  pass();
  assert.deepEqual(over, ['t1']);
  assert.equal(wait.waits('t1'), false);
  wait.update([]);
  pass();
  assert.deepEqual(over, ['t1']); // una sola vez
  assert.equal(wait.turnOver('t1'), null); // ni se vuelve a esperar
});

test('si Claude para la tarea, ya no se espera su respuesta', async () => {
  const { wait, hook, later } = await makeWait();
  wait.update([OPINION]);
  later('k1');
  wait.turnOver('t1');
  hook('UserPromptSubmit'); // se lo pides
  hook('PostToolUse', { toolName: 'TaskStop', stoppedTask: 'k1' });
  wait.update([]);
  assert.equal(wait.turnOver('t1'), null);
});

test('con varias cosas a la vez, se espera a la última', async () => {
  const { wait, timers, over, pass } = await makeWait();
  wait.update([OPINION, IMAGE]);
  wait.turnOver('t1');
  wait.update([IMAGE]);
  assert.equal(timers.size, 0);
  wait.update([]);
  assert.equal(timers.size, 1);
  wait.update([OPINION]); // otra más, justo entonces (p. ej. la pide un agente)
  assert.equal(timers.size, 0);
  wait.update([]);
  pass();
  assert.deepEqual(over, ['t1']);
});

test('con dos respuestas, el turno de la primera no da la pestaña por libre antes de la segunda', async () => {
  const { wait, timers, over, pass, later, answer } = await makeWait();
  wait.update([OPINION, IMAGE]);
  later('k1');
  later('k2');
  wait.turnOver('t1');
  wait.update([IMAGE]);
  answer('k1');
  wait.update([]); // la segunda acaba mientras Claude responde a la primera
  assert.equal(timers.size, 0); // y Claude puede tardar: no se cuenta hasta que acabe ese turno
  answer('otra'); // el aviso de otra tarea (p. ej. una orden) no es su respuesta
  assert.equal(wait.turnOver('t1'), 'waiting');
  assert.equal(timers.size, 1);
  answer('k2');
  assert.equal(wait.turnOver('t1'), null);
  pass();
  assert.deepEqual(over, []);
});

test('si Codex acaba en pleno turno algo que iba en segundo plano, se espera a que llegue', async () => {
  // También si el turno acaba con la revisión del código y Codex contesta mientras tanto.
  const { wait, over, pass, later } = await makeWait();
  wait.update([OPINION]);
  later('k1');
  wait.update([]);
  assert.equal(wait.turnOver('t2'), null);
  assert.equal(wait.turnOver('t1'), 'waiting');
  pass();
  assert.deepEqual(over, ['t1']);
});

test('si entretanto escribes a Claude, se avisa de que te ha contestado', async () => {
  const { wait, message, hook } = await makeWait();
  message(); // el mensaje que pide la opinión: aún no hay nada de Codex
  wait.update([OPINION]);
  assert.equal(wait.turnOver('t1'), 'waiting'); // Claude solo dice que espera a Codex
  message();
  assert.equal(wait.waits('t1'), false);
  assert.equal(wait.turnOver('t1'), 'answered');
  // Una sola vez: lo siguiente es el informe de un agente, que no es un mensaje tuyo.
  hook('UserPromptSubmit', { agentReport: true });
  assert.equal(wait.turnOver('t1'), 'waiting');
  // Y si Codex acaba antes que Claude, el turno termina como siempre y no queda nada apuntado.
  message();
  wait.update([]);
  assert.equal(wait.turnOver('t1'), null);
  wait.update([OPINION]);
  assert.equal(wait.turnOver('t1'), 'waiting');
});

test('un mensaje tuyo justo cuando llega la respuesta no hace que se pierda', async () => {
  const { wait, timers, message, later } = await makeWait();
  wait.update([OPINION]);
  later('k1');
  wait.turnOver('t1');
  message(); // con Codex aún trabajando…
  wait.update([]); // …que acaba mientras Claude te contesta
  assert.equal(timers.size, 0);
  assert.equal(wait.turnOver('t1'), 'waiting'); // sin avisar aún: la respuesta llega enseguida
  assert.equal(timers.size, 1);
});

test('lo que hace un agente en segundo plano no cambia que Claude espere', async () => {
  const { wait, hook, agent } = await makeWait();
  wait.update([OPINION]);
  assert.equal(agent(), false); // en pleno turno, como siempre
  wait.turnOver('t1');
  for (const event of ['PreToolUse', 'PostToolUse', 'PostToolUseFailure']) assert.equal(agent(event), true);
  assert.equal(hook('Notification', { notificationType: 'idle_prompt' }), false); // este lo mira quien llama
  assert.equal(wait.waits('t1'), true);
  assert.equal(hook('PreToolUse', { toolName: 'Read', fromAgent: false }), false); // Claude sigue
  assert.equal(wait.waits('t1'), false);
});

test('mientras quede algo de Codex, la pestaña está protegida aunque su estado sea otro', async () => {
  const { wait, pass, later, answer } = await makeWait();
  assert.equal(wait.pending('t1'), false);
  wait.update([OPINION]); // trabajando, o recién parado con Esc
  assert.deepEqual([wait.pending('t1'), wait.pending('t2')], [true, false]);
  later('k1');
  wait.update([]); // Codex ha acabado, pero a Claude no le ha llegado
  assert.equal(wait.pending('t1'), true);
  answer('k1');
  assert.equal(wait.pending('t1'), false);
  // También durante la cuenta, y deja de estarlo al acabar (antes de avisar: entonces ya se puede reiniciar).
  wait.update([OPINION]);
  wait.turnOver('t1');
  wait.update([]);
  assert.equal(wait.pending('t1'), true);
  pass();
  assert.equal(wait.pending('t1'), false);
});

test('al avisar de que ya no se espera, la pestaña está libre', async () => {
  const { createCodexWait } = await load();
  let fire = null;
  const seen = [];
  const wait = createCodexWait({ after: (_ms, fn) => { fire = fn; return () => {}; }, over: (id) => seen.push(wait.pending(id)) });
  wait.update([OPINION]);
  wait.hook('t1', { event: 'PostToolUse', backgroundTask: 'k1' });
  wait.turnOver('t1');
  wait.update([]);
  fire();
  assert.deepEqual(seen, [false]);
});

test('si la sesión se cierra o se reinicia, se olvida todo lo suyo', async () => {
  const { wait, timers, over, pass, later, message } = await makeWait();
  wait.update([OPINION]);
  later('k1');
  message();
  wait.update([]);
  wait.turnOver('t1');
  assert.equal(timers.size, 1);
  wait.forget('t1');
  assert.deepEqual([timers.size, wait.waits('t1'), wait.pending('t1')], [0, false, false]);
  pass();
  assert.deepEqual(over, []);
  assert.equal(wait.turnOver('t1'), null); // el primer turno de la sesión nueva acaba sin esperar
  wait.update([OPINION]);
  message();
  wait.forget('t1');
  assert.equal(wait.turnOver('t1'), 'waiting'); // ni se cree que has escrito
});

test('las pestañas usan esa espera al recibir avisos, al acabar el turno y con cada cambio de Codex', () => {
  const read = (file) => fs.readFileSync(path.join(ui, file), 'utf8');
  const events = read('session-events.js');
  // Los avisos, antes de cambiar el estado; y el turno, antes de aplicar un cambio de modelo pendiente.
  assert.match(events, /if \(codexWait\.hook\(tabId, ev\)\) \{\n[^]*?return;\n {2}\}\n {2}switch \(ev\.event\)/);
  assert.match(events, /function finished[^]*?const waits = codexWait\.turnOver\(view\.tab\.id\);\n {2}if \(waits && !failed\) \{[^]*?return '';\n {2}\}\n[^]*?applyPendingModel\(view\)/);
  assert.match(events, /view\.status === 'consulting' && !codexWait\.waits\(tabId\)\) setStatus\(view, 'working'\)/);
  assert.match(read('codex.js'), /codexWait\.update\(codexInfo\.jobs \|\| \[\]\)[^]*?renderStatusbar\(\)/);
});

test('nada reinicia ni cierra sin preguntar una pestaña con algo de Codex, aunque Claude haya dado un error o lo hayas parado', () => {
  const read = (file) => fs.readFileSync(path.join(ui, file), 'utf8');
  const model = read('model.js');
  assert.match(model, /isBusy = \(view\) => BUSY\.includes\(view\.status\) \|\| Boolean\(view\.closing\) \|\| codexWait\.pending\(view\.tab\.id\)/);
  // Lo que esperaba (también al acabar la cuenta, sin otro turno) y lo que se pide ahora.
  assert.match(model, /if \(view && view\.pendingModel && view\.started && !isBusy\(view\) && views\.has\(view\.tab\.id\)\) restartWith\(view\)/);
  assert.match(model, /if \(isBusy\(view\)\) \{\n {4}view\.pendingModel = true;/);
  assert.match(read('superpowers.js'), /if \(isBusy\(view\)\) \{\n {4}view\.pendingModel = true;/);
  assert.match(read('tabcard.js'), /isBusy\(view\) \? `Se aplicará cuando \$\{codexWait\.pending\(card\.id\) \? 'Codex conteste' : 'Claude termine'\}\.`/);
  // Y se dice a qué se espera.
  assert.match(model, /whenFree = \(view\) => \(codexWait\.pending\(view\.tab\.id\) \? 'cuando Codex conteste y Claude termine'\s+: bgTasks\.count\(view\.tab\.id\) && !BUSY\.includes\(view\.status\) \? 'cuando termine lo que sigue en segundo plano' : 'cuando Claude termine lo que está haciendo'\)/);
  // Lo que sigue en segundo plano (una orden pasada con Ctrl+B) tampoco se corta (background.js).
  assert.match(model, /\|\| codexWait\.pending\(view\.tab\.id\) \|\| bgTasks\.count\(view\.tab\.id\) > 0;/);
  for (const file of ['model.js', 'superpowers.js']) assert.ok(read(file).includes('${whenFree(view)}'), file);
  assert.match(read('codex.js'), /\['idle', 'done', 'failed'\]\.includes\(v\.status\) && !isBusy\(v\)/);
  // Arranca ya con lo elegido: no queda un reinicio pendiente para más tarde.
  const sessions = read('sessions.js');
  assert.match(sessions, /async function startClaude[^]*?view\.pendingModel = false;/);
  assert.match(sessions, /export function restartSession[^]*?codexWait\.forget\(id\);[^]*?return restart\(/);
  // Al cerrar la pestaña o la app.
  const tabs = read('tabs.js');
  assert.match(tabs, /const claudeBusy = \(view\) => AT_WORK\.includes\(view\.status\) \|\| codexWait\.pending\(view\.tab\.id\);\s+const working = \(view\) => claudeBusy\(view\) \|\| bgTasks\.count\(view\.tab\.id\) > 0;/);
  // Y una conversación nueva (reinicia la sesión) no se empieza con algo en segundo plano.
  assert.match(tabs, /export async function newConversation[^]*?if \(bgTasks\.count\(id\)\) \{[^]*?return;/);
  assert.equal(tabs.match(/AT_WORK\.includes/g).length, 1);
  assert.equal(tabs.match(/\bworking\(view\)/g).length, 2);
  assert.match(tabs, /function removeTab[^]*?codexWait\.forget\(id\);/);
  for (const what of ['la cierras', 'empiezas otra']) assert.ok(tabs.includes(`\${codexLost(id, '${what}')}`), what); // y dice qué se pierde
  assert.match(read('render.js'), /const busy = [^;]*codexWait\.pending\(view\.tab\.id\)[^;]*;/);
  const events = read('session-events.js');
  assert.match(events, /export function onPtyExit[^]*?codexWait\.forget\(id\);/);
  assert.match(events, /over: \(id\) => \{[^]*?finished\(view, false\);\n {4}else applyPendingModel\(view\);\n {4}renderStatusbar\(\);/);
});
