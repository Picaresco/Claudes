// «Codex asesora» (src/main/review.js y codex.js): la crítica del plan, la segunda opinión, cómo se
// lanza Codex (aislado, su modelo, sus límites) y qué se hace si no puede leer el proyecto.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createReview, OPINION_TIMEOUT } = require('../src/main/review');
const { opinionPrompt, planPrompt, lastAgentMessage, lineReader, SCOPES, OPINION_TOOL, ISOLATED, launcher, userSetting, limitsFrom, accessReport, sandboxConfigured } = require('../src/main/codex');
const { Tabs } = require('../src/main/tabs');
const { tempDir } = require('./helpers');
const { SAMPLE, makeReview, gitRepo, started } = require('./revision-helpers');

test('lo que se le pide a Codex: solo lectura, el ámbito, y el plan con la petición', () => {
  const opinion = opinionPrompt({ question: '¿Uso colas o un cron?', scope: 'seguridad', files: ['src/a.js', '', 7] });
  assert.match(opinion, /solo lectura/);
  assert.match(opinion, /no cambies nada/);
  assert.match(opinion, /Ámbito: seguridad/);
  assert.match(opinion, /- src\/a\.js/);
  assert.match(opinion, /en qué discrepas/);
  assert.match(opinionPrompt({ question: 'x', scope: 'raro' }), /Ámbito: otro/);
  const plan = planPrompt({ request: 'Añade login', plan: '1. Crear tabla' });
  assert.match(plan, /todavía no se lo ha presentado/);
  assert.match(plan, /Petición del usuario:\nAñade login/);
  assert.match(plan, /Plan de Claude:\n1\. Crear tabla/);
  assert.deepEqual(Object.keys(SCOPES), OPINION_TOOL.inputSchema.properties.ambito.enum);
  assert.deepEqual(OPINION_TOOL.inputSchema.required, ['pregunta']);
});

test('del registro de Codex se saca su último mensaje o su error', () => {
  const out = [
    JSON.stringify({ type: 'thread.started' }),
    JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', aggregated_output: 'x' } }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Primero.' } }),
    'no es json',
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '  Mi opinión final.  ' } }),
  ].join('\n');
  assert.deepEqual(lastAgentMessage(out), { message: 'Mi opinión final.', failure: '', thread: '' });
  assert.deepEqual(lastAgentMessage(JSON.stringify({ type: 'turn.failed', error: { message: 'límite de uso' } })), { message: '', failure: 'límite de uso', thread: '' });
  // Y qué conversación de Codex es (con ese nombre guarda la carpeta de sus imágenes); una que no sirve de nombre de carpeta, no.
  const started = (id) => lastAgentMessage(JSON.stringify({ type: 'thread.started', thread_id: id })).thread;
  assert.deepEqual(['01a25778-ca8c-73f1-af50-1d826ce7aa34', '../fuera', 'a/b', 7].map(started), ['01a25778-ca8c-73f1-af50-1d826ce7aa34', '', '', '']);
});

test('la salida de Codex se lee por líneas sin guardarla entera', () => {
  const lines = [];
  const reader = lineReader((line) => lines.push(line));
  reader.push('{"a":1}\r\n{"b"');
  reader.push(':2}\nsin final');
  reader.end();
  assert.deepEqual(lines, ['{"a":1}', '{"b":2}', 'sin final']);
  // Una línea enorme (la salida de un comando que vuelca megas) se salta entera, y se sigue.
  const big = [];
  const r2 = lineReader((line) => big.push(line.length > 20 ? 'ENORME' : line));
  r2.push('antes\n');
  for (let i = 0; i < 9; i += 1) r2.push('x'.repeat(1024 * 1024));
  r2.push('resto de la enorme\ndespués\n');
  r2.end();
  assert.deepEqual(big, ['antes', 'después']);
});

test('con «Codex asesora», cada plan se critica antes de presentarlo, una vez por turno', async (t) => {
  const { review, calls, sent, records, busy, dir } = started(t);
  const answer = await review.onPlan('t1', { plan: '1. Crear la tabla de usuarios\n2. Añadir el formulario' });
  assert.equal(answer.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(answer.hookSpecificOutput.permissionDecisionReason, /falta el paso de las pruebas/);
  assert.match(answer.hookSpecificOutput.permissionDecisionReason, /Segunda opinión \(Codex\)/);
  assert.equal(calls[0].ask.cwd, dir);
  assert.match(calls[0].ask.prompt, /Petición del usuario:\nAñade un inicio de sesión/);
  assert.match(calls[0].ask.prompt, /1\. Crear la tabla de usuarios/);
  assert.equal(calls[0].ask.model, 'gpt-6.2-astra');
  assert.deepEqual(sent.map(([, , r]) => r.state), ['plan-running', 'plan-done']);
  assert.equal(records[0].external, true);
  assert.deepEqual(busy, [1, -1]);
  // Claude lo ajusta y lo vuelve a presentar: ya no se critica.
  assert.equal(await review.onPlan('t1', { plan: '1. Crear la tabla\n2. Pruebas\n3. Formulario' }), null);
  assert.equal(calls.length, 1);
});

test('la crítica del plan no se hace sin «Codex asesora», con claves en el plan o si Codex falla', async (t) => {
  const off = started(t, { enabled: false });
  assert.equal(await off.review.onPlan('t1', { plan: '1. Algo' }), null);
  assert.equal(off.calls.length, 0);
  const secret = started(t);
  assert.equal(await secret.review.onPlan('t1', { plan: `1. Poner password = "${'Hosp'}ital2024!" en config.js` }), null);
  assert.equal(secret.calls.length, 0);
  assert.deepEqual(secret.sent.map(([, , r]) => r.state), ['plan-secret']);
  const failing = started(t, { askCodex: () => ({ ok: false, text: '', failure: 'límite de uso', seconds: 3, aborted: false }) });
  assert.equal(await failing.review.onPlan('t1', { plan: '1. Algo' }), null);
  assert.deepEqual(failing.sent.map(([, , r]) => r.state), ['plan-running', 'plan-error']);
  const noLogin = started(t, { checkLogin: async () => false });
  assert.equal(await noLogin.review.onPlan('t1', { plan: '1. Algo' }), null);
  assert.equal(noLogin.calls.length, 0);
  assert.equal(await started(t).review.onPlan('t1', { plan: '   ' }), null); // sin plan
});

test('la segunda opinión responde con el análisis de Codex y le pide a Claude que lo contraste', async (t) => {
  const { review, calls, sent, records, busy, dir } = started(t);
  const text = await review.secondOpinion('t1', { pregunta: '¿Separo esto en dos servicios?', ambito: 'codigo', archivos: ['src/app.js'] });
  assert.match(text, /Segunda opinión de Codex \(gpt-6\.2-astra, razonamiento high, 12 s\)/); // de código, sin profundidad pedida: alto
  assert.match(text, /falta el paso de las pruebas/);
  assert.match(text, /no la sigas a ciegas/);
  assert.equal(calls[0].ask.cwd, dir);
  assert.match(calls[0].ask.prompt, /Ámbito: código/);
  assert.match(calls[0].ask.prompt, /- src\/app\.js/);
  assert.deepEqual(sent.map(([, , r]) => r.state), ['opinion-running', 'opinion-done']);
  assert.match(records[0].target, /Segunda opinión/);
  assert.deepEqual(busy, [1, -1]);
});

test('la segunda opinión no se pide sin pregunta, con claves, sin la cuenta de ChatGPT o si falla', async (t) => {
  const base = started(t);
  await assert.rejects(base.review.secondOpinion('t1', {}), /Falta la pregunta/);
  await assert.rejects(base.review.secondOpinion('t1', { pregunta: `La contraseña es password = "${'Hosp'}ital2024!"` }), /clave o contraseña/);
  await assert.rejects(base.review.secondOpinion('otra', { pregunta: 'x' }), /ya no está abierta/);
  assert.equal(base.calls.length, 0);
  await assert.rejects(started(t, { checkLogin: async () => false }).review.secondOpinion('t1', { pregunta: 'x' }), /cuenta de ChatGPT/);
  await assert.rejects(started(t, { usable: false }).review.secondOpinion('t1', { pregunta: 'x' }), /cuenta de ChatGPT/);
  const failing = started(t, { askCodex: () => ({ ok: false, text: '', failure: 'límite de uso', seconds: 3, aborted: false }) });
  await assert.rejects(failing.review.secondOpinion('t1', { pregunta: 'x' }), /no ha podido responder: límite de uso/);
  const cancelled = started(t, { askCodex: () => ({ ok: false, text: '', failure: '', seconds: 3, aborted: true }) });
  await assert.rejects(cancelled.review.secondOpinion('t1', { pregunta: 'x' }), /cancelado/);
});

test('con «Codex asesora» apagado no se le consulta nada a Codex', async (t) => {
  const off = started(t, { enabled: false });
  await assert.rejects(off.review.secondOpinion('t1', { pregunta: '¿Qué hago?' }), /apagado el asesoramiento/);
  assert.equal(await off.review.onPlan('t1', { plan: '1. Algo' }), null);
  assert.equal(off.calls.length, 0);
  assert.equal(off.records.length, 0);
  // Apagarlo vale al momento, también a mitad de turno.
  const on = started(t);
  on.review.enabled = false;
  await assert.rejects(on.review.secondOpinion('t1', { pregunta: 'x' }), /apagado/);
  assert.equal(await on.review.onPlan('t1', { plan: '1. Algo' }), null);
  assert.equal(on.calls.length, 0);
});

test('«Codex asesora» viene apagado: lo enciende el usuario si quiere usar Codex', () => {
  const make = (saved) => createReview({ tabs: new Tabs(), store: { get: (k, f) => (k in saved ? saved[k] : f), set: () => {} }, usable: () => true, codex: {}, send: () => {}, log: () => {}, logsDir: () => '' });
  assert.equal(make({}).enabled, false);
  assert.equal(make({ codexReview: false }).enabled, false);
  assert.equal(make({ codexReview: true }).enabled, true);
});

test('Codex trabaja aislado: sin la configuración ni las reglas del usuario, sin control del ordenador ni imágenes', () => {
  assert.ok(ISOLATED.includes('--ignore-user-config'));
  assert.ok(ISOLATED.includes('--ignore-rules'));
  for (const feature of ['computer_use', 'browser_use', 'apps', 'image_generation']) {
    assert.equal(ISOLATED[ISOLATED.indexOf(`features.${feature}=false`) - 1], '-c', feature); // con -c: si no existe en otra versión, se ignora
  }
  assert.ok(!ISOLATED.includes('--disable'));
});

test('con la instalación de npm, Codex se lanza sin cmd.exe', (t) => {
  const dir = tempDir(t);
  const cmd = path.join(dir, 'codex.cmd');
  fs.writeFileSync(cmd, '@echo off');
  assert.equal(launcher(cmd).shell, true); // sin su codex.js al lado: a través del intérprete
  const script = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, '');
  fs.writeFileSync(path.join(dir, 'node.exe'), '');
  assert.deepEqual(launcher(cmd), { command: path.join(dir, 'node.exe'), prefix: [script], shell: false });
  assert.deepEqual(launcher('C:\\x\\codex.exe'), { command: 'C:\\x\\codex.exe', prefix: [], shell: false });
});

test('las rutas de la segunda opinión también se miran por si llevan claves', async (t) => {
  const { review, calls } = started(t);
  await assert.rejects(review.secondOpinion('t1', { pregunta: '¿Está bien esta conexión?', archivos: [`postgres://admin:${'Hosp'}ital2024@10.0.0.5/db`] }), /clave o contraseña/);
  // Un carácter nulo no esconde una clave.
  await assert.rejects(review.secondOpinion('t1', { pregunta: `\0 password = "${'Hosp'}ital2024!"` }), /clave o contraseña/);
  assert.equal(calls.length, 0);
  const plan = started(t);
  plan.review.turnStarted('t1', 'x', '\0');
  assert.equal(await plan.review.onPlan('t1', { plan: `1. Poner password = "${'Hosp'}ital2024!"` }), null);
  assert.deepEqual(plan.sent.map(([, , r]) => r.state), ['plan-secret']);
});

test('si se cancela mientras se comprueba la cuenta, no se pregunta a Codex', async (t) => {
  const controller = new AbortController();
  const { review, calls, records } = started(t, { checkLogin: async () => { controller.abort(); return true; } });
  await assert.rejects(review.secondOpinion('t1', { pregunta: 'x' }, controller.signal), /cancelado/);
  assert.equal(calls.length, 0);
  assert.equal(records.length, 0);
});

test('el plan se critica en la carpeta en la que trabaja Claude, y uno demasiado grande se avisa', async (t) => {
  const { review, calls } = started(t);
  const other = tempDir(t);
  await review.onPlan('t1', { plan: '1. Algo', cwd: other });
  assert.equal(calls[0].ask.cwd, other);
  const big = started(t);
  assert.equal(await big.review.onPlan('t1', { plan: null, planTooBig: true }), null);
  assert.deepEqual(big.sent.map(([, , r]) => r), [{ state: 'plan-error', reason: 'big' }]);
  assert.equal(big.calls.length, 0);
});

test('al apagar «Codex asesora», lo que está en marcha se para y no se usa', async (t) => {
  const fixture = started(t, { askCodex: ({ signal }) => new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve({ ok: false, text: '', failure: '', seconds: 4, aborted: true }));
  }) });
  const pending = fixture.review.secondOpinion('t1', { pregunta: '¿Qué hago?' });
  await new Promise((r) => setTimeout(r, 20));
  fixture.review.enabled = false;
  await assert.rejects(pending, /apagado el asesoramiento de Codex mientras respondía/);
  // La crítica del plan, igual: no llega a Claude.
  const plan = started(t, { askCodex: ({ signal }) => new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve({ ok: false, text: '', failure: '', seconds: 4, aborted: true }));
  }) });
  const answer = plan.review.onPlan('t1', { plan: '1. Algo' });
  await new Promise((r) => setTimeout(r, 20));
  plan.review.enabled = false;
  assert.equal(await answer, null);
  assert.equal(plan.sent[plan.sent.length - 1][2].state, 'aborted');
});

test('los archivos que se le señalan a Codex se miran antes, y un YAML pegado también', async (t) => {
  const { review, dir, calls } = started(t);
  fs.writeFileSync(path.join(dir, 'config.yml'), `db:\n  password: ${'Kx9m'}P2vLq\n`);
  fs.writeFileSync(path.join(dir, 'grande.txt'), 'x'.repeat(3 * 1024 * 1024));
  fs.writeFileSync(path.join(dir, 'app.js'), 'const x = 1;\n');
  await assert.rejects(review.secondOpinion('t1', { pregunta: '¿Está bien la configuración?', archivos: ['app.js', 'config.yml'] }), /config\.yml lleva lo que parece una clave/);
  await assert.rejects(review.secondOpinion('t1', { pregunta: 'x', archivos: ['grande.txt'] }), /demasiado grande/);
  await assert.rejects(review.secondOpinion('t1', { pregunta: `Mira esto:\ndb:\n  password: ${'Kx9m'}P2vLq` }), /clave o contraseña/);
  assert.equal(calls.length, 0);
  await review.secondOpinion('t1', { pregunta: 'x', archivos: ['app.js', 'no-existe.js'] }); // limpio: sí
  assert.equal(calls.length, 1);
});

test('la segunda opinión se pide en la carpeta del agente que la pide', async (t) => {
  const { review, tabs, calls } = started(t);
  const other = tempDir(t);
  tabs.get('t1').cwd = tempDir(t); // un aviso posterior, de otro agente
  tabs.get('t1').opinionCwd = other;
  await review.secondOpinion('t1', { pregunta: 'x' });
  assert.equal(calls[0].ask.cwd, other);
});

test('de la configuración del usuario se conservan solo su almacén de sesión y su zona protegida de Windows', () => {
  const toml = ['model = "gpt-6.2-sol"', 'cli_auth_credentials_store = "keyring"', '', '[windows]', 'sandbox = "elevated"', '', '[mcp_servers.node_repl]', 'command = "x"', 'sandbox = "otro"'].join('\n');
  assert.equal(userSetting(toml, null, 'cli_auth_credentials_store'), 'keyring');
  assert.equal(userSetting(toml, 'windows', 'sandbox'), 'elevated');
  assert.equal(userSetting(toml, null, 'sandbox'), null); // fuera de [windows] no cuenta
  assert.equal(userSetting('', 'windows', 'sandbox'), null);
});

test('del uso de la cuenta de Codex se toma el límite semanal', () => {
  const week = { usedPercent: 7, windowDurationMins: 10080, resetsAt: 1795690311 };
  assert.deepEqual(limitsFrom({ ordinaryUsageAllowed: true, rateLimits: { primary: week, secondary: null, planType: 'prolite', rateLimitReachedType: null } }),
    { pct: 7, resetsAt: 1795690311000, windowMins: 10080, plan: 'prolite', reached: false, reachedWindow: null, other: null });
  // Con dos ventanas, la semanal es la principal aunque venga en segundo lugar.
  const five = { usedPercent: 40, windowDurationMins: 300, resetsAt: 1795600000 };
  const both = limitsFrom({ rateLimits: { primary: five, secondary: week, planType: 'plus' } });
  assert.equal(both.pct, 7);
  assert.equal(both.other.pct, 40);
  // Límite alcanzado, o uso no permitido.
  assert.equal(limitsFrom({ rateLimits: { primary: week, rateLimitReachedType: 'rate_limit_reached' } }).reached, true);
  // Agotada la de 5 horas: se dice cuándo se renueva esa, no la semanal.
  const full5 = limitsFrom({ rateLimits: { primary: { ...five, usedPercent: 100 }, secondary: week, rateLimitReachedType: 'rate_limit_reached' } });
  assert.deepEqual([full5.pct, full5.reachedWindow.windowMins, full5.reachedWindow.resetsAt], [7, 300, 1795600000000]);
  // Las dos agotadas: la renovación más tardía (la semanal).
  const both100 = limitsFrom({ rateLimits: { primary: { ...five, usedPercent: 100 }, secondary: { ...week, usedPercent: 100 }, rateLimitReachedType: 'rate_limit_reached' } });
  assert.equal(both100.reachedWindow.windowMins, 10080);
  assert.equal(limitsFrom({ ordinaryUsageAllowed: false, rateLimits: { primary: week } }).reached, true);
  // Sin datos.
  assert.equal(limitsFrom(null), null);
  assert.equal(limitsFrom({ rateLimits: { primary: null, secondary: null } }), null);
  assert.equal(limitsFrom({ rateLimitsByLimitId: { codex: { primary: week } } }).pct, 7);
});

test('se reconoce cuando a Codex le bloquean la lectura, contando comandos y no frases', () => {
  const rejected = '2026-11-22T13:59:27Z ERROR codex_core::tools::router: error=exec_command failed: CreateProcess { message: "Rejected(git status) rejected: blocked by policy" }';
  assert.deepEqual(accessReport('', rejected), { blocked: true, partial: false });
  // Unos sí y otros no: lectura parcial.
  assert.deepEqual(accessReport('', `${rejected}\nexec\ngit diff in C:\\x\n succeeded in 52ms:\n`), { blocked: false, partial: true });
  // Registro JSON: un acceso denegado, sin nada que funcione.
  const denied = JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', exit_code: 1, aggregated_output: "Access to the path 'C:\\x\\suma.js' is denied." } });
  assert.deepEqual(accessReport(denied, ''), { blocked: true, partial: false });
  // Leer un archivo (o un diff) que dice «blocked by policy» no es un bloqueo.
  const read = JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', exit_code: 0, aggregated_output: 'const DENIED = /blocked by policy|is denied/;' } });
  const message = JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Nada fue blocked by policy.' } });
  assert.deepEqual(accessReport(`${read}\n${message}`, 'warning: unable to access ignore: Permission denied'), { blocked: false, partial: false });
});

test('en Windows se sabe si Codex tiene configurada su zona protegida', (t) => {
  const home = tempDir(t);
  const before = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(() => { if (before === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = before; });
  if (process.platform !== 'win32') { assert.equal(sandboxConfigured(), true); return; }
  assert.equal(sandboxConfigured(), false); // sin config.toml
  fs.writeFileSync(path.join(home, 'config.toml'), 'model = "x"\n');
  assert.equal(sandboxConfigured(), false);
  fs.writeFileSync(path.join(home, 'config.toml'), 'model = "x"\n[windows]\nsandbox = "elevated"\n');
  assert.equal(sandboxConfigured(), true);
});

test('si Codex no puede leer el proyecto, se avisa y no se da nada por bueno', async (t) => {
  // Revisión: no se da por revisada.
  const dir = gitRepo(t);
  const rev = makeReview(t, { result: { ok: true, code: 0, text: 'Repository reads were blocked, so I could not inspect the changes.', log: 'rejected: blocked by policy', seconds: 9, aborted: false, blocked: true } });
  rev.tabs.ensure('t1').folder = dir;
  rev.review.turnStarted('t1', 'Cambia a');
  rev.review.toolUsed('t1', 'Edit', 'a.js', dir);
  rev.review.willReview('t1', { event: 'Stop' });
  assert.equal(await rev.review.onStop('t1', { event: 'Stop' }), null);
  assert.equal(rev.sent[rev.sent.length - 1][2].state, 'blocked');
  // Plan: pasa sin crítica.
  const blockedAsk = () => ({ ok: true, text: 'No pude leer nada.', seconds: 5, aborted: false, blocked: true });
  const plan = started(t, { askCodex: blockedAsk });
  assert.equal(await plan.review.onPlan('t1', { plan: '1. Algo' }), null);
  assert.deepEqual(plan.sent.map(([, , r]) => r.state), ['plan-running', 'blocked']);
  // Segunda opinión: se le dice a Claude que Codex no ha visto el código.
  const op = started(t, { askCodex: blockedAsk });
  const text = await op.review.secondOpinion('t1', { pregunta: '¿Qué hago?' });
  assert.match(text, /^Aviso: Codex no ha podido leer los archivos del proyecto/);
  assert.ok(op.sent.some(([, , r]) => r.state === 'blocked'));
});

test('hallazgos sin haber podido leer el proyecto llevan aviso; una lectura parcial, no', async (t) => {
  const dir = gitRepo(t);
  const run = async (extra) => {
    const fx = makeReview(t, { result: { ok: true, code: 0, text: SAMPLE, log: '', seconds: 20, aborted: false, ...extra } });
    fx.tabs.ensure('t1').folder = dir;
    fx.review.turnStarted('t1', 'Cambia a');
    fx.review.toolUsed('t1', 'Edit', 'a.js', dir);
    fx.review.willReview('t1', { event: 'Stop' });
    return { answer: await fx.review.onStop('t1', { event: 'Stop' }), fx };
  };
  const blocked = await run({ blocked: true });
  assert.match(blocked.answer.reason, /^Aviso: Codex no ha podido leer parte del proyecto \(se le ha denegado el acceso/);
  assert.match(blocked.answer.reason, /\[P1\] Await transcript reads/);
  assert.equal(blocked.fx.sent[blocked.fx.sent.length - 1][2].partial, true);
  // Algún comando rechazado y otros bien: habitual, solo al registro.
  const partial = await run({ partial: true });
  assert.ok(!/^Aviso/.test(partial.answer.reason));
  assert.equal(partial.fx.sent[partial.fx.sent.length - 1][2].partial, false);
  assert.match(partial.fx.logs.join('\n'), /pudo leer el proyecto por otra vía/);
});

test('una segunda opinión bloqueada sin respuesta explica el bloqueo', async (t) => {
  const fx = started(t, { askCodex: () => ({ ok: false, text: '', failure: '', seconds: 6, aborted: false, blocked: true }) });
  await assert.rejects(fx.review.secondOpinion('t1', { pregunta: '¿Qué hago?' }), /no ha podido leer el proyecto \(se le ha denegado el acceso a los archivos\)/);
  assert.ok(fx.sent.some(([, , r]) => r.state === 'blocked' && r.op === 'opinion'));
  // Los avisos de bloqueo dicen de qué operación son.
  const plan = started(t, { askCodex: () => ({ ok: true, text: 'x', seconds: 5, aborted: false, blocked: true }) });
  await plan.review.onPlan('t1', { plan: '1. Algo' });
  assert.equal(plan.sent[plan.sent.length - 1][2].op, 'plan');
});

test('cada segunda opinión lleva en el indicador el icono de lo que es', async (t) => {
  const { review, tabs, shown } = makeReview(t, { askCodex: async () => ({ ok: true, text: 'Vale.', seconds: 1, aborted: false }) });
  tabs.ensure('t1').folder = tempDir(t);
  for (const [scope, label] of [
    ['seguridad', 'segunda opinión de seguridad · security'], ['plan', 'segunda opinión de un plan · plan'],
    ['codigo', 'segunda opinión · opinion'], ['flujo', 'segunda opinión · opinion'], ['problema', 'segunda opinión · opinion'],
  ]) {
    shown.length = 0;
    await review.secondOpinion('t1', { pregunta: '¿Cómo lo ves?', ambito: scope });
    assert.deepEqual(shown, [label, label], scope); // al empezar y al acabar
  }
});

test('una segunda opinión larga tiene su tiempo y, si aun así no acaba, se dice por qué', async (t) => {
  const ask = async (extra) => {
    const scene = makeReview(t, { askCodex: async () => ({ ok: false, text: '', failure: '', seconds: 1200, aborted: false, ...extra }) });
    scene.tabs.ensure('t1').folder = tempDir(t);
    return scene;
  };
  const late = await ask({ timedOut: true });
  await assert.rejects(late.review.secondOpinion('t1', { pregunta: '¿Cómo lo ves?' }), /Codex ha tardado más de 20 minutos y se ha parado.*más concreta/);
  assert.equal(late.calls[0].ask.timeout, OPINION_TIMEOUT);
  assert.deepEqual(late.busy, [1, -1]); // y el indicador se apaga
  // Si la para el usuario, se dice eso.
  await assert.rejects((await ask({ aborted: true })).review.secondOpinion('t1', { pregunta: 'x' }), /se ha cancelado/);
});

test('con un modelo de Codex más nuevo, la revisión, la crítica del plan y la opinión lo usan y lo dicen', async (t) => {
  const dir = gitRepo(t);
  let now = 'gpt-6.3-astra';
  const { review, tabs, records, calls, logsDir } = makeReview(t, { model: () => now });
  assert.equal(review.MODEL, 'gpt-6.3-astra'); // lo que enseña el botón «Codex asesora»
  tabs.ensure('t1').folder = dir;
  review.turnStarted('t1', 'Cambia a');
  review.toolUsed('t1', 'Edit');
  assert.equal(review.willReview('t1', { event: 'Stop' }), true);
  const answer = await review.onStop('t1', { event: 'Stop', cwd: dir }, new AbortController().signal);
  assert.equal(calls[0].model, 'gpt-6.3-astra');
  assert.match(answer.reason, /Codex \(gpt-6\.3-astra, razonamiento medium\)/);
  assert.match(records[0].detail, /^gpt-6\.3-astra · /); // lo que consta en «Log»
  const saved = fs.readdirSync(logsDir).find((n) => n.startsWith('revision-codex-'));
  assert.match(fs.readFileSync(path.join(logsDir, saved), 'utf8'), /Modelo: gpt-6\.3-astra/);
  const text = await review.secondOpinion('t1', { pregunta: '¿Lo separo?', ambito: 'codigo' });
  assert.match(text, /Segunda opinión de Codex \(gpt-6\.3-astra, /);
  assert.equal(calls.at(-1).ask.model, 'gpt-6.3-astra');
  // Si el modelo cambia a mitad de una consulta, esa consulta dice el que ha usado de verdad.
  const slow = makeReview(t, { model: () => now, askCodex: async () => { now = 'gpt-7-astra'; return { ok: true, text: 'ok', seconds: 3, aborted: false }; } });
  slow.tabs.ensure('t1').folder = dir;
  now = 'gpt-6.3-astra';
  assert.match(await slow.review.secondOpinion('t1', { pregunta: '¿Y esto?', ambito: 'codigo' }), /Codex \(gpt-6\.3-astra, /);
  assert.equal(slow.review.MODEL, 'gpt-7-astra'); // la siguiente ya irá con el nuevo
});

test('si el modelo de ahora no admite el esfuerzo que tocaba, se pide uno que admita y es el que se dice', async (t) => {
  const dir = gitRepo(t);
  const asked = [];
  const fitEffort = (model, effort) => { asked.push([model, effort]); return effort === 'low' ? 'low' : 'medium'; };
  const { review, tabs, records, calls } = makeReview(t, { model: () => 'gpt-7-luna', fitEffort });
  tabs.ensure('t1').folder = dir;
  const text = await review.secondOpinion('t1', { pregunta: '¿Es seguro guardar así la sesión?', ambito: 'seguridad' });
  assert.deepEqual(asked[0], ['gpt-7-luna', 'xhigh']); // de seguridad: se quería el máximo
  assert.equal(calls[0].ask.effort, 'medium');
  assert.match(text, /Codex \(gpt-7-luna, razonamiento medium, /);
  assert.match(records[0].detail, /^gpt-7-luna · medium · /);
  review.turnStarted('t1', 'Cambia a');
  review.toolUsed('t1', 'Edit');
  assert.equal(review.willReview('t1', { event: 'Stop' }), true);
  const answer = await review.onStop('t1', { event: 'Stop', cwd: dir }, new AbortController().signal);
  assert.equal(calls.at(-1).effort, 'medium');
  assert.match(answer.reason, /Codex \(gpt-7-luna, razonamiento medium\)/);
});
