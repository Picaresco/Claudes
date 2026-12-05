// Al interrumpir a Claude con Esc no llega ningún aviso: se mira en el registro de la
// conversación (src/main/interrupted.js), para que la pestaña no se quede en «trabajando».
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { wasInterrupted, createInterruptWatch, trackSession, trackTitle } = require('../src/main/interrupted');
const { Tabs } = require('../src/main/tabs');
const { tempDir } = require('./helpers');

const quick = { wait: 60, every: 10 };
// Como lo escribe Claude Code 2.1 (una línea por entrada).
const entry = (at, text, extra = {}) => `${JSON.stringify({ type: 'user', timestamp: new Date(at).toISOString(), message: { role: 'user', content: [{ type: 'text', text }] }, ...extra })}\n`;
const mark = (at, text = '[Request interrupted by user]') => entry(at, text, { interruptedMessageId: 'msg_1' });

function log(t, ...lines) {
  const file = path.join(tempDir(t), 'conversacion.jsonl');
  fs.writeFileSync(file, lines.join(''));
  return file;
}

test('se reconoce la marca de interrupción, también la de una herramienta', async (t) => {
  const now = Date.now();
  for (const text of ['[Request interrupted by user]', '[Request interrupted by user for tool use]']) {
    const file = log(t, entry(now - 5000, 'Escribe un cuento'), mark(now + 10, text), '{"type":"last-prompt"}\n', '{"type":"mode"}\n');
    assert.equal(await wasInterrupted(file, now, quick), true, text);
  }
});

test('no cuentan una interrupción de antes ni un texto que solo la menciona', async (t) => {
  const now = Date.now();
  const cases = {
    'de hace un minuto': [mark(now - 60000)],
    'un mensaje que la nombra': [entry(now + 10, '¿Qué significa [Request interrupted by user]?')],
    'lo que dice Claude': [`${JSON.stringify({ type: 'assistant', timestamp: new Date(now + 10).toISOString(), message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } })}\n`],
    'el resultado de una herramienta': [`${JSON.stringify({ type: 'user', timestamp: new Date(now + 10).toISOString(), message: { content: [{ type: 'tool_result', content: '[Request interrupted by user]' }] } })}\n`],
    'una línea a medias o rota': [mark(now + 10).slice(0, 60), '\n{roto\n'],
    'sin fecha': [entry(now, 'x').replace('x', '[Request interrupted by user]').replace(/"timestamp":"[^"]+",/, '')],
    'nada': [''],
  };
  for (const [name, lines] of Object.entries(cases)) assert.equal(await wasInterrupted(log(t, ...lines), now, quick), false, name);
  assert.equal(await wasInterrupted(path.join(tempDir(t), 'no-existe.jsonl'), now, quick), false);
  assert.equal(await wasInterrupted(null, now, quick), false);
});

test('se espera un poco a que Claude Code la escriba', async (t) => {
  const now = Date.now();
  const file = log(t, entry(now - 5000, 'Escribe un cuento'));
  setTimeout(() => fs.appendFileSync(file, mark(Date.now())), 80);
  assert.equal(await wasInterrupted(file, now, { wait: 3000, every: 20 }), true);
  assert.ok(Date.now() - now < 2000, 'contesta en cuanto la ve');
});

test('de una conversación larga solo se lee el final', async (t) => {
  const now = Date.now();
  const big = entry(now - 90000, 'x'.repeat(1024 * 1024));
  const file = log(t, big, big, mark(now + 5));
  const bytes = [];
  const { open } = fs.promises;
  t.mock.method(fs.promises, 'open', async (...args) => {
    const handle = await open(...args);
    const { read } = handle;
    handle.read = (...a) => { bytes.push(a[2]); return read.apply(handle, a); };
    return handle;
  });
  assert.equal(await wasInterrupted(file, now, quick), true);
  assert.ok(bytes.length > 0 && Math.max(...bytes) <= 256 * 1024);
});

test('solo se avisa si sigue en el mismo mensaje y la misma sesión', async (t) => {
  const now = Date.now();
  const told = [];
  const run = async (change = () => {}) => {
    const tabs = new Tabs();
    Object.assign(tabs.ensure('t1'), { transcript: log(t, mark(now + 60000)), turns: 2 });
    const check = createInterruptWatch({ tabs, stopped: (id) => told.push(id), options: quick });
    const checking = check('t1');
    change(tabs);
    return checking;
  };
  assert.equal(await run(), true);
  assert.deepEqual(told, ['t1']);
  assert.equal(await run((tabs) => { tabs.get('t1').turns += 1; }), false); // ya hay otro mensaje
  assert.equal(await run((tabs) => { tabs.get('t1').transcript = 'otro'; }), false); // otra conversación (/clear)
  assert.equal(await run((tabs) => { tabs.forget('t1'); tabs.ensure('t1'); }), false); // se ha reiniciado
  const check = createInterruptWatch({ tabs: new Tabs(), stopped: () => assert.fail('no hay sesión') });
  assert.equal(await check('t1'), false);
  assert.equal(told.length, 1);
});

test('si se le para antes de que empiece a responder, no hay marca: se sabe por el título de la terminal', async (t) => {
  // steps: lo que pasa tras la tecla, en orden: [a los cuántos ms, qué].
  const run = async (steps, { before = false, transcript = log(t, 'nada') } = {}) => {
    const tabs = new Tabs();
    const tab = tabs.ensure('t1');
    trackSession(tab, { event: 'UserPromptSubmit', narr: { transcript } });
    trackTitle(tab, before);
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    const told = [];
    const check = createInterruptWatch({ tabs, stopped: (id) => told.push(id), options: { wait: 300, every: 10, settle: 80 } });
    const checking = check('t1');
    for (const [ms, what] of steps) setTimeout(() => what(tabs.get('t1')), ms);
    const answer = await checking;
    assert.deepEqual(told, answer ? ['t1'] : []);
    return answer;
  };
  const rest = (tab) => trackTitle(tab, true);
  const work = (tab) => trackTitle(tab, false);
  const event = (name) => (tab) => trackSession(tab, { event: name });
  assert.equal(await run([[10, rest]]), true);
  assert.equal(await run([[10, rest]], { transcript: '' }), true); // aunque no se sepa su registro
  assert.equal(await run([]), false); // sigue trabajando: era para cerrar un menú
  assert.equal(await run([], { before: true }), false); // ya estaba quieto: esperaba un permiso
  assert.equal(await run([[10, rest], [60, work]]), false); // solo un momento
  assert.equal(await run([[10, rest], [60, work], [100, rest]]), true);
  // Con cualquier aviso desde la tecla, no es eso: ha terminado, pide otro permiso, usa una herramienta…
  for (const name of ['Stop', 'StopFailure', 'PermissionRequest', 'PreToolUse', 'UserPromptSubmit']) {
    assert.equal(await run([[10, rest], [40, event(name)]]), false, name);
    assert.equal(await run([[5, event(name)], [10, rest]]), false, name);
  }
  // La pestaña dice si está quieta solo cuando cambia, y llega hasta aquí.
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');
  assert.match(read('renderer/ui/sessions.js'), /onTitleChange\(\(title\) => \{[^}]*startsWith\('✳'\)[\s\S]{0,120}api\.claudeResting\(tab\.id, /);
  assert.match(read('preload/preload.js'), /claudeResting: .*'session:resting'/);
  assert.match(read('main/ipc.js'), /'session:resting'[\s\S]{0,160}trackTitle\(/);
});

test('de cada aviso se apunta el registro de la conversación (no el de un agente) y cuántos mensajes lleva', () => {
  const tab = {};
  trackSession(tab, { event: 'SessionStart' });
  trackSession(tab, { event: 'UserPromptSubmit', narr: { transcript: 'principal' } });
  assert.deepEqual([tab.turns, tab.transcript], [1, 'principal']);
  trackSession(tab, { event: 'PreToolUse', narr: { transcript: 'el de un agente', agentId: 'a1' } });
  trackSession(tab, { event: 'PostToolUse', narr: {} });
  assert.equal(tab.transcript, 'principal');
  // El informe de un agente también cuenta: Claude se pone a trabajar con él.
  trackSession(tab, { event: 'UserPromptSubmit', agentReport: true, narr: { transcript: 'otra conversación' } });
  assert.deepEqual([tab.turns, tab.transcript], [2, 'otra conversación']);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8'), /if \(known\) trackSession\(known, event\);/);
});

test('parar el resumen al cerrar no cuenta como guardado', async () => {
  const { askSummary, failedQuestion, statusAfter } = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'closing.js')).href);
  assert.equal(statusAfter({ event: 'Interrupted' }), 'idle');
  const timers = [];
  const closing = askSummary({ interrupt() {}, paste() {}, enter() {}, after: (_ms, fn) => { timers.push(fn); return () => {}; } });
  closing.event({ event: 'Interrupted' }); // lo de antes de la petición
  assert.equal(closing.result, null);
  timers[1](); // Intro
  closing.event({ event: 'UserPromptSubmit', wrapUp: true });
  closing.event({ event: 'Interrupted' });
  assert.deepEqual([await closing.promise, closing.why, closing.status], ['failed', 'stopped', 'idle']);
  assert.match(failedQuestion([{ name: 'Web', why: 'stopped' }]).detail, /has parado/);
});

test('el aviso llega a la pestaña y al panel «Actividad»', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');
  const sessions = read('renderer/ui/sessions.js');
  assert.match(sessions, /\['\\x1b', '\\x03'\]\.includes\(data\) && \[\.\.\.AT_WORK, 'closing'\]\.includes\(view\.status\)/); // Esc y Ctrl+C, también durante el resumen al cerrar
  assert.equal((sessions.match(/api\.maybeInterrupted\(tab\.id\)/g) || []).length, 2); // y al contestar a un permiso
  const events = read('renderer/ui/session-events.js');
  assert.match(events, /case 'Interrupted':/);
  assert.match(events, /ev\.notificationType === 'idle_prompt' && view\.status === 'working'/);
  // A «Actividad», en el orden de llegada y con quién lo ha parado (hook Interrupt).
  assert.match(read('main/main.js'), /setImmediate\(\(\) => narrator\.event\(tabId, \{ event: 'Interrupted', by \}\)\)/);
});

// Con Claude Code 2.1.335 o posterior llega el hook Interrupt: el apaño no mira, para no avisar dos veces.
test('con el hook Interrupt, el apaño no mira ni avisa', async (t) => {
  const now = Date.now();
  const tabs = new Tabs();
  Object.assign(tabs.ensure('t1'), { transcript: log(t, mark(now + 60000)), turns: 2, interruptHook: true });
  const check = createInterruptWatch({ tabs, stopped: () => assert.fail('ya avisa el hook'), options: quick });
  assert.equal(await check('t1'), false);
});
