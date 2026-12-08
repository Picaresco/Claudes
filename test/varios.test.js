// Módulos pequeños: guardado del estado, conversaciones, servidor MCP y plugins incluidos.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Store } = require('../src/main/store');
const sessions = require('../src/main/sessions');
const { createMcp } = require('../src/main/mcp');
const { tempDir } = require('./helpers');

test('Store guarda, recupera y aparta un archivo dañado', (t) => {
  const file = path.join(tempDir(t), 'sub', 'state.json');
  const store = new Store(file);
  assert.equal(store.get('x', 'defecto'), 'defecto');
  store.set('x', { a: 1 });
  store.flush();
  assert.deepEqual(new Store(file).get('x'), { a: 1 });
  fs.writeFileSync(file, '{ roto');
  const again = new Store(file);
  assert.deepEqual(again.get('x', null), { a: 1 }); // lo recupera de la copia buena (estado.test.js)…
  assert.equal(fs.readFileSync(file.replace(/\.json$/, '.corrupt.json'), 'utf8'), '{ roto'); // …sin perder el dañado
});

test('plan decide con qué conversación arranca una pestaña', (t) => {
  const cfg = tempDir(t);
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfg;
  t.after(() => { if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before; });
  const cwd = path.join(cfg, 'Mi proyecto');
  const dir = path.join(cfg, 'projects', path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const old = '11111111-1111-4111-8111-111111111111';
  const recent = '22222222-2222-4222-8222-222222222222';
  fs.writeFileSync(path.join(dir, `${old}.jsonl`), '');
  fs.writeFileSync(path.join(dir, `${recent}.jsonl`), '');
  fs.writeFileSync(path.join(dir, 'notas.txt'), ''); // no es una conversación
  const past = Date.now() / 1000 - 3600;
  fs.utimesSync(path.join(dir, `${old}.jsonl`), past, past);

  // La propia de la pestaña, si existe y no está abierta en otra.
  assert.deepEqual(sessions.plan({ cwd, sessionId: old, mode: 'resume' }), { args: ['--resume', old], sessionId: old, resumed: true });
  assert.equal(sessions.plan({ cwd, sessionId: old, mode: 'resume', exclude: [old] }).resumed, false);
  assert.equal(sessions.plan({ cwd, sessionId: '33333333-3333-4333-8333-333333333333', mode: 'resume' }).resumed, false);
  // «Continuar»: la más reciente que no esté en uso.
  assert.equal(sessions.plan({ cwd, mode: 'continue' }).sessionId, recent);
  assert.equal(sessions.plan({ cwd, mode: 'continue', exclude: [recent] }).sessionId, old);
  // Nueva: un identificador propio.
  const fresh = sessions.plan({ cwd, mode: 'new' });
  assert.equal(fresh.resumed, false);
  assert.deepEqual(fresh.args, ['--session-id', fresh.sessionId]);
  assert.match(fresh.sessionId, /^[0-9a-f-]{36}$/);
  // Una carpeta sin conversaciones.
  assert.equal(sessions.plan({ cwd: path.join(cfg, 'otra'), mode: 'continue' }).resumed, false);
});

test('el servidor MCP atiende lo necesario para ofrecer herramientas', async () => {
  const tools = [{ name: 'saludar', description: 'Saluda', inputSchema: { type: 'object' } }];
  const handle = createMcp({
    name: 'prueba', version: '1.0.0', tools,
    callTool: async (tabId, name, args) => { if (args.falla) throw new Error('no puedo'); return `hola ${args.quien} desde ${tabId}`; },
  });
  const call = (body) => handle('t1', body);
  const init = await call({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  assert.equal(init.json.result.protocolVersion, '2025-03-26');
  assert.equal(init.json.result.serverInfo.name, 'prueba');
  assert.deepEqual((await call({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json.result.tools, tools);
  const ok = await call({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'saludar', arguments: { quien: 'Ana' } } });
  assert.deepEqual(ok.json.result, { content: [{ type: 'text', text: 'hola Ana desde t1' }], isError: false });
  // Un fallo de la herramienta es un resultado que Claude puede leer, no un error del protocolo.
  const bad = await call({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'saludar', arguments: { falla: true } } });
  assert.equal(bad.json.result.isError, true);
  assert.equal((await call({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'otra' } })).json.error.code, -32602);
  assert.equal((await call({ jsonrpc: '2.0', id: 6, method: 'no/existe' })).json.error.code, -32601);
  assert.deepEqual(await call({ jsonrpc: '2.0', method: 'notifications/initialized' }), { status: 202 }); // aviso: sin respuesta
  const batch = await call([{ jsonrpc: '2.0', id: 7, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/x' }]);
  assert.equal(batch.json.length, 1);
});

test('el servidor MCP mira la lista de herramientas en cada consulta y avisa de la cancelación', async () => {
  let images = false;
  const seen = [];
  const handle = createMcp({
    name: 'prueba', version: '1.0.0',
    tools: () => [{ name: 'opinion' }, ...(images ? [{ name: 'imagen' }] : [])],
    callTool: async (tabId, name, args, signal) => { seen.push([name, signal]); return 'ok'; },
  });
  const list = async () => (await handle('t1', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json.result.tools.map((x) => x.name);
  assert.deepEqual(await list(), ['opinion']);
  assert.equal((await handle('t1', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'imagen' } })).json.error.code, -32602);
  images = true;
  assert.deepEqual(await list(), ['opinion', 'imagen']);
  // Si la conexión ya se ha cortado, la herramienta recibe la señal de cancelación activada.
  const controller = new AbortController();
  controller.abort();
  await handle('t1', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'opinion', arguments: {} } }, controller.signal);
  assert.equal(seen[0][1].aborted, true);
});

test('el servidor MCP para una herramienta si el cliente avisa de que la cancela', async () => {
  let signal;
  const handle = createMcp({
    name: 'prueba', version: '1.0.0', tools: [{ name: 'lenta' }],
    callTool: (tabId, name, args, s) => new Promise((resolve) => { signal = s; s.addEventListener('abort', () => resolve('parada')); }),
  });
  const pending = handle('t1', { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'lenta', arguments: {} } });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(await handle('t2', { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 9 } }), { status: 202 }); // otra pestaña: no
  assert.equal(signal.aborted, false);
  assert.deepEqual(await handle('t1', { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 9 } }), { status: 202 });
  assert.equal(signal.aborted, true);
  assert.equal((await pending).json.result.content[0].text, 'parada');
});

test('el plugin explicativo incluido está completo y su texto se puede leer', () => {
  const dir = path.join(__dirname, '..', 'src', 'plugins', 'explanatory-output-style');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.claude-plugin', 'plugin.json'), 'utf8')).name, 'explanatory-output-style');
  const hooks = JSON.parse(fs.readFileSync(path.join(dir, 'hooks', 'hooks.json'), 'utf8'));
  assert.match(hooks.hooks.SessionStart[0].hooks[0].command, /session-start\.sh/);
  const script = fs.readFileSync(path.join(dir, 'hooks-handlers', 'session-start.sh'), 'utf8');
  assert.ok(!script.includes('\r'), 'el script de bash tiene que llevar finales de línea LF');
  // Lo mismo que hace main.js para dar el estilo explicativo con el hook.
  const json = /<<\s*'EOF'\s*\n([\s\S]*?)\nEOF/.exec(script);
  assert.match(JSON.parse(json[1]).hookSpecificOutput.additionalContext, /★ Insight/);
});

test('el plugin de diseño incluido está completo, con su skill y su licencia', () => {
  const dir = path.join(__dirname, '..', 'src', 'plugins', 'frontend-design');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.claude-plugin', 'plugin.json'), 'utf8')).name, 'frontend-design');
  const skill = fs.readFileSync(path.join(dir, 'skills', 'frontend-design', 'SKILL.md'), 'utf8');
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skill);
  assert.ok(head, 'la skill tiene que empezar con su cabecera');
  assert.match(head[1], /^name: frontend-design$/m);
  assert.match(head[1], /^description: .{20,}$/m); // con ella decide Claude cuándo usarla
  assert.match(fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8'), /Apache License/);
});

test('«Continuar» no retoma la conversación de otra carpeta de nombre parecido', (t) => {
  // Claude Code guarda juntas las de «mi-app» y «mi.app» (cambia por «-» lo que no es letra ni cifra);
  // cada conversación apunta su carpeta en sus líneas ("cwd").
  const cfg = tempDir(t);
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfg;
  t.after(() => { if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before; });
  const mine = path.join(cfg, 'mi-app');
  const other = path.join(cfg, 'mi.app');
  const dir = path.join(cfg, 'projects', path.resolve(mine).replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const [own, theirs, bare] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
  const line = (cwd) => `${JSON.stringify({ type: 'user', cwd, message: { content: 'hola' } })}\n`;
  fs.writeFileSync(path.join(dir, `${own}.jsonl`), line(mine));
  fs.writeFileSync(path.join(dir, `${theirs}.jsonl`), line(other)); // la más reciente, pero de la otra carpeta
  fs.writeFileSync(path.join(dir, `${bare}.jsonl`), ''); // sin apuntar carpeta: como hasta ahora, vale
  const at = (name, ago) => { const time = Date.now() / 1000 - ago; fs.utimesSync(path.join(dir, `${name}.jsonl`), time, time); };
  at(own, 600); at(bare, 1200); at(theirs, 0);
  assert.equal(sessions.plan({ cwd: mine, mode: 'continue' }).sessionId, own);
  assert.equal(sessions.plan({ cwd: other, mode: 'continue' }).sessionId, theirs);
  assert.equal(sessions.plan({ cwd: mine, mode: 'continue', exclude: [own] }).sessionId, bare);
  // Escrita con otras mayúsculas o con la barra al final, es la misma carpeta (en Windows).
  if (process.platform === 'win32') assert.equal(sessions.plan({ cwd: mine.toUpperCase() + path.sep, mode: 'continue' }).sessionId, own);
});

test('«Continuar» mira la carpeta de la conversación aunque la apunte lejos del principio', (t) => {
  const cfg = tempDir(t);
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfg;
  t.after(() => { if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before; });
  const mine = path.join(cfg, 'mi-app');
  const dir = path.join(cfg, 'projects', path.resolve(mine).replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const theirs = '22222222-2222-4222-8222-222222222222';
  const long = `${JSON.stringify({ type: 'summary', summary: 'x'.repeat(300 * 1024) })}\n`; // una primera línea larga, sin carpeta
  fs.writeFileSync(path.join(dir, `${theirs}.jsonl`), `${long}${JSON.stringify({ type: 'user', cwd: path.join(cfg, 'mi.app') })}\n`);
  assert.equal(sessions.plan({ cwd: mine, mode: 'continue' }).resumed, false);
  assert.equal(sessions.plan({ cwd: path.join(cfg, 'mi.app'), mode: 'continue' }).sessionId, theirs);
});

test('«Continuar» no retoma una conversación enorme de la que no llega a saberse la carpeta', (t) => {
  const cfg = tempDir(t);
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfg;
  t.after(() => { if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before; });
  const mine = path.join(cfg, 'mi-app');
  const dir = path.join(cfg, 'projects', path.resolve(mine).replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const huge = '22222222-2222-4222-8222-222222222222';
  const filler = `${JSON.stringify({ type: 'summary', summary: 'x'.repeat(1024 * 1024) })}\n`;
  const fd = fs.openSync(path.join(dir, `${huge}.jsonl`), 'w');
  for (let i = 0; i < 17; i += 1) fs.writeSync(fd, filler); // 17 MB sin apuntar carpeta
  fs.writeSync(fd, `${JSON.stringify({ type: 'user', cwd: path.join(cfg, 'mi.app') })}\n`);
  fs.closeSync(fd);
  assert.equal(sessions.plan({ cwd: mine, mode: 'continue' }).resumed, false);
});

test('«Continuar» sí retoma una conversación que mide justo el tope y acaba sin salto de línea', (t) => {
  const cfg = tempDir(t);
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfg;
  t.after(() => { if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before; });
  const mine = path.join(cfg, 'mi-app');
  const dir = path.join(cfg, 'projects', path.resolve(mine).replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const exact = '44444444-4444-4444-8444-444444444444';
  const TOP = 16 * 1024 * 1024;
  const empty = JSON.stringify({ cwd: mine, message: '' }).length;
  const whole = JSON.stringify({ cwd: mine, message: 'x'.repeat(TOP - empty) }); // una sola línea, entera, de 16 MB justos
  assert.equal(Buffer.byteLength(whole), TOP);
  fs.writeFileSync(path.join(dir, `${exact}.jsonl`), whole);
  assert.equal(sessions.plan({ cwd: mine, mode: 'continue' }).sessionId, exact);
  // Un byte más y ya no se sabe (como antes).
  fs.writeFileSync(path.join(dir, `${exact}.jsonl`), `${JSON.stringify({ type: 'summary', summary: 'x'.repeat(TOP) })}\n${JSON.stringify({ cwd: mine })}`);
  assert.equal(sessions.plan({ cwd: mine, mode: 'continue' }).resumed, false);
});

test('«Continuar»: la carpeta de una conversación es la de su línea, no una que aparezca dentro', (t) => {
  const cfg = tempDir(t);
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfg;
  t.after(() => { if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before; });
  const mine = path.join(cfg, 'repo');
  const dir = path.join(cfg, 'projects', path.resolve(mine).replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const only = '11111111-1111-4111-8111-111111111111';
  fs.writeFileSync(path.join(dir, `${only}.jsonl`), `${JSON.stringify({ toolUseResult: { cwd: path.join(cfg, 'tmp') }, cwd: mine })}\n`);
  assert.equal(sessions.plan({ cwd: mine, mode: 'continue' }).sessionId, only);
});
