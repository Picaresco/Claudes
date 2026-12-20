// El cliente de «codex app-server» (src/main/codex-api.js): un Codex abierto y compartido para todo
// lo que ClaudHome le pide, aislado de la configuración del usuario. Con un servidor de mentira.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { createGate } = require('../src/main/codex-gate');
const { createCodexServer, serverArgs, isolatedConfig, COMPANION_OFF } = require('../src/main/codex-api');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-api-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const log = path.join(tmp, 'peticiones.jsonl');

// El servidor de mentira: contesta como app-server y apunta lo que recibe. Qué hace cada turno lo
// dice su texto: «lento» no acaba nunca (hasta que se interrumpe), «falla» acaba con error,
// «bloqueado» intenta una orden que la zona protegida rechaza, «sordo» no atiende la interrupción.
const FAKE = path.join(tmp, 'servidor.js');
fs.writeFileSync(FAKE, `
const fs = require('fs');
const LOG = ${JSON.stringify(log)};
const CONFIG = process.env.FALSO_CONFIG ? JSON.parse(process.env.FALSO_CONFIG) : null;
fs.appendFileSync(LOG, JSON.stringify({ args: process.argv.slice(2) }) + '\\n');
const say = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let buf = '';
let n = 0;
const turns = new Map();
const item = (threadId, it) => say({ method: 'item/completed', params: { threadId, turnId: 't-' + threadId, item: it } });
const finish = (threadId, status, error = null) => { turns.delete(threadId); say({ method: 'turn/completed', params: { threadId, turn: { id: 't-' + threadId, status, error, items: [] } } }); };
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    const m = JSON.parse(line);
    fs.appendFileSync(LOG, line + '\\n');
    if (m.method === 'initialize') say({ id: m.id, result: { userAgent: 'falso' } });
    else if (m.method === 'config/read') say({ id: m.id, result: { config: CONFIG || { mcp_servers: { node_repl: { enabled: false } }, notify: [], features: {} } } });
    else if (m.method === 'thread/start') { n += 1; say({ id: m.id, result: { thread: { id: 'hilo' + n }, model: m.params.model } }); }
    else if (m.method === 'turn/start' || m.method === 'review/start') {
      const threadId = m.params.threadId;
      say({ id: m.id, result: { turn: { id: 't-' + threadId, status: 'inProgress', items: [] } } });
      const text = m.method === 'review/start' ? 'revisión' : m.params.input.map((x) => x.text || x.type).join(' ');
      turns.set(threadId, text);
      setTimeout(() => {
        if (text.includes('lento') || text.includes('sordo')) return;
        if (text.includes('medio') && !turns.get(threadId + ':ya')) { turns.set(threadId + ':ya', true); setTimeout(() => { item(threadId, { type: 'agentMessage', id: 'm', text: 'Respuesta a: ' + text }); finish(threadId, 'completed'); }, 900); return; }
        if (text.includes('falla')) { finish(threadId, 'failed', { message: 'Se ha agotado tu límite de uso' }); return; }
        // El filtro de ciberseguridad de OpenAI: aviso «error» con su código y el turno fallido (medido el 2026-12-16).
        if (text.includes('ciber')) {
          const error = { message: 'This content was flagged for possible cybersecurity risk.', codexErrorInfo: 'cyberPolicy', additionalDetails: null };
          say({ method: 'error', params: { error, willRetry: false, threadId, turnId: 't-' + threadId } });
          // «solo-aviso»: el código llega solo en el aviso «error», no en el turno.
          finish(threadId, 'failed', text.includes('solo-aviso') ? { message: error.message } : error);
          return;
        }
        // O la pasa a otro modelo, y avisa con model/rerouted.
        if (text.includes('desvio')) say({ method: 'model/rerouted', params: { threadId, turnId: 't-' + threadId, fromModel: 'gpt-6.3-astra', toModel: 'gpt-reserve', reason: 'highRiskCyberActivity' } });
        if (text.includes('bloqueado')) item(threadId, { type: 'commandExecution', id: 'c1', command: 'git status', exitCode: 1, aggregatedOutput: 'Access is denied.' });
        if (text.includes('lee')) item(threadId, { type: 'commandExecution', id: 'c2', command: 'type a.js', exitCode: 0, aggregatedOutput: 'x' });
        if (m.method === 'review/start') {
          item(threadId, { type: 'exitedReviewMode', id: 'r', review: 'Resumen.\\n\\nFull review comments:\\n\\n- [P1] Algo — a.js:1-1\\n  Explicación.' });
        } else {
          // La respuesta también a trozos, como la manda Codex (lo usa la conversación del compañero).
          for (const delta of ['Respuesta ', 'a: ' + text]) say({ method: 'item/agentMessage/delta', params: { threadId, turnId: 't-' + threadId, itemId: 'a1', delta } });
          item(threadId, { type: 'agentMessage', id: 'a0', text: 'borrador' });
          item(threadId, { type: 'agentMessage', id: 'a1', text: 'Respuesta a: ' + text });
        }
        finish(threadId, 'completed');
      }, 20);
    } else if (m.method === 'turn/interrupt') {
      say({ id: m.id, result: {} });
      if (turns.get(m.params.threadId) && !turns.get(m.params.threadId).includes('sordo')) finish(m.params.threadId, 'interrupted');
    } else if (m.method === 'account/rateLimits/read') say({ id: m.id, result: { rateLimits: { primary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: 1 } } } });
    else if (m.method === 'thread/unsubscribe') say({ id: m.id, result: {} });
    else say({ id: m.id, error: { code: -32601, message: 'desconocido' } });
  }
});
if (process.env.FALSO_PIDE) setTimeout(() => say({ id: 900, method: 'item/commandExecution/requestApproval', params: {} }), 5);
`);

const requests = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const sent = (method) => requests().filter((r) => r.method === method);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function make(t, { env = {}, idleMs = 60000, configText = '', gate = createGate(), stamp = () => 1, extraOff = [] } = {}) {
  fs.rmSync(log, { force: true });
  const launched = [];
  const server = createCodexServer({
    gate, idleMs, configText: () => configText, authStamp: stamp, extraOff,
    launch: (args) => { launched.push(args); return spawn(process.execPath, [FAKE, ...args], { env: { ...process.env, ...env }, windowsHide: true }); },
    log: () => {},
  });
  t.after(() => server.close());
  return { server, gate, launched };
}

test('se lanza aislado: sin los servidores MCP, las funciones ni el «notify» del usuario', () => {
  const config = '[mcp_servers.node_repl]\ncommand = "x"\n[mcp_servers.node_repl.env]\nA = "1"\n[mcp_servers."con-guion"]\ncommand = "y"\nnotify = ["algo"]\n';
  const args = serverArgs(config);
  assert.equal(args[0], 'app-server');
  for (const f of ['computer_use', 'browser_use', 'in_app_browser', 'apps', 'image_generation', 'plugins', 'hooks']) assert.ok(args.join(' ').includes(`--disable ${f}`), f);
  assert.ok(args.includes('mcp_servers.node_repl.enabled=false'));
  assert.ok(args.includes('mcp_servers.con-guion.enabled=false'));
  assert.ok(args.includes('notify=[]'));
  // Un servidor con un nombre que no se puede escribir así no se puede apagar: no vale la vía nueva.
  assert.equal(serverArgs('[mcp_servers."a.b"]\ncommand = "x"\n'), null);
  assert.equal(serverArgs('[mcp_servers."a b"]\ncommand = "x"\n'), null);
});

test('lo que dice el propio servidor confirma que está aislado', () => {
  assert.equal(isolatedConfig({ mcp_servers: { a: { enabled: false } }, notify: [], features: { plugins: false } }), true);
  assert.equal(isolatedConfig({ mcp_servers: {}, notify: null }), true);
  assert.equal(isolatedConfig({}), true);
  assert.equal(isolatedConfig({ mcp_servers: { a: { enabled: true } } }), false);
  assert.equal(isolatedConfig({ mcp_servers: { a: {} } }), false); // sin decir que está apagado
  assert.equal(isolatedConfig({ notify: ['programa.exe'] }), false);
  assert.equal(isolatedConfig({ features: { computer_use: true } }), false);
  assert.equal(isolatedConfig(null), false);
});

test('una consulta: conversación efímera, en solo lectura, sin pedir permisos, y su respuesta final', async (t) => {
  const { server, launched } = make(t);
  const result = await server.ask({ cwd: tmp, prompt: '¿Qué opinas?', model: 'gpt-6.3-astra', effort: 'medium', timeout: 10000 });
  assert.equal(result.ok, true);
  assert.equal(result.message, 'Respuesta a: ¿Qué opinas?'); // la última, no el borrador
  assert.equal(result.aborted, false);
  const th = sent('thread/start')[0].params;
  assert.deepEqual([th.model, th.modelProvider, th.cwd, th.approvalPolicy, th.sandbox, th.ephemeral], ['gpt-6.3-astra', 'openai', tmp, 'never', 'read-only', true]);
  const turn = sent('turn/start')[0].params;
  assert.equal(turn.effort, 'medium');
  assert.deepEqual(turn.input, [{ type: 'text', text: '¿Qué opinas?', text_elements: [] }]);
  // Al acabar, la conversación se suelta. Se manda sin esperar respuesta: en un equipo cargado, el
  // Codex simulado puede tardar en apuntarlo (falló así en GitHub el 2026-12-12).
  for (let i = 0; i < 40 && !sent('thread/unsubscribe').length; i += 1) await pause(50);
  assert.equal(sent('thread/unsubscribe').length, 1);
  assert.equal(launched.length, 1);
});

test('el mismo Codex contesta varias consultas, también a la vez', async (t) => {
  const { server, launched } = make(t);
  const answers = await Promise.all(['uno', 'dos', 'tres'].map((p) => server.ask({ cwd: tmp, prompt: p, timeout: 10000 })));
  assert.deepEqual(answers.map((a) => a.message), ['Respuesta a: uno', 'Respuesta a: dos', 'Respuesta a: tres']);
  await server.ask({ cwd: tmp, prompt: 'cuatro', timeout: 10000 });
  assert.equal(launched.length, 1);
  assert.equal(sent('initialize').length, 1);
});

test('imágenes, audio y una respuesta con esquema van tal cual', async (t) => {
  const { server } = make(t);
  const schema = { type: 'object', properties: { coincide: { type: 'boolean' } } };
  await server.ask({ cwd: tmp, prompt: 'mira', images: ['C:/a/f1.jpg'], audios: ['C:/a/voz.wav'], outputSchema: schema, timeout: 10000 });
  const turn = sent('turn/start')[0].params;
  assert.deepEqual(turn.input.slice(1), [{ type: 'localImage', path: 'C:/a/f1.jpg' }, { type: 'localAudio', path: 'C:/a/voz.wav' }]);
  assert.deepEqual(turn.outputSchema, schema);
});

test('las órdenes que la zona protegida rechaza se cuentan, como antes', async (t) => {
  const { server } = make(t);
  assert.deepEqual(await server.ask({ cwd: tmp, prompt: 'bloqueado', timeout: 10000 }).then((r) => [r.blocked, r.partial]), [true, false]);
  assert.deepEqual(await server.ask({ cwd: tmp, prompt: 'bloqueado y lee', timeout: 10000 }).then((r) => [r.blocked, r.partial]), [false, true]);
});

test('un turno que falla dice por qué', async (t) => {
  const { server } = make(t);
  const result = await server.ask({ cwd: tmp, prompt: 'falla', timeout: 10000 });
  assert.equal(result.ok, false);
  assert.match(result.failure, /límite de uso/);
  assert.equal(result.unavailable, undefined); // empezó: no se repite por el camino de antes
});

test('el filtro de ciberseguridad de OpenAI se distingue: su código, y si pasa la petición a otro modelo', async (t) => {
  const { server } = make(t);
  const blocked = await server.ask({ cwd: tmp, prompt: 'prueba ciber', timeout: 10000 });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.policy, 'cyberPolicy');
  assert.match(blocked.failure, /flagged for possible cybersecurity risk/);
  assert.equal(blocked.blocked, false); // «blocked» sigue siendo solo el acceso denegado a los archivos
  assert.equal((await server.ask({ cwd: tmp, prompt: 'prueba ciber solo-aviso', timeout: 10000 })).policy, 'cyberPolicy');
  const moved = await server.ask({ cwd: tmp, prompt: 'prueba desvio', timeout: 10000 });
  assert.equal(moved.ok, true);
  assert.deepEqual(moved.rerouted, { from: 'gpt-6.3-astra', to: 'gpt-reserve', reason: 'highRiskCyberActivity' });
  const normal = await server.ask({ cwd: tmp, prompt: 'normal', timeout: 10000 });
  assert.equal(normal.policy, null);
  assert.equal(normal.rerouted, null);
});

test('cancelar o pasarse de tiempo interrumpe el turno, sin tocar los de los demás', async (t) => {
  const { server, launched } = make(t);
  const other = server.ask({ cwd: tmp, prompt: 'otra pestaña', timeout: 10000 });
  const stop = new AbortController();
  let started;
  const turnStarts = new Promise((resolve) => { started = resolve; });
  const asking = server.ask({ cwd: tmp, prompt: 'lento', timeout: 10000, signal: stop.signal, beforeTurn: () => started() });
  await turnStarts; // con el equipo cargado, una pausa fija podía cancelar antes de que hubiera turno
  await pause(50);
  stop.abort();
  const cancelled = await asking;
  assert.deepEqual([cancelled.ok, cancelled.aborted], [false, true]);
  assert.equal(sent('turn/interrupt').length, 1);
  const late = await server.ask({ cwd: tmp, prompt: 'lento', timeout: 300 });
  assert.deepEqual([late.ok, late.timedOut], [false, true]);
  assert.equal((await other).ok, true);
  assert.equal(launched.length, 1); // el mismo Codex sigue
  // Ya cancelado antes de empezar: ni se pregunta.
  const gone = new AbortController();
  gone.abort();
  const before = sent('thread/start').length;
  assert.equal((await server.ask({ cwd: tmp, prompt: 'x', timeout: 1000, signal: gone.signal })).aborted, true);
  assert.equal(sent('thread/start').length, before);
});

test('si Codex no atiende la interrupción, se cierra y se abre otro para lo siguiente', async (t) => {
  const { server, launched } = make(t);
  const stop = new AbortController();
  // Se cancela cuando el turno ya va a empezar: una pausa fija podía cancelar antes de que hubiera
  // turno, y entonces no hay nada que retirar (falló así en GitHub el 2026-12-13).
  let started;
  const turnStarts = new Promise((resolve) => { started = resolve; });
  const asking = server.ask({ cwd: tmp, prompt: 'sordo', timeout: 10000, signal: stop.signal, interruptGraceMs: 300, beforeTurn: () => started() });
  await turnStarts;
  await pause(50);
  stop.abort();
  assert.equal((await asking).aborted, true);
  assert.equal((await server.ask({ cwd: tmp, prompt: 'otra', timeout: 10000 })).ok, true);
  assert.equal(launched.length, 2);
});

test('una revisión de los cambios sin confirmar, con su modelo y su razonamiento', async (t) => {
  const { server } = make(t);
  const result = await server.review({ cwd: tmp, model: 'gpt-6.3-astra', effort: 'medium', timeout: 10000 });
  assert.equal(result.ok, true);
  assert.match(result.text, /^Resumen\.[\s\S]*- \[P1\] Algo — a\.js:1-1/);
  assert.deepEqual(sent('review/start')[0].params.target, { type: 'uncommittedChanges' });
  const config = sent('thread/start')[0].params.config;
  assert.equal(config.review_model, 'gpt-6.3-astra');
  assert.equal(config.model_reasoning_effort, 'medium');
});

test('los límites de uso se leen con el mismo Codex', async (t) => {
  const { server } = make(t);
  assert.deepEqual(await server.request('account/rateLimits/read', {}), { rateLimits: { primary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: 1 } } });
});

test('si Codex pide permiso para algo, se le niega', async (t) => {
  const { server } = make(t, { env: { FALSO_PIDE: '1' } });
  await server.ask({ cwd: tmp, prompt: 'hola', timeout: 10000 });
  const answer = requests().find((r) => r.id === 900);
  assert.ok(answer && answer.error, 'contesta con un error');
});

test('si no está aislado, o no arranca, no se usa: se dice para ir por el camino de antes', async (t) => {
  const open = make(t, { env: { FALSO_CONFIG: JSON.stringify({ mcp_servers: { node_repl: { enabled: true } } }) } });
  const r1 = await open.server.ask({ cwd: tmp, prompt: 'hola', timeout: 10000 });
  assert.equal(r1.unavailable, true);
  assert.equal(sent('thread/start').length, 0);
  const bad = make(t, { configText: '[mcp_servers."a.b"]\n' });
  assert.equal((await bad.server.ask({ cwd: tmp, prompt: 'hola', timeout: 10000 })).unavailable, true);
  assert.equal(bad.launched.length, 0);
  // Que no arranca: tampoco, y no se reintenta en cada consulta.
  fs.rmSync(log, { force: true });
  let tries = 0;
  const broken = createCodexServer({ gate: createGate(), configText: () => '', launch: () => { tries += 1; return spawn(process.execPath, ['-e', 'process.exit(3)']); }, log: () => {} });
  t.after(() => broken.close());
  assert.equal((await broken.ask({ cwd: tmp, prompt: 'hola', timeout: 10000 })).unavailable, true);
  assert.equal((await broken.ask({ cwd: tmp, prompt: 'hola', timeout: 10000 })).unavailable, true);
  assert.equal(tries, 1);
});

test('el proceso cuenta para el cerrojo, se cierra si no trabaja y deja paso a una actualización', async (t) => {
  const gate = createGate();
  const { server } = make(t, { gate, idleMs: 250 });
  await server.ask({ cwd: tmp, prompt: 'hola', timeout: 10000 });
  assert.equal(gate.busy(), 1); // Codex sigue abierto: no se puede actualizar ahora
  await pause(600);
  assert.equal(gate.busy(), 0); // cerrado por no trabajar
  // Una actualización que espera pide que se cierre en cuanto no tenga trabajo.
  const long = make(t, { gate, idleMs: 60000 });
  const stop = new AbortController();
  let started;
  const turnStarts = new Promise((resolve) => { started = resolve; });
  const asking = long.server.ask({ cwd: tmp, prompt: 'lento', timeout: 10000, signal: stop.signal, beforeTurn: () => started() });
  await turnStarts; // con el turno ya en marcha (una pausa fija podía no bastar en un equipo cargado)
  await pause(50);
  gate.drain();
  assert.equal(gate.busy(), 1); // con un turno en marcha, no se corta
  stop.abort();
  await asking;
  for (let i = 0; i < 40 && gate.busy(); i += 1) await pause(50);
  assert.equal(gate.busy(), 0);
});

test('con otra sesión de Codex (otra cuenta), se abre otro proceso', async (t) => {
  let stamp = 1;
  const { server, launched } = make(t, { stamp: () => stamp });
  await server.ask({ cwd: tmp, prompt: 'a', timeout: 10000 });
  stamp = 2;
  await server.ask({ cwd: tmp, prompt: 'b', timeout: 10000 });
  assert.equal(launched.length, 2);
});

test('mientras se actualiza Codex no se abre', async (t) => {
  const gate = createGate();
  const { server, launched } = make(t, { gate });
  let release;
  const changing = gate.exclusive(() => new Promise((resolve) => { release = resolve; }));
  const asking = server.ask({ cwd: tmp, prompt: 'hola', timeout: 10000 });
  await pause(150);
  assert.equal(launched.length, 0);
  release();
  await changing;
  assert.equal((await asking).ok, true);
});

// ── Casos que vio Codex al revisarlo ────────────────────────────────

test('si se cancela mientras Codex arranca o abre la conversación, no se le manda nada', async (t) => {
  const gate = createGate();
  const { server } = make(t, { gate });
  // Mientras se actualiza (el arranque espera), se cancela: ni se abre.
  let release;
  const changing = gate.exclusive(() => new Promise((resolve) => { release = resolve; }));
  const stop = new AbortController();
  const asking = server.ask({ cwd: tmp, prompt: 'hola', timeout: 10000, signal: stop.signal });
  await pause(100);
  stop.abort();
  release();
  await changing;
  assert.equal((await asking).aborted, true);
  await pause(300);
  assert.equal(sent('turn/start').length, 0);
  // Con Codex ya abierto, cancelado justo después de abrir la conversación: tampoco.
  await server.ask({ cwd: tmp, prompt: 'calienta', timeout: 10000 });
  const stop2 = new AbortController();
  const asking2 = server.ask({ cwd: tmp, prompt: 'hola', timeout: 10000, signal: stop2.signal, beforeTurn: () => stop2.abort() });
  assert.equal((await asking2).aborted, true);
  assert.equal(sent('turn/start').filter((r) => r.params.input[0].text === 'hola').length, 0);
});

test('cerrar mientras Codex arranca no lo deja abierto, y después ya no se abre', async (t) => {
  const gate = createGate();
  const { server, launched } = make(t, { gate });
  const asking = server.ask({ cwd: tmp, prompt: 'hola', timeout: 10000 });
  server.close(); // la app se cierra justo ahora
  const r = await asking;
  assert.equal(r.ok, false);
  for (let i = 0; i < 40 && gate.busy(); i += 1) await pause(50);
  assert.equal(gate.busy(), 0);
  assert.equal((await server.ask({ cwd: tmp, prompt: 'otra', timeout: 10000 })).unavailable, true);
  assert.ok(launched.length <= 1);
});

test('con otra cuenta, lo nuevo va a otro Codex aunque el anterior siga trabajando, y el anterior se cierra al acabar', async (t) => {
  let stamp = 1;
  const gate = createGate();
  const { server, launched } = make(t, { gate, stamp: () => stamp });
  const stop = new AbortController();
  let started;
  const turnStarts = new Promise((resolve) => { started = resolve; });
  const slow = server.ask({ cwd: tmp, prompt: 'lento', timeout: 10000, signal: stop.signal, beforeTurn: () => started() });
  await turnStarts; // el de la cuenta anterior, ya trabajando
  await pause(50);
  stamp = 2;
  assert.equal((await server.ask({ cwd: tmp, prompt: 'b', timeout: 10000 })).ok, true);
  assert.equal(launched.length, 2);
  stop.abort();
  await slow;
  for (let i = 0; i < 40 && gate.busy() > 1; i += 1) await pause(50);
  assert.equal(gate.busy(), 1); // el de la cuenta anterior, cerrado; el nuevo sigue
});

test('si un turno no atiende la interrupción, los de las otras pestañas terminan igual', async (t) => {
  const gate = createGate();
  const { server, launched } = make(t, { gate });
  const other = server.ask({ cwd: tmp, prompt: 'medio de otra pestaña', timeout: 10000 });
  const stop = new AbortController();
  // Se cancela cuando el turno ya va a empezar (con el equipo cargado, 100 ms podían no bastar y la
  // cancelación llegaba antes del turno: no había nada que retirar).
  let started;
  const turnStarts = new Promise((resolve) => { started = resolve; });
  const deaf = server.ask({ cwd: tmp, prompt: 'sordo', timeout: 10000, signal: stop.signal, interruptGraceMs: 200, beforeTurn: () => started() });
  await turnStarts;
  await pause(50);
  stop.abort();
  assert.equal((await deaf).aborted, true);
  assert.equal((await other).ok, true); // no se ha cortado
  assert.equal((await server.ask({ cwd: tmp, prompt: 'siguiente', timeout: 10000 })).ok, true);
  assert.equal(launched.length, 2); // lo siguiente, en otro Codex
});

// ── La conversación del compañero de voz (chat) ──
const OFF_CONFIG = (value) => JSON.stringify({ mcp_servers: {}, notify: [], features: Object.fromEntries(COMPANION_OFF.map((f) => [f, value])) });

test('el compañero: su Codex se lanza sin ejecutar órdenes ni abrir imágenes, y solo vale si salen apagadas', () => {
  const args = serverArgs('', COMPANION_OFF).join(' ');
  for (const f of ['shell_tool', 'unified_exec', 'view_image']) assert.ok(args.includes(`--disable ${f}`), f);
  assert.equal(isolatedConfig(JSON.parse(OFF_CONFIG(false)), COMPANION_OFF), true);
  // Si esa versión no las conoce (no salen) o salen encendidas, no se da por aislado.
  assert.equal(isolatedConfig({ mcp_servers: {}, notify: [], features: {} }, COMPANION_OFF), false);
  assert.equal(isolatedConfig(JSON.parse(OFF_CONFIG(true)), COMPANION_OFF), false);
  assert.equal(isolatedConfig({ mcp_servers: {}, notify: [], features: {} }), true); // el de siempre, como antes
});

test('el compañero: una conversación abierta, con sus instrucciones, turnos en orden, trozos, imagen y esquema', async (t) => {
  const { server } = make(t, { env: { FALSO_CONFIG: OFF_CONFIG(false) }, extraOff: COMPANION_OFF });
  const chat = await server.chat({ cwd: tmp, model: 'gpt-6-luna', effort: 'medium', instructions: 'Eres el compañero.' });
  assert.ok(chat && chat.open);
  const started = sent('thread/start');
  assert.equal(started.length, 1);
  assert.equal(started[0].params.developerInstructions, 'Eres el compañero.');
  assert.equal(started[0].params.sandbox, 'read-only');
  assert.equal(started[0].params.ephemeral, true);
  const deltas = [];
  const schema = { type: 'object' };
  // Dos a la vez: el segundo espera a que acabe el primero (un turno cada vez en el hilo).
  const [a, b] = await Promise.all([
    chat.ask({ prompt: 'hola', schema, onDelta: (d) => deltas.push(d) }),
    chat.ask({ prompt: 'mira', images: [path.join(tmp, 'foto.png')] }),
  ]);
  assert.deepEqual([a.ok, a.text], [true, 'Respuesta a: hola']);
  assert.deepEqual(deltas, ['Respuesta ', 'a: hola']);
  assert.equal(b.ok, true);
  const turns = sent('turn/start');
  assert.equal(turns.length, 2);
  assert.equal(sent('thread/start').length, 1); // el mismo hilo para los dos
  assert.deepEqual(turns[0].params.outputSchema, schema);
  assert.equal(turns[0].params.effort, 'medium');
  assert.deepEqual(turns[1].params.input[1], { type: 'localImage', path: path.join(tmp, 'foto.png') });
  // Uno que no acaba: se interrumpe al pasar de tiempo y el siguiente sigue en el mismo hilo.
  const slow = await chat.ask({ prompt: 'lento', timeout: 300 });
  assert.equal(slow.ok, false);
  // La interrupción sale en cuanto se sabe el número del turno (con el equipo cargado, un poco después).
  for (const until = Date.now() + 5000; !sent('turn/interrupt').length && Date.now() < until;) await pause(50);
  assert.ok(sent('turn/interrupt').length >= 1);
  assert.equal((await chat.ask({ prompt: 'otra' })).text, 'Respuesta a: otra');
  chat.close();
  assert.equal(chat.open, false);
  assert.equal((await chat.ask({ prompt: 'tras colgar' })).unavailable, true);
});

test('el compañero: sin las órdenes apagadas de verdad no hay conversación', async (t) => {
  const { server } = make(t, { env: { FALSO_CONFIG: JSON.stringify({ mcp_servers: {}, notify: [], features: {} }) }, extraOff: COMPANION_OFF });
  assert.equal(await server.chat({ cwd: tmp, model: 'gpt-6-luna' }), null);
});

test('el compañero: mientras la conversación está abierta, el proceso no se cierra por estar parado', async (t) => {
  const { server, launched } = make(t, { env: { FALSO_CONFIG: OFF_CONFIG(false) }, extraOff: COMPANION_OFF, idleMs: 100 });
  const chat = await server.chat({ cwd: tmp });
  await pause(400);
  assert.equal(server.open, true);
  assert.equal((await chat.ask({ prompt: 'sigue' })).ok, true);
  assert.equal(launched.length, 1);
  chat.close();
  await waitForClosed(server);
});
async function waitForClosed(server) {
  const until = Date.now() + 3000;
  while (server.open && Date.now() < until) await pause(50);
  assert.equal(server.open, false);
}
