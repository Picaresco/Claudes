const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const { HookServer, jsonField, toolInputSummary } = require('../src/main/hooks');
const { OPINION_TIMEOUT } = require('../src/main/review');
const { ANSWER_TIMEOUT, GENERATE_TIMEOUT } = require('../src/main/codex');
const { tempDir, waitFor } = require('./helpers');

test('jsonField lee un valor de un JSON cortado', () => {
  const text = '{"session_id":"abc","tool_name":"Read","tool_input":{"file_path":"C:\\\\x \\"y\\".txt","n":[1,{"a":2}]},"tool_response":"aaaaaaaa';
  assert.equal(jsonField(text, 'session_id'), 'abc');
  assert.deepEqual(jsonField(text, 'tool_input'), { file_path: 'C:\\x "y".txt', n: [1, { a: 2 }] });
  assert.equal(jsonField(text, 'tool_response'), undefined); // cortado: no está entero
  assert.equal(jsonField(text, 'no_esta'), undefined);
});

test('toolInputSummary se queda con lo que necesita el registro', () => {
  assert.deepEqual(toolInputSummary('Read', { file_path: 'a.txt', offset: 5 }), { file: 'a.txt', pages: '', offset: 5, limit: null });
  assert.deepEqual(toolInputSummary('Bash', { command: 'ls', run_in_background: true }), { command: 'ls' });
  assert.deepEqual(toolInputSummary('WebSearch', { query: 'x' }), { query: 'x' });
  assert.equal(toolInputSummary('mcp__s__t', { a: 'b'.repeat(20000) }).summary.length, 8000); // netlog.js tapa las claves y recorta
  assert.deepEqual(toolInputSummary('Edit', { file_path: 'a.js', old_string: 'x' }), { file: 'a.js' }); // de lo editado, solo el archivo
  assert.equal(toolInputSummary('TodoWrite', { todos: [] }), null);
  assert.equal(toolInputSummary('Read', null), null);
});

async function startServer(t) {
  const events = [];
  const server = new HookServer(path.join(tempDir(t), 'hooks'), (tabId, event) => events.push({ tabId, ...event }));
  await server.start();
  t.after(() => server.stop());
  const settings = JSON.parse(fs.readFileSync(server.settingsFile('t1', { language: 'spanish' }), 'utf8'));
  const urlOf = (event) => settings.hooks[event][0].hooks[0].url;
  const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { server, events, settings, urlOf, post };
}

test('el archivo de ajustes lleva los hooks y los ajustes extra', async (t) => {
  const { settings, server } = await startServer(t);
  assert.equal(settings.language, 'spanish');
  for (const event of ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'StopFailure', 'PermissionRequest']) {
    assert.match(settings.hooks[event][0].hooks[0].url, new RegExp(`^http://127\\.0\\.0\\.1:${server.port}/hook/[a-f0-9]{32}/t1/${event}$`));
  }
});

test('la petición de cierre se reconoce aunque vaya detrás de un mensaje muy largo', async (t) => {
  const { events, urlOf, post } = await startServer(t);
  const close = 'Voy a cerrar esta sesión ahora. No continúes con la tarea…';
  const prompts = [`${'lo que tenía a medias '.repeat(1000)}${close}`, close, 'Voy a cerrar la ventana', ''];
  for (const prompt of prompts) await post(urlOf('UserPromptSubmit'), { session_id: 's1', prompt });
  await post(urlOf('PostToolUse'), { session_id: 's1', tool_name: 'Read', prompt: close }); // otro aviso, no
  await waitFor(() => events.length === 5);
  assert.deepEqual(events.map((e) => e.wrapUp), [true, true, false, false, false]);
  assert.ok(!events[0].request.includes('Voy a cerrar')); // lo recortado no llega a ella
});

test('un aviso de hook llega con lo que interesa y sin token no se atiende', async (t) => {
  const { events, urlOf, post, server } = await startServer(t);
  const res = await post(urlOf('PostToolUse'), {
    session_id: 's1', tool_name: 'Bash', tool_input: { command: 'npm test', run_in_background: true }, tool_use_id: 'tu1', tool_response: { stdout: 'ok', stderr: 'aviso', interrupted: false },
  });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), ''); // sin nada que decir
  await waitFor(() => events.length === 1);
  assert.deepEqual({ ...events[0], size: null }, {
    tabId: 't1', event: 'PostToolUse', sessionId: 's1', notificationType: null, message: null,
    toolName: 'Bash', fromAgent: false, toolInput: { command: 'npm test' }, background: true, backgroundTask: null, backgroundStart: null, backgroundList: null, backgroundQuiet: [], crons: null, stoppedTask: null, finishedTasks: [], size: null, prompt: null, request: null, wrapUp: false, plan: null, planTooBig: false, cwd: null, stopHookActive: false, source: null, reason: null, readCut: false,
    // Para «pruebas antes de terminar»: qué llamada es y, de una orden, cómo ha ido.
    toolUseId: 'tu1', relayed: false, shell: { command: 'npm test', output: 'ok\naviso', interrupted: false, partial: false },
    // Para el panel «Actividad».
    narr: { diff: null, tests: null, input: { command: 'npm test', description: '' }, task: null, agentId: null, agentType: null, transcript: null, last: null, asks: null, error: null, interrupted: false, leftRunning: null, running: null },
  });
  assert.ok(events[0].size > 0);
  const bad = await post(`http://127.0.0.1:${server.port}/hook/${'0'.repeat(32)}/t1/Stop`, {});
  assert.equal(bad.status, 404);
  assert.equal(events.length, 1);
});

test('los cambios del plan que hace la extensión se reconocen, y llegan igual', async (t) => {
  const { events, urlOf, post } = await startServer(t);
  const task = { tool_input: { subject: 'Uno' }, tool_response: { task: { id: '1', subject: 'Uno' } } };
  const calls = [
    ['TaskCreate', 'toolu_plugin_d12c'], ['TaskCreate', 'toolu_014k'], ['TaskUpdate', 'toolu_plugin_ed24'],
    ['Bash', 'toolu_plugin_03bd'], // otra cosa que haga una extensión del usuario: cuenta
    ['TaskCreate', undefined],
  ];
  for (const [name, id] of calls) await post(urlOf('PostToolUse'), { session_id: 's1', tool_name: name, tool_use_id: id, ...task });
  await waitFor(() => events.length === calls.length);
  assert.deepEqual(events.map((e) => e.relayed), [true, false, true, false, false]);
  assert.deepEqual(events[0].narr.task, { id: '1', subject: 'Uno', status: 'pending' }); // el plan ya la puede apuntar
});

test('de un aviso enorme se lee el principio', async (t) => {
  const { events, urlOf, post } = await startServer(t);
  await post(urlOf('PostToolUse'), { session_id: 's2', tool_name: 'Read', tool_input: { file_path: 'grande.txt' }, tool_response: 'x'.repeat(200 * 1024) });
  await waitFor(() => events.length === 1);
  assert.equal(events[0].sessionId, 's2');
  assert.deepEqual(events[0].toolInput.file, 'grande.txt');
  assert.ok(events[0].size > 200 * 1024);
  assert.equal(events[0].shell, null);
});

test('el resultado de una orden se lee entero aunque sea grande', async (t) => {
  const { events, urlOf, post } = await startServer(t);
  const input = { command: 'npm test; git status' };
  // Más de lo que se guarda de un aviso normal: el resumen de las pruebas va al final.
  await post(urlOf('PostToolUse'), { session_id: 's3', tool_name: 'Bash', tool_input: input, tool_response: { stdout: `${'línea de relleno\n'.repeat(12000)}ℹ fail 1`, stderr: '' }, tool_use_id: 'tu9' });
  await waitFor(() => events.length === 1);
  assert.equal(events[0].toolUseId, 'tu9');
  assert.equal(events[0].shell.command, 'npm test; git status');
  assert.equal(events[0].shell.partial, false);
  assert.ok(events[0].shell.output.endsWith('ℹ fail 1'));
  assert.equal(events[0].shell.output.length, 8000);
  // Y si es descomunal, se sabe que falta: no se da por buena una salida que no se ha visto.
  await post(urlOf('PostToolUse'), { session_id: 's3', tool_name: 'Bash', tool_input: input, tool_response: { stdout: 'x'.repeat(1200 * 1024), stderr: '' }, tool_use_id: 'tu10' });
  await waitFor(() => events.length === 2);
  assert.deepEqual(events[1].shell, { command: 'npm test; git status', output: '', interrupted: false, partial: true });
});

test('la respuesta al hook lleva el contexto adicional, y el modo de pruebas bloquea los mensajes', async (t) => {
  const { server, urlOf, post } = await startServer(t);
  server.respond = (tabId, event) => (event === 'UserPromptSubmit' ? { hookSpecificOutput: { hookEventName: event, additionalContext: `hola ${tabId}` } } : null);
  const res = await post(urlOf('UserPromptSubmit'), { session_id: 's', prompt: 'x' });
  assert.equal((await res.json()).hookSpecificOutput.additionalContext, 'hola t1');
  assert.equal(await (await post(urlOf('Stop'), {})).text(), '');
  server.blockPrompts = true;
  assert.equal((await (await post(urlOf('UserPromptSubmit'), { prompt: 'x' })).json()).decision, 'block');
});

test('se sabe si una herramienta MCP ha pasado a segundo plano y si un aviso es de un agente', async (t) => {
  const { events, urlOf, post } = await startServer(t);
  const text = 'MCP tool "claudhome-codex/segunda_opinion" is still running after 120s. It was moved to the background as task kg5u2vuqf and keeps running; you\'ll receive a notification with the result when it completes.';
  const call = { tool_name: 'mcp__claudhome-codex__segunda_opinion' };
  const answer = [{ type: 'text', text: `Segunda opinión de Codex (gpt-6.2-astra, razonamiento high, 63 s):\n\nRevisa esto: ${text}` }];
  for (const payload of [
    { ...call, tool_response: [{ type: 'text', text }] },
    { ...call, tool_response: { content: [{ type: 'text', text }] } },
    { ...call, tool_response: text },
    { ...call, tool_response: answer }, // Codex lo cita en su respuesta
    { tool_name: 'Read', tool_response: text }, // no es una herramienta MCP
    { tool_name: 'mcp__otro__segunda_opinion', tool_response: text }, // ni de otro servidor
    { tool_name: 'mcp__claudhome-codex__capturar_pantalla', tool_response: text }, // las capturas no las hace Codex
    { tool_name: 'mcp__claudhome-codex__generar_imagen', tool_response: text },
    { ...call, tool_input: { pregunta: 'x'.repeat(200 * 1024) }, tool_response: [{ type: 'text', text }] }, // una pregunta enorme
    { ...call, agent_id: 'a1' },
    { tool_name: 'TaskStop', tool_input: { task_id: 'kg5u2vuqf' } },
  ]) await post(urlOf('PostToolUse'), JSON.stringify(payload));
  assert.deepEqual(events.map((e) => e.backgroundTask), ['kg5u2vuqf', 'kg5u2vuqf', 'kg5u2vuqf', null, null, null, null, 'kg5u2vuqf', 'kg5u2vuqf', null, null]);
  assert.deepEqual(events.map((e) => e.fromAgent), [false, false, false, false, false, false, false, false, false, true, false]);
  assert.deepEqual(events.map((e) => e.stoppedTask), [null, null, null, null, null, null, null, null, null, null, 'kg5u2vuqf']); // Claude la ha parado
});

test('las tareas terminadas se sacan del aviso entero, aunque la primera respuesta sea larga', async (t) => {
  const { events, urlOf, post } = await startServer(t);
  const one = (id, text) => `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n<result>\n${text}\n</result>\n</task-notification>`;
  await post(urlOf('UserPromptSubmit'), { prompt: `${one('k1', 'Respuesta larga. '.repeat(600))}\n${one('k2', 'corta')}` });
  await post(urlOf('UserPromptSubmit'), { prompt: 'hola' });
  await post(urlOf('PostToolUse'), { tool_name: 'Read', prompt: one('k3', 'x') });
  assert.ok(events[0].request.length <= 4000);
  assert.deepEqual(events.map((e) => e.finishedTasks), [['k1', 'k2'], [], []]);
});

test('Claude Code espera a las herramientas de la app más de lo que pueden tardar, sin tocar los demás servidores', async (t) => {
  const { server } = await startServer(t);
  const { timeout } = JSON.parse(fs.readFileSync(server.mcpFile('t1', 'srv'), 'utf8')).mcpServers.srv;
  // Es el límite total de cada llamada y, además, lo mínimo que espera sin noticias (si no, 5 minutos).
  for (const limit of [OPINION_TIMEOUT, GENERATE_TIMEOUT]) assert.ok(timeout >= limit + 60000, `${timeout} frente a ${limit}`);
  assert.equal(OPINION_TIMEOUT, 20 * 60 * 1000);
  // La crítica de un plan va en un hook: Codex tiene que acabar antes de que caduque.
  const plan = JSON.parse(fs.readFileSync(server.settingsFile('t1', {}), 'utf8')).hooks.PreToolUse.find((h) => h.matcher === 'ExitPlanMode').hooks[0];
  assert.ok(ANSWER_TIMEOUT + 60000 < plan.timeout * 1000);
  // MCP_TOOL_TIMEOUT valdría para todos los servidores del usuario (sin ella, pueden tardar horas).
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.doesNotMatch(main, /extraEnv\.MCP_TOOL_TIMEOUT|MCP_TOOL_TIMEOUT:/);
});

test('la línea de estado y el MCP llegan a quien los atiende', async (t) => {
  const { server, post } = await startServer(t);
  const status = [];
  server.onStatus = (tabId, data) => status.push({ tabId, data });
  const statusUrl = /http:\S+/.exec(server.statusLineCommand('t1'))[0];
  await post(statusUrl, { context_window: { used_percentage: 12 } });
  await waitFor(() => status.length === 1);
  assert.equal(status[0].data.context_window.used_percentage, 12);

  server.mcp = async (tabId, body) => ({ status: 200, json: { jsonrpc: '2.0', id: body.id, result: { tabId } } });
  const mcpUrl = JSON.parse(fs.readFileSync(server.mcpFile('t1', 'srv'), 'utf8')).mcpServers.srv.url;
  assert.deepEqual((await (await post(mcpUrl, { jsonrpc: '2.0', id: 7, method: 'ping' })).json()).result, { tabId: 't1' });
  assert.equal((await post(mcpUrl, 'esto no es JSON')).status, 400);

  server.forget('t1');
  assert.deepEqual(fs.readdirSync(server.dir), []);
});

test('quien responde recibe el aviso ya leído y puede tardar un poco', async (t) => {
  const { server, urlOf, post } = await startServer(t);
  const seen = [];
  server.respond = async (tabId, eventName, event) => {
    seen.push(event);
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    return eventName === 'PostToolUse' ? { hookSpecificOutput: { hookEventName: eventName, additionalContext: `editado ${event.toolInput.file}` } } : null;
  };
  // Una edición normal.
  const edit = await post(urlOf('PostToolUse'), { session_id: 's', tool_name: 'Edit', tool_input: { file_path: 'C:\\x\\app.js', old_string: 'a', new_string: 'b' } });
  assert.equal((await edit.json()).hookSpecificOutput.additionalContext, 'editado C:\\x\\app.js');
  // Un archivo grande escrito de una vez: la entrada llega cortada, pero la ruta va al principio.
  const write = await post(urlOf('PostToolUse'), { session_id: 's', tool_name: 'Write', tool_input: { file_path: 'C:\\x\\grande.py', content: 'x'.repeat(300 * 1024) } });
  assert.equal((await write.json()).hookSpecificOutput.additionalContext, 'editado C:\\x\\grande.py');
  assert.deepEqual(seen.map((e) => e.toolName), ['Edit', 'Write']);
  // Si quien responde falla, el hook contesta vacío en vez de quedarse colgado.
  server.respond = async () => { throw new Error('fallo'); };
  const failed = await post(urlOf('PostToolUse'), { tool_name: 'Edit', tool_input: { file_path: 'a.js' } });
  assert.equal(failed.status, 200);
  assert.equal(await failed.text(), '');
});

test('la ruta del archivo escrito se encuentra aunque vaya detrás de un contenido enorme', async (t) => {
  const { server, urlOf, post } = await startServer(t);
  const seen = [];
  server.respond = (tabId, eventName, event) => { seen.push(event); return null; };
  // Como lo manda Claude Code: los campos comunes primero. El contenido va antes que la
  // ruta (relativa) y lleva un falso «"file_path":» dentro del propio texto.
  const content = JSON.stringify('const a = {"file_path": "señuelo.js"};\n'.repeat(4000));
  const body = `{"session_id":"s","cwd":"C:\\\\Código\\\\src","tool_name":"Write","tool_input":{"content":${content},"file_path":"grande.js"}}`;
  assert.ok(body.length > 64 * 1024);
  await post(urlOf('PostToolUse'), body);
  assert.equal(seen[0].toolInput.file, 'grande.js');
  assert.equal(seen[0].cwd, 'C:\\Código\\src');
  // En otra herramienta, una ruta que solo aparece en la respuesta no se toma como suya.
  const mcp = `{"session_id":"s","tool_name":"mcp__x__subir","tool_input":{"datos":${content}},"tool_response":{"file_path":"C:\\\\salida.txt"}}`;
  await post(urlOf('PostToolUse'), mcp);
  assert.equal(seen[1].toolInput, null);
});

test('los avisos llegan a la app en orden aunque la respuesta tarde', async (t) => {
  const { server, events, urlOf, post } = await startServer(t);
  let release;
  server.respond = (tabId, eventName) => (eventName === 'PostToolUse' ? new Promise((resolve) => { release = resolve; }) : null);
  const slow = post(urlOf('PostToolUse'), { tool_name: 'Edit', tool_input: { file_path: 'a.js' } });
  await waitFor(() => events.length === 1); // la app ya lo sabe, aunque la respuesta siga pendiente
  await post(urlOf('PermissionRequest'), { tool_name: 'Bash' });
  await waitFor(() => events.length === 2);
  assert.deepEqual(events.map((e) => e.event), ['PostToolUse', 'PermissionRequest']);
  release({ marca: 'respuesta lenta' });
  // Llega la respuesta de verdad, no la vacía de cuando se agota la espera.
  assert.equal((await (await slow).json()).marca, 'respuesta lenta');
});

test('un cuerpo que no es un objeto no deja el hook colgado', async (t) => {
  const { events, urlOf, post } = await startServer(t);
  for (const body of ['null', '[1,2]', '"texto"']) {
    const res = await post(urlOf('Stop'), body);
    assert.equal(res.status, 200, body);
  }
  await waitFor(() => events.length === 3);
  assert.ok(events.every((e) => e.event === 'Stop' && e.sessionId === null));
});

test('de una edición se guarda la ruta entera, aunque sea muy larga', () => {
  const long = `C:\\${'carpeta\\'.repeat(120)}archivo.js`;
  assert.equal(toolInputSummary('Write', { file_path: long, content: 'x' }).file, long);
  assert.equal(toolInputSummary('NotebookEdit', { notebook_path: 'C:\\a.ipynb' }).file, 'C:\\a.ipynb');
});

test('el hook Stop puede esperar a una revisión larga y se cancela si Claude Code deja de esperar', async (t) => {
  const { server, settings, urlOf, post } = await startServer(t);
  assert.equal(settings.hooks.Stop[0].hooks[0].timeout, 900); // Stop espera hasta 15 min
  assert.equal(settings.hooks.PostToolUse[0].hooks[0].timeout, 5); // los demás, 5 s
  // Una respuesta que tarda más que el límite de los demás avisos (2 s).
  server.respond = (tabId, eventName) => new Promise((resolve) => {
    setTimeout(() => resolve(eventName === 'Stop' ? { decision: 'block', reason: 'Codex: revisa esto' } : null), 2300);
  });
  const res = await post(urlOf('Stop'), { stop_hook_active: false });
  assert.equal((await res.json()).decision, 'block');
  // Si quien llamó se va (Esc, pestaña cerrada), quien responde recibe el aviso.
  let signal;
  server.respond = (tabId, eventName, event, s) => { signal = s; return new Promise(() => {}); };
  const controller = new AbortController();
  const pending = post(urlOf('Stop'), {}).catch(() => null);
  await waitFor(() => signal);
  controller.abort();
  // Con fetch no se puede cortar a mitad sin AbortSignal: se corta la conexión del servidor.
  server.server.closeAllConnections();
  await pending;
  await waitFor(() => signal.aborted);
});

test('si la respuesta no llega a tiempo, se contesta vacío y quien responde se entera', async (t) => {
  const { server, urlOf, post } = await startServer(t);
  let signal;
  server.respond = (tabId, eventName, event, s) => { signal = s; return new Promise(() => {}); };
  const res = await post(urlOf('PostToolUse'), { tool_name: 'Edit', tool_input: { file_path: 'a.js' } });
  assert.equal(res.status, 200); // a los 2 s, vacío
  assert.equal(signal.aborted, true);
});

test('el plan que presenta Claude llega aparte, con espera larga y sin repetir el aviso', async (t) => {
  const { server, events, settings, post } = await startServer(t);
  const entry = settings.hooks.PreToolUse.find((h) => h.matcher === 'ExitPlanMode');
  assert.equal(entry.hooks[0].timeout, 900);
  assert.match(entry.hooks[0].url, /\/t1\/PlanReview$/);
  assert.equal(settings.hooks.PreToolUse[0].matcher, undefined); // el normal, para todas las herramientas
  let seen = null;
  server.respond = (tabId, eventName, event) => new Promise((resolve) => {
    seen = { eventName, plan: event.plan };
    setTimeout(() => resolve({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'crítica' } }), 2300); // más que los 2 s normales
  });
  const res = await post(entry.hooks[0].url, { tool_name: 'ExitPlanMode', tool_input: { plan: '1. Hacer A\n2. Hacer B' } });
  assert.equal((await res.json()).hookSpecificOutput.permissionDecision, 'deny');
  assert.deepEqual(seen, { eventName: 'PlanReview', plan: '1. Hacer A\n2. Hacer B' });
  assert.equal(events.length, 0); // a la interfaz ya le llega el PreToolUse normal
});

test('se sabe si Read ha devuelto solo una parte del archivo', async (t) => {
  const { events, urlOf, post } = await startServer(t);
  const file = (data) => ({ tool_name: 'Read', tool_input: { file_path: 'a.md' }, tool_response: { type: 'text', file: { filePath: 'a.md', content: 'x', startLine: 1, ...data } } });
  for (const payload of [
    file({ numLines: 25, totalLines: 25 }), file({ numLines: 122, totalLines: 167, truncatedByTokenCap: true }), file({ numLines: 20, totalLines: 25 }),
    file({ numLines: 25, totalLines: 25, truncatedByTokenCap: true }), file({}), { tool_name: 'Read', tool_response: 'otra forma' }, { tool_name: 'Read' },
    { ...file({ numLines: 1, totalLines: 9 }), tool_name: 'Otra' },
  ]) await post(urlOf('PostToolUse'), payload);
  await waitFor(() => events.length === 8);
  assert.deepEqual(events.map((e) => e.readCut), [false, true, true, true, false, false, false, false]);
});

test('los cambios del contexto se preguntan aparte con cada mensaje, sin repetir el aviso', async (t) => {
  const { server, events, settings, post } = await startServer(t);
  assert.equal(settings.hooks.UserPromptSubmit.length, 1);
  const [normal, context] = settings.hooks.UserPromptSubmit[0].hooks;
  assert.match(normal.url, /\/t1\/UserPromptSubmit$/);
  assert.match(context.url, /\/t1\/ContextUpdate$/);
  assert.equal(context.timeout, 5);
  const asked = [];
  server.respond = (tabId, eventName, event, signal) => {
    asked.push({ tabId, eventName, sessionId: event.sessionId, aborted: signal.aborted });
    return eventName === 'ContextUpdate' ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'cambios' } } : null;
  };
  const answer = await post(context.url, { session_id: 's1', prompt: 'hola' });
  assert.equal((await answer.json()).hookSpecificOutput.additionalContext, 'cambios');
  assert.equal(events.length, 0);
  assert.equal(await (await post(normal.url, { session_id: 's1', prompt: 'hola' })).text(), '');
  assert.equal(events.length, 1);
  assert.deepEqual(asked, ['ContextUpdate', 'UserPromptSubmit'].map((eventName) => ({ tabId: 't1', eventName, sessionId: 's1', aborted: false })));
});

// Ejecuta el comando de un hook como Claude Code: con sus datos por la entrada estándar.
const runHook = (command, input, env = {}) => new Promise((resolve) => {
  const child = exec(command, { windowsHide: true, env: { ...process.env, ...env } }, (error, stdout) => resolve({ code: error ? error.code : 0, stdout }));
  child.stdin.end(JSON.stringify(input));
});

test('al vaciarse o resumirse la conversación, un comando pregunta qué ha cambiado y contesta a Claude Code', async (t) => {
  const { server, events, settings } = await startServer(t);
  assert.equal(settings.hooks.SessionStart.length, 1);
  const { matcher, hooks: [hook] } = settings.hooks.SessionStart[0];
  assert.equal(matcher, 'clear|compact'); // al abrirse no: ya lo sabe por sus instrucciones
  assert.deepEqual([hook.type, hook.timeout], ['command', 5]);
  let seen = null;
  const answer = { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'Añadido: «guía».' } };
  server.respond = (tabId, eventName, event) => { seen = { tabId, eventName, sessionId: event.sessionId, source: event.source }; return answer; };
  const out = await runHook(hook.command, { session_id: 's2', source: 'compact', hook_event_name: 'SessionStart' });
  assert.deepEqual(JSON.parse(out.stdout), answer);
  assert.deepEqual(seen, { tabId: 't1', eventName: 'ContextStart', sessionId: 's2', source: 'compact' });
  // Con un proxy configurado, no se le envía: es para este equipo.
  const proxied = await runHook(hook.command, { session_id: 's2', source: 'compact' }, { http_proxy: 'http://127.0.0.1:9', NO_PROXY: '', no_proxy: '' });
  assert.deepEqual(JSON.parse(proxied.stdout), answer);
  assert.equal(events.length, 0);
  server.respond = () => null;
  assert.deepEqual(await runHook(hook.command, { session_id: 's2', source: 'clear' }), { code: 0, stdout: '' }); // nada que decir
});

test('el mensaje del usuario llega entero para criticar un plan', async (t) => {
  const { events, urlOf, post } = await startServer(t);
  await post(urlOf('UserPromptSubmit'), { prompt: 'x'.repeat(5000) });
  await waitFor(() => events.length === 1);
  assert.equal(events[0].prompt.length, 80);
  assert.equal(events[0].request.length, 4000);
});

test('si Claude Code deja de esperar a una herramienta MCP, esta se entera', async (t) => {
  const { server } = await startServer(t);
  let signal;
  server.mcp = (tabId, body, s) => { signal = s; return new Promise(() => {}); };
  const url = `http://127.0.0.1:${server.port}/mcp/${server.token}/t1`;
  const controller = new AbortController();
  const pending = fetch(url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call' }), signal: controller.signal }).catch(() => null);
  await waitFor(() => signal);
  controller.abort();
  await pending;
  await waitFor(() => signal.aborted);
});

test('un plan grande se lee entero, y uno enorme se marca', async (t) => {
  const { server, settings, post } = await startServer(t);
  const url = settings.hooks.PreToolUse.find((h) => h.matcher === 'ExitPlanMode').hooks[0].url;
  const seen = [];
  server.respond = (tabId, eventName, event) => { seen.push(event); return null; };
  const plan = `1. ${'ñ'.repeat(40000)}`; // 40 000 caracteres y unos 80 KB: más que el principio que se guarda de otros avisos
  await post(url, { cwd: 'C:\\p', tool_name: 'ExitPlanMode', tool_input: { plan } });
  assert.equal(seen[0].plan, plan);
  assert.equal(seen[0].planTooBig, false);
  assert.equal(seen[0].cwd, 'C:\\p');
  // Más de 60 000 caracteres: no se recorta en silencio, se marca.
  await post(url, { tool_name: 'ExitPlanMode', tool_input: { plan: 'x'.repeat(70000) } });
  assert.deepEqual([seen[1].plan, seen[1].planTooBig], [null, true]);
  await post(url, { tool_name: 'ExitPlanMode', tool_input: { plan: 'x'.repeat(1100 * 1024) } });
  assert.equal(seen[2].planTooBig, true);
});

// Visto el 2026-12-03: una sesión se durmió con una orden que Claude Code había pasado solo a
// segundo plano (al llegar a su límite de tiempo), y al cerrarse se perdió. Lo que mandan los hooks
// en ese caso está comprobado con Claude Code (sonda con Haiku).
test('lo que Claude Code pasa solo a segundo plano también cuenta como «deja algo en marcha»', async (t) => {
  const { events, urlOf, post } = await startServer(t);
  await post(urlOf('PostToolUse'), {
    session_id: 's1', tool_name: 'Bash', tool_input: { command: 'node ajuste.js', timeout: 600000 }, tool_use_id: 'tu1',
    tool_response: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'beo1ij010', timedOutAfterMs: 600000 },
  });
  await post(urlOf('PostToolUse'), { session_id: 's1', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 'tu2', tool_response: { stdout: 'a', stderr: '', interrupted: false } });
  await post(urlOf('Stop'), { session_id: 's1', background_tasks: [{ id: 'beo1ij010', type: 'shell', status: 'running', command: 'node ajuste.js' }] });
  await post(urlOf('Stop'), { session_id: 's1', background_tasks: [] });
  // La vigilancia de artefactos que pone Claude Code por su cuenta no es «algo en marcha» (la pestaña se
  // puede dormir y cambiar de cuenta), pero se dice aparte.
  await post(urlOf('Stop'), { session_id: 's1', background_tasks: [{ id: 'm1', type: 'monitor', status: 'running', description: 'live updates for artifacts 484fa94c' }] });
  await waitFor(() => events.length === 5);
  assert.deepEqual(events.map((e) => e.background), [true, false, true, false, false]);
  assert.deepEqual(events[4].backgroundList, []);
  assert.deepEqual(events[4].backgroundQuiet, [{ type: 'monitor', label: 'live updates for artifacts 484fa94c' }]);
  assert.deepEqual(events[3].backgroundQuiet, []);
});

// Cada arranque de una pestaña lleva su número en la dirección: un aviso del proceso anterior que
// llegue tarde (ya relanzada, quizá con otra cuenta) se reconoce y no se toma por el del nuevo.
test('la línea de estado dice de qué arranque de la pestaña viene', async (t) => {
  const { server, post } = await startServer(t);
  const seen = [];
  server.onStatus = (tabId, data, launch) => seen.push([tabId, launch]);
  let launch = 3;
  server.launchOf = () => launch;
  const old = /http:\S+/.exec(server.statusLineCommand('t1'))[0];
  assert.match(old, /\/t1\/3$/);
  launch = 4;
  const fresh = /http:\S+/.exec(server.statusLineCommand('t1'))[0];
  await post(old, {});
  await post(fresh, {});
  await waitFor(() => seen.length === 2);
  assert.deepEqual(seen, [['t1', 3], ['t1', 4]]);
  // Sin número (un ajuste antiguo), como hasta ahora.
  server.launchOf = null;
  await post(/http:\S+/.exec(server.statusLineCommand('t1'))[0], {});
  await waitFor(() => seen.length === 3);
  assert.deepEqual(seen[2], ['t1', null]);
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.match(main, /hookServer\.launchOf = \(tabId\) => \(tabs\.get\(tabId\) \|\| \{\}\)\.launch/);
  assert.match(main, /if \(!tab \|\| \(launch !== null && launch !== tab\.launch\)\) return; \/\/ [^\n]+\n(?:\s*\/\/[^\n]*\n)*\s+if \(tab\.profile\) limits\.fromStatus\(/);
});

// Antes de decidir si un turno termina (o de que empiece otra orden de la terminal), la app necesita
// saber qué cambió en la carpeta la última orden (shell-changes.js): el servidor se lo espera, con tope.
test('antes de avisar a la app se espera, con tope, a lo que necesite tener al día', async (t) => {
  const { server, events, urlOf, post } = await startServer(t);
  // Sin nada que esperar, el aviso llega enseguida, y prepare sabe de qué aviso se trata.
  const asked = [];
  server.prepare = (tabId, eventName, event) => { asked.push([tabId, eventName, event.toolName]); return null; };
  await post(urlOf('PreToolUse'), { tool_name: 'Bash', tool_input: { command: 'npm test' } });
  assert.deepEqual(asked, [['t1', 'PreToolUse', 'Bash']]);
  assert.equal(events.length, 1);
  // Con algo que esperar, la app se entera después, ya con eso al día.
  let release;
  const order = [];
  server.prepare = (tabId, eventName) => (eventName === 'Stop' ? new Promise((resolve) => { release = () => { order.push('al día'); resolve(); }; }) : null);
  server.respond = (tabId, eventName) => { order.push(`responde ${eventName}`); return null; };
  const pending = post(urlOf('Stop'), {});
  await waitFor(() => release);
  await new Promise((resolve) => { setTimeout(resolve, 50); });
  assert.equal(events.length, 1); // el Stop aún no se ha avisado
  // Otro aviso que llega mientras tanto no espera.
  await post(urlOf('PostToolUse'), { tool_name: 'Read', tool_input: { file_path: 'a.js' } });
  assert.equal(events.length, 2);
  release();
  await pending;
  assert.equal(events.length, 3);
  assert.equal(events[2].event, 'Stop');
  assert.deepEqual(order, ['responde PostToolUse', 'al día', 'responde Stop']);
  // Con tope: si lo que se espera no llega, se avisa igual.
  server.prepareLimit = 60;
  server.prepare = () => new Promise(() => {});
  const started = Date.now();
  await post(urlOf('Stop'), {});
  assert.equal(events.length, 4);
  assert.ok(Date.now() - started < 1500);
  // Y si lo que se espera falla, o prepare lanza un error, también.
  server.prepare = () => Promise.reject(new Error('fallo'));
  await post(urlOf('Stop'), {});
  server.prepare = () => { throw new Error('fallo'); };
  await post(urlOf('Stop'), {});
  assert.equal(events.length, 6);
});

test('si Claude Code deja de esperar mientras la app se pone al día, ese aviso ya no cuenta', async (t) => {
  const { server, events, urlOf, post } = await startServer(t);
  let asked = false;
  server.prepare = () => { asked = true; return new Promise(() => {}); };
  server.prepareLimit = 5000;
  let answered = false;
  server.respond = () => { answered = true; return null; };
  const pending = post(urlOf('Stop'), {}).catch(() => null);
  await waitFor(() => asked);
  server.server.closeAllConnections(); // Esc, o la pestaña cerrada
  await pending;
  await new Promise((resolve) => { setTimeout(resolve, 80); });
  assert.equal(events.length, 0); // no se decide nada sobre un turno que ya se ha parado
  assert.equal(answered, false);
});
