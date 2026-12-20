// El reparto de los avisos de Claude Code (src/main/hook-routes.js), con el servidor de avisos de
// verdad (hooks.js) y piezas de mentira que apuntan cada llamada. Sustituye a las comprobaciones
// que buscaban este código como texto dentro de main.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHookServer, NOTICE_BUDGET } = require('../src/main/hook-routes');
const { Tabs } = require('../src/main/tabs');
const { tempDir } = require('./helpers');
const { fakes } = require('./fakes');

const PARTS = ['netlog', 'autoBackground', 'review', 'testcheck', 'superpowers', 'shellChanges', 'claims', 'loops', 'contexts',
  'narrator', 'planTracker', 'limits', 'growth', 'secrets', 'style', 'stopFlow', 'voiceCall'];

// Lo que devuelven por defecto las piezas que la app usa como valor.
const DEFAULTS = {
  'testcheck.toolUsed': () => [],
  'growth.edited': () => Promise.resolve(null),
  'secrets.edited': () => Promise.resolve(null),
};

// Las piezas de mentira (test/fakes.js), con lo que devuelven por defecto.
const fakesFor = (answers) => fakes(PARTS, { ...DEFAULTS, ...answers });

const tick = () => new Promise((resolve) => setImmediate(resolve));

async function setup(t, { answers = {}, tab = {}, missing = [] } = {}) {
  const dir = tempDir(t);
  const tabs = new Tabs();
  Object.assign(tabs.ensure('t1'), { folder: dir, launch: 1, ...tab });
  const sent = [];
  const left = [];
  const turnsOpen = new Set();
  const f = fakesFor(answers);
  const parts = { ...f.parts };
  for (const name of missing) parts[name] = null; // lo que aún no se ha creado
  const { server, userStopped } = createHookServer(path.join(dir, 'hooks'), {
    tabs, turnsOpen, log: () => {}, opinionTool: 'mcp__srv__segunda_opinion',
    send: (...args) => sent.push(structuredClone(args)),
    isClosing: (id) => Boolean((tabs.get(id) || {}).closing),
    tellLeftOut: (...args) => left.push(args),
    parts: () => parts,
  });
  server.interruptHook = true;
  await server.start();
  t.after(() => server.stop());
  const settings = JSON.parse(fs.readFileSync(server.settingsFile('t1', {}), 'utf8'));
  const send = async (url, body) => {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const text = await res.text();
    await tick(); // lo que se hace después de contestar (Actividad, «Log»)
    return text ? JSON.parse(text) : null;
  };
  const post = (event, body = {}) => send(settings.hooks[event][0].hooks[0].url, { session_id: 's1', cwd: dir, ...body });
  const status = (body, launch) => send(`http://127.0.0.1:${server.port}/status/${server.token}/t1${launch ? `/${launch}` : ''}`, body);
  const hooksSent = () => sent.filter(([channel]) => channel === 'hook').map(([, , event]) => event);
  return { ...f, dir, tabs, tab: tabs.get('t1'), sent, hooksSent, left, turnsOpen, server, userStopped, post, status };
}

// ── Al pararse Claude ────────────────────────────────────────────────

test('con la pestaña cerrándose, al pararse Claude no se le pide nada: ni pasada, ni foto, ni revisión', async (t) => {
  const s = await setup(t, { tab: { closing: true } });
  s.turnsOpen.add('t1');
  assert.equal(await s.post('Stop'), null);
  assert.deepEqual(s.of('stopFlow.atStop'), []);
  assert.deepEqual(s.of('shellChanges.beforeStop'), []);
  assert.deepEqual(s.of('review.onStop'), []);
  assert.ok(s.turnsOpen.has('t1')); // el turno lo da por acabado el cierre del proceso (ptys)
});

test('al pararse Claude: foto al día, stop-flow decide y se contesta lo que diga la revisión', async (t) => {
  const block = { decision: 'block', reason: 'Codex ha visto algo' };
  const s = await setup(t, { answers: { 'review.onStop': block } });
  s.turnsOpen.add('t1');
  assert.deepEqual(await s.post('Stop'), block);
  assert.deepEqual(s.of('shellChanges.beforeStop'), [['t1']]);
  assert.equal(s.of('stopFlow.atStop').length, 1);
  assert.equal(s.of('stopFlow.atStop')[0][1].event, 'Stop');
  assert.equal(s.of('review.onStop').length, 1);
  assert.ok(s.turnsOpen.has('t1'), 'retenido: el turno sigue abierto');
  assert.equal(s.of('limits.refreshSoon').length, 1);
});

test('si no se le retiene, el turno se cierra; y lo que pida stop-flow lo contesta quien toca', async (t) => {
  const s = await setup(t, {
    answers: {
      'stopFlow.atStop': (id, event) => { event.superAsk = true; },
      'testcheck.facts': { tests: 'pasadas' },
      'superpowers.answer': null,
    },
  });
  s.turnsOpen.add('t1');
  assert.equal(await s.post('Stop'), null);
  assert.deepEqual(s.of('superpowers.answer'), [['t1', { tests: 'pasadas' }]]);
  assert.deepEqual(s.of('review.onStop'), []);
  assert.ok(!s.turnsOpen.has('t1'));
});

test('las pruebas y el contraste de lo dicho también se contestan al pararse', async (t) => {
  const tests = await setup(t, { answers: { 'stopFlow.atStop': (id, event) => { event.testsAsk = true; }, 'testcheck.answer': { decision: 'block', reason: 'pruebas' } } });
  assert.deepEqual(await tests.post('Stop'), { decision: 'block', reason: 'pruebas' });
  const claims = await setup(t, { answers: { 'stopFlow.atStop': (id, event) => { event.claimAsk = true; }, 'claims.answer': { decision: 'block', reason: 'dicho' } } });
  assert.deepEqual(await claims.post('Stop'), { decision: 'block', reason: 'dicho' });
  assert.deepEqual(claims.of('review.onStop'), []);
});

test('un fallo de la parada cierra el turno', async (t) => {
  const s = await setup(t);
  s.turnsOpen.add('t1');
  await s.post('StopFailure');
  assert.ok(!s.turnsOpen.has('t1'));
});

// ── Parar a Claude ───────────────────────────────────────────────────

test('si el usuario para a Claude, se dice a la revisión, al plan, a «Actividad» y a la ventana', async (t) => {
  const s = await setup(t);
  s.turnsOpen.add('t1');
  await s.post('Interrupt', { source: 'user', reason: 'stop' });
  assert.ok(!s.turnsOpen.has('t1'));
  assert.deepEqual(s.of('review.interrupted'), [['t1']]);
  assert.deepEqual(s.of('planTracker.event'), [['t1', { event: 'Interrupted' }]]);
  assert.deepEqual(s.of('narrator.event'), [['t1', { event: 'Interrupted', by: 'user' }]]);
  assert.deepEqual(s.hooksSent(), [{ event: 'Interrupted' }]);
  assert.deepEqual(s.of('autoBackground.hook').length, 1); // también lo sabe Ctrl+B
});

test('un agente parado no para el turno principal', async (t) => {
  const s = await setup(t);
  s.turnsOpen.add('t1');
  await s.post('Interrupt', { source: 'user', reason: 'permission_denied', agent_id: 'a1' });
  assert.ok(s.turnsOpen.has('t1'));
  assert.deepEqual(s.of('review.interrupted'), []);
  assert.deepEqual(s.hooksSent(), []);
});

test('sin el hook Interrupt, userStopped hace lo mismo (lo llama interrupted.js)', async (t) => {
  const s = await setup(t);
  s.turnsOpen.add('t1');
  s.userStopped('t1');
  await tick();
  assert.ok(!s.turnsOpen.has('t1'));
  assert.deepEqual(s.of('review.interrupted'), [['t1']]);
  assert.deepEqual(s.of('narrator.event'), [['t1', { event: 'Interrupted', by: 'user' }]]);
});

// ── Turnos ───────────────────────────────────────────────────────────

test('un mensaje empieza un turno; otro con Claude trabajando llega como «a mitad»; el informe de un agente, no', async (t) => {
  const s = await setup(t);
  await s.post('UserPromptSubmit', { prompt: 'haz esto', transcript_path: 'C:/t/s1.jsonl' });
  assert.ok(s.turnsOpen.has('t1'));
  for (const piece of ['review', 'testcheck', 'superpowers', 'shellChanges', 'claims', 'loops']) assert.equal(s.of(`${piece}.turnStarted`).length, 1, piece);
  assert.deepEqual(s.of('review.turnStarted')[0], ['t1', 'haz esto', 'haz esto']);
  assert.equal(s.of('planTracker.event')[0][1].midTurn, false);
  // Lo que se sabe de la conversación (interrupted.js): mensajes y registro.
  assert.equal(s.tab.turns, 1);
  assert.equal(s.tab.transcript, 'C:/t/s1.jsonl');
  await s.post('UserPromptSubmit', { prompt: 'y esto otro' });
  assert.equal(s.of('planTracker.event')[1][1].midTurn, true);
  await s.post('UserPromptSubmit', { prompt: '<task-notification><task-id>b1</task-id></task-notification>' });
  assert.equal(s.of('review.turnStarted').length, 2); // el aviso de una tarea no empieza otro
  assert.equal(s.of('planTracker.event')[2][1].agentReport, true);
  // El registro de un agente no es el de la conversación.
  await s.post('PreToolUse', { tool_name: 'Read', agent_id: 'a1', transcript_path: 'C:/t/agente.jsonl' });
  assert.equal(s.tab.transcript, 'C:/t/s1.jsonl');
});

test('con cada mensaje se le dice a Claude lo que tenga que saber, menos en el informe de un agente', async (t) => {
  const s = await setup(t, { answers: { 'style.update': 'estilo', 'review.advisorNote': 'codex', 'superpowers.note': 'poderes', 'superpowers.bugHint': 'fallo' } });
  const said = await s.post('UserPromptSubmit', { prompt: 'hola' });
  assert.deepEqual(said, { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'estilo\n\ncodex\n\npoderes\n\nfallo' } });
  const report = await s.post('UserPromptSubmit', { prompt: '<agent-message>hecho</agent-message>' });
  assert.equal(report.hookSpecificOutput.additionalContext, 'estilo');
});

test('en una conversación por voz, el compañero sabe cuándo termina Claude de verdad y cuándo pide permiso', async (t) => {
  const block = { decision: 'block', reason: 'pruebas' };
  const s = await setup(t, { answers: { 'review.onStop': () => (s.held ? block : null), 'voiceCall.promptNote': 'por voz' } });
  s.held = true;
  await s.post('Stop', { last_assistant_message: 'a medias' });
  assert.deepEqual(s.of('voiceCall.turnDone'), []); // retenido: aún no ha terminado
  s.held = false;
  await s.post('Stop', { last_assistant_message: 'He arreglado el login.' });
  assert.deepEqual(s.of('voiceCall.turnDone'), [['t1', 'He arreglado el login.']]);
  await s.post('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm test', description: 'Pasar las pruebas' } });
  await s.post('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission' });
  await s.post('Notification', { notification_type: 'idle_prompt', message: 'esperando' });
  // Una pregunta con opciones: se cuentan, y su permiso no se repite.
  await s.post('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: '¿Qué base de datos?', options: [{ label: 'SQLite' }, { label: 'Postgres' }], multiSelect: false }] } });
  await s.post('PermissionRequest', { tool_name: 'AskUserQuestion', tool_input: {} });
  const told = s.of('voiceCall.needsYou');
  assert.equal(told.length, 3);
  assert.match(told[0][1], /^Claude pide permiso para usar Bash \(Pasar las pruebas\)\. Opciones en la pantalla: 1\) Sí; 2\) Sí, y no volver a preguntar/);
  assert.deepEqual(told[1], ['t1', 'Claude needs your permission', { soft: true }]); // el aviso genérico, que la llamada no repite
  assert.equal(told[2][1], 'Claude pregunta: «¿Qué base de datos?» Opciones (2): 1) SQLite; 2) Postgres.');
  const said = await s.post('UserPromptSubmit', { prompt: 'hola' });
  assert.equal(said.hookSpecificOutput.additionalContext, 'por voz');
});

// ── Herramientas ─────────────────────────────────────────────────────

test('una edición de Claude llega a la revisión, a SuperPowers, a su foto y al aviso de carpeta fuera', async (t) => {
  const s = await setup(t);
  const cwd = path.join(s.dir, 'sub');
  await s.post('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: 'a.js', old_string: 'x', new_string: 'y' }, cwd });
  assert.deepEqual(s.of('review.toolUsed'), [['t1', 'Edit', 'a.js', cwd]]);
  assert.deepEqual(s.of('superpowers.toolUsed').map((a) => a.slice(0, 4)), [['t1', 'Edit', 'a.js', cwd]]);
  assert.deepEqual(s.of('shellChanges.edited'), [['t1', 'a.js', cwd]]);
  assert.deepEqual(s.left, [['t1', 'a.js', cwd]]);
  assert.deepEqual(s.of('loops.edited'), [['t1']]); // un cambio de código vuelve a contar
  assert.deepEqual(s.of('shellChanges.toolDone'), [['t1', 'Edit', { tests: false }]]);
  // A la ventana no le llega la orden ni lo del panel.
  const [sent] = s.hooksSent();
  for (const key of ['shell', 'narr', 'testRuns']) assert.ok(!(key in sent), key);
  // A «Actividad» sí, en una copia.
  assert.ok(s.of('narrator.event')[0][1].narr);
});

test('una nota no cuenta como cambio de código para la orden que falla', async (t) => {
  const s = await setup(t);
  await s.post('PostToolUse', { tool_name: 'Write', tool_input: { file_path: 'notas.md', content: 'x' } });
  assert.deepEqual(s.of('loops.edited'), []);
});

test('tras editar, los avisos de crecimiento y de claves llegan a Claude, y solo entonces se apuntan', async (t) => {
  const commits = [];
  const notice = (text) => () => Promise.resolve({ notice: text, commit: () => commits.push(text) });
  const s = await setup(t, { answers: { 'growth.edited': notice('ha crecido'), 'secrets.edited': notice('lleva una clave') } });
  const cwd = s.dir;
  const said = await s.post('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: 'a.js' }, cwd });
  assert.deepEqual(said, { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'ha crecido\n\nlleva una clave' } });
  assert.deepEqual(s.of('growth.edited'), [[s.dir, 'a.js', { base: cwd, budget: NOTICE_BUDGET, defer: true }]]);
  assert.deepEqual(commits, ['ha crecido', 'lleva una clave']);
});

test('si Claude Code deja de esperar antes de que llegue el aviso, no se da por avisado (se repetirá)', async () => {
  // Sin red ni tiempos: el reparto pide el aviso, se cancela la espera y solo entonces llega el aviso.
  // (Que el servidor cancele la señal al cerrarse la conexión es cosa de hooks.js.)
  const { createHookRoutes } = require('../src/main/hook-routes');
  const commits = [];
  let release;
  let started;
  const asked = new Promise((resolve) => { started = resolve; });
  const f = fakesFor({ 'growth.edited': () => { started(); return new Promise((resolve) => { release = resolve; }); } });
  const tabs = new Tabs();
  tabs.ensure('t1').folder = 'C:/proyecto';
  const routes = createHookRoutes({ tabs, turnsOpen: new Set(), send: () => {}, log: () => {}, isClosing: () => false, tellLeftOut: () => {}, opinionTool: 'x', parts: () => f.parts });
  const gone = new AbortController();
  const answer = routes.respond('t1', 'PostToolUse', { toolName: 'Edit', toolInput: { file: 'a.js' }, cwd: 'C:/proyecto' }, gone.signal);
  await asked;
  gone.abort();
  release({ notice: 'ha crecido', commit: () => commits.push('ha crecido') });
  assert.equal(await answer, null);
  assert.deepEqual(commits, []);
});

test('una orden de la terminal: si llevaba pruebas, si quedó en segundo plano y si falla otra vez', async (t) => {
  const s = await setup(t, { answers: { 'testcheck.toolUsed': () => [{ ok: true }], 'loops.used': true, 'loops.answer': { decision: 'block', reason: 'para' } } });
  await s.post('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: { backgroundTaskId: 'b1' }, tool_use_id: 'u1' });
  const [[id, tool, input, info]] = s.of('testcheck.toolUsed');
  assert.deepEqual([id, tool, input.command, info.background, info.failed, info.toolUseId], ['t1', 'Bash', 'npm test', true, false, 'u1']);
  assert.deepEqual(s.of('shellChanges.toolDone'), [['t1', 'Bash', { tests: true }]]);
  assert.deepEqual(s.of('shellChanges.edited'), []);
  assert.deepEqual(s.left, []);
  assert.equal(s.of('loops.used')[0][1].command, 'npm test');
  assert.deepEqual(await s.post('PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'x' }), { decision: 'block', reason: 'para' });
  assert.equal(s.of('testcheck.toolUsed')[1][3].failed, true);
});

test('una orden que el panel ve quedarse en marcha cuenta como en segundo plano aunque el aviso no lo diga', () => {
  const { createHookRoutes } = require('../src/main/hook-routes');
  const f = fakesFor({});
  const tabs = new Tabs();
  tabs.ensure('t1');
  const routes = createHookRoutes({ tabs, turnsOpen: new Set(), send: () => {}, log: () => {}, isClosing: () => false, tellLeftOut: () => {}, opinionTool: 'x', parts: () => f.parts });
  routes.onEvent('t1', { event: 'PostToolUse', toolName: 'Bash', toolInput: { command: 'npm test' }, background: false, narr: { leftRunning: 'b1' } });
  assert.equal(f.of('testcheck.toolUsed')[0][3].background, true);
});

test('antes de una herramienta: foto al día, el plan mira y las pruebas saben qué empieza', async (t) => {
  const s = await setup(t);
  await s.post('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 'u2' });
  assert.deepEqual(s.of('shellChanges.beforeCommand'), [['t1', 'Bash']]);
  assert.deepEqual(s.of('testcheck.toolStarting'), [['t1', 'Bash', 'u2']]);
  assert.equal(s.of('planTracker.ready').length, 1);
  // La carpeta del agente que va a pedir una segunda opinión.
  await s.post('PreToolUse', { tool_name: 'mcp__srv__segunda_opinion', cwd: path.join(s.dir, 'copia') });
  assert.equal(s.tab.opinionCwd, path.join(s.dir, 'copia'));
});

test('lo que aún no se ha creado (el «Log», el plan) no rompe el reparto', async (t) => {
  const s = await setup(t, { missing: ['netlog', 'planTracker', 'limits'] });
  await s.post('UserPromptSubmit', { prompt: 'hola' });
  await s.post('Stop');
  assert.equal(s.hooksSent().length, 2);
});

// ── La línea de estado ───────────────────────────────────────────────

test('la línea de estado va con su arranque: la de uno anterior no cuenta y los límites son de su cuenta', async (t) => {
  const s = await setup(t, { tab: { launch: 2, profile: 'p1' } });
  assert.match(s.server.statusLineCommand('t1'), /\/t1\/2$/); // launchOf: el arranque de la pestaña
  const data = { model: { id: 'claude-opus-5-5', display_name: 'Opus' } };
  await s.status(data, 1); // del proceso anterior, que llega tarde
  assert.deepEqual(s.of('limits.fromStatus'), []);
  assert.deepEqual(s.of('limits.refreshSoon'), []);
  await s.status(data, 2);
  assert.deepEqual(s.of('limits.fromStatus'), [[data, 'p1', 't1#2']]);
  assert.equal(s.of('limits.refreshSoon').length, 1);
  s.tab.profile = null; // aún sin cuenta: no se apunta a nadie
  await s.status(data, 2);
  assert.equal(s.of('limits.fromStatus').length, 1);
  assert.equal(s.of('limits.refreshSoon').length, 2);
});
