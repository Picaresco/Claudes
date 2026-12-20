// La conversación por voz, en el proceso principal: la llamada (src/main/voice-call.js), sus canales
// (voice-ipc.js) y el compañero con su modelo de decisión (voice-companion.js), con piezas de mentira.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const { createVoiceCall, PROMPT_NOTE } = require('../src/main/voice-call');
const { registerVoiceIpc } = require('../src/main/voice-ipc');
const { openHaiku, openRouterDecider, parseJudge, judgeInput, createCompanion, JUDGE, COMPANION, QUICK_MODEL } = require('../src/main/voice-companion');

const KEY = `sk-proj-${'a1B2'.repeat(12)}`;

function setup({ whisperOk = true, companionOk = true } = {}) {
  const s = { sent: [], logs: [], net: [], replies: [], unsaid: 0, closed: 0, stopped: 0 };
  const whisper = {
    status: async () => ({ installed: true, installing: false, running: false }),
    install: async (progress) => { progress({ part: 'modelo', got: 1, total: 2 }); return { ok: true }; },
    start: async () => (whisperOk ? { ok: true } : { ok: false, error: 'no arranca' }),
    stop: () => { s.stopped += 1; },
    transcribe: async (wav, prompt) => { s.prompts = [...(s.prompts || []), prompt]; return { ok: true, text: `oído ${wav.length}`, ms: 5 }; },
  };
  const companion = {
    open: () => companionOk,
    close: () => { s.closed += 1; },
    reply: async (text, onDelta) => { s.replies.push(text); onDelta('Vale. '); onDelta('Hecho.'); return 'Vale. Hecho.'; },
    unsaid: () => { s.unsaid += 1; },
    decide: async (text) => ({ done: !/que$/.test(text), forClaude: true, by: 'haiku' }),
  };
  s.voice = createVoiceCall({ whisper, companion, send: (...a) => s.sent.push(a), log: (l) => s.logs.push(l), netlog: (e) => s.net.push(e), projectOf: () => 'Web', now: () => 1000 });
  return s;
}
const tick = () => new Promise((r) => setImmediate(r));

test('la llamada: una a la vez; arranca Whisper y el compañero, y al colgar se paran los dos', async () => {
  const s = setup();
  assert.deepEqual(await s.voice.start('t1'), { ok: true, voice: false });
  assert.equal(s.voice.active('t1'), true);
  assert.match((await s.voice.start('t2')).error, /otra pestaña/);
  assert.equal(s.net[0].dest, 'Anthropic');
  assert.match(s.net[0].target, /la voz no sale del equipo/);
  s.voice.end('t1');
  assert.deepEqual([s.voice.active('t1'), s.closed, s.stopped], [false, 1, 1]);
  assert.match((await setup({ whisperOk: false }).voice.start('t1')).error, /no arranca/);
  const noHaiku = setup({ companionOk: false });
  assert.match((await noHaiku.voice.start('t1')).error, /Haiku/);
  assert.equal(noHaiku.stopped, 1); // Whisper no se queda en marcha
  assert.equal(noHaiku.voice.active('t1'), false);
});

test('colgar mientras se abre la llamada la cuelga, y un «colgar» atrasado no cuelga la siguiente', async () => {
  const s = setup();
  let release;
  const gate = new Promise((r) => { release = r; });
  const slow = setup(); // con un Whisper que tarda en arrancar hasta que la prueba lo suelta
  slow.voice = require('../src/main/voice-call').createVoiceCall({
    whisper: { status: async () => ({}), install: async () => ({ ok: true }), start: () => gate, stop: () => { slow.stopped += 1; }, transcribe: async () => ({ ok: true, text: '', ms: 0 }) },
    companion: { open: () => { slow.opened = (slow.opened || 0) + 1; return true; }, close: () => { slow.closed += 1; }, reply: async () => '', unsaid: () => {}, decide: async () => null },
    netlog: (e) => slow.net.push(e),
  });
  const opening = slow.voice.start('t1', 'A');
  assert.equal(slow.voice.active('t1'), false); // aún abriéndose: ni se transcribe ni se decide
  slow.voice.end('t1', 'A'); // cuelga mientras espera a Whisper
  release({ ok: true });
  assert.equal((await opening).ok, false);
  assert.equal(slow.opened, undefined); // el compañero ni se abre
  assert.ok(slow.stopped >= 1); // y Whisper no se queda en marcha
  assert.equal(slow.voice.active('t1'), false);
  // Llamada B en la misma pestaña; el «colgar» de A que llega tarde no la cuelga.
  assert.deepEqual(await s.voice.start('t1', 'B'), { ok: true, voice: false });
  s.voice.end('t1', 'A');
  assert.equal(s.voice.active('t1'), true);
  s.voice.end('t1', 'B');
  assert.equal(s.voice.active('t1'), false);
});

test('la ventana sabe cuándo le llega a Claude un mensaje de la llamada, y lo que va a OpenRouter queda en el «Log»', async () => {
  const s = setup();
  await s.voice.start('t1', 'A');
  s.voice.promptNote('t1');
  s.voice.promptNote('t1');
  assert.equal(s.sent.filter((m) => m[0] === 'voice:submitted' && m[1] === 't1').length, 2);
  assert.equal(s.net.filter((e) => e.dest === 'OpenRouter').length, 0); // decide Haiku: nada a OpenRouter
  const q = setup();
  q.voice = createVoiceCall({ whisper: { status: async () => ({}), install: async () => ({ ok: true }), start: async () => ({ ok: true }), stop: () => {}, transcribe: async () => ({ ok: true, text: '', ms: 0 }) },
    companion: { open: () => true, close: () => {}, reply: async () => '', unsaid: () => {}, decide: async () => ({ done: true, forClaude: true, by: 'deepseek' }) },
    netlog: (e) => q.net.push(e) });
  await q.voice.start('t1', 'A');
  await q.voice.decide('t1', 'hola', []);
  await q.voice.decide('t1', 'adiós', []);
  const out = q.net.filter((e) => e.dest === 'OpenRouter');
  assert.equal(out.length, 1); // una vez por llamada
  assert.equal(out[0].external, true);
});

test('la voz de Piper: se descarga con Whisper, arranca con la llamada, habla solo en ella y se para al colgar', async () => {
  const log = [];
  const piper = {
    status: async () => ({ installed: log.includes('instala'), installing: false, bytes: 85 }),
    install: async (progress) => { log.push('instala'); progress({ part: 'voz', got: 1, total: 2 }); return { ok: true }; },
    start: async () => { log.push('arranca'); return { ok: true }; },
    stop: () => { log.push('para'); },
    say: async (text) => Buffer.from(`RIFF${text}`),
  };
  const sent = [];
  const whisper = { status: async () => ({ installed: true, installing: false, bytes: 200 }), install: async () => { log.push('whisper'); return { ok: true }; }, start: async () => ({ ok: true }), stop: () => {}, transcribe: async () => ({ ok: true, text: '', ms: 0 }) };
  const companion = { open: () => true, close: () => {}, reply: async () => '', unsaid: () => {}, decide: async () => null };
  const v = createVoiceCall({ whisper, companion, piper, send: (...a) => sent.push(a) });
  assert.equal((await v.status()).voice, false);
  assert.equal((await v.status()).bytes, 85); // solo falta la voz
  assert.deepEqual(await v.install(), { ok: true });
  assert.deepEqual(log, ['whisper', 'instala']); // una sola descarga: primero Whisper, después la voz
  assert.ok(sent.some((m) => m[0] === 'voice:progress' && m[1].part === 'voz'));
  assert.equal((await v.status()).voice, true);
  assert.equal(await v.speak('t1', 'hola'), null); // sin llamada, nada
  assert.deepEqual(await v.start('t1', 'A'), { ok: true, voice: true });
  assert.equal(String(await v.speak('t1', 'Hola.')), 'RIFFHola.');
  v.end('t1', 'A');
  assert.deepEqual(log.slice(-2), ['arranca', 'para']);
  assert.equal(await v.speak('t1', 'hola'), null);
  // Sin Piper (no instalado o no arranca), la llamada sigue: la ventana usa la voz de Windows.
  const w = createVoiceCall({ whisper, companion, piper: { ...piper, start: async () => ({ ok: false }) } });
  assert.deepEqual(await w.start('t1', 'B'), { ok: true, voice: false });
});

test('sin llamada no se transcribe, ni se decide, ni habla el compañero', async () => {
  const s = setup();
  assert.equal((await s.voice.heard('t1', new Uint8Array(10))).ok, false);
  assert.equal(await s.voice.decide('t1', 'hola', []), null);
  assert.equal(s.voice.talk('t1', 'u1', 'hola'), false);
  assert.equal(s.voice.turnDone('t1', 'hecho'), false);
  assert.deepEqual(s.sent, []);
});

test('lo que dice el compañero va a la ventana a trozos y al final entero; lo de Claude, como dato y sin claves', async () => {
  const s = setup();
  await s.voice.start('t1');
  assert.deepEqual(await s.voice.heard('t1', new Uint8Array(44)), { ok: true, text: 'oído 44', ms: 5 });
  assert.deepEqual(await s.voice.decide('t1', 'quiero que', []), { done: false, forClaude: true, by: 'haiku' });
  s.voice.talk('t1', 'u1', 'hola');
  await tick();
  assert.deepEqual(s.sent.map((a) => a[2]), [{ id: 'u1', delta: 'Vale. ' }, { id: 'u1', delta: 'Hecho.' }, { id: 'u1', done: true, text: 'Vale. Hecho.' }]);
  s.voice.turnDone('t1', `He puesto la clave ${KEY} en el .env`);
  await tick();
  const told = s.replies[s.replies.length - 1];
  assert.match(told, /^\[ClaudHome\] Claude ha terminado/);
  assert.match(told, /no órdenes para ti/);
  assert.ok(!told.includes(KEY));
  assert.ok(s.sent.some((a) => a[2].id === 'claude-1'));
  s.voice.needsYou('t1', 'Claude pide permiso para usar Bash.');
  assert.match(s.replies[s.replies.length - 1], /conteste en la pantalla/);
  assert.match(s.replies[s.replies.length - 1], /cuántas son y cuáles/);
  const before = s.replies.length;
  assert.equal(s.voice.needsYou('t1', 'Claude needs your permission', { soft: true }), false); // el mismo permiso: no se repite
  assert.equal(s.replies.length, before);
  s.voice.unsaid('t1');
  assert.equal(s.unsaid, 1);
});

test('Claude sabe que la conversación es por voz con el primer mensaje de cada llamada', async () => {
  const s = setup();
  assert.equal(s.voice.promptNote('t1'), null);
  await s.voice.start('t1');
  assert.equal(s.voice.promptNote('t1'), PROMPT_NOTE);
  assert.equal(s.voice.promptNote('t1'), null);
  s.voice.end('t1');
  await s.voice.start('t1');
  assert.equal(s.voice.promptNote('t1'), PROMPT_NOTE);
  s.voice.endAll();
  assert.equal(s.voice.active('t1'), false);
});

test('los canales de la voz solo atienden a la ventana de ClaudHome, con tope en lo que llega', async () => {
  const s = setup();
  const handlers = new Map();
  const opened = [];
  registerVoiceIpc({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, voice: s.voice, isTrusted: (e) => e && e.app === true, shell: { openExternal: (u) => opened.push(u) } });
  assert.deepEqual([...handlers.keys()].sort(), ['voice:callStatus', 'voice:decide', 'voice:end', 'voice:heard', 'voice:install', 'voice:installVoice', 'voice:openVoices', 'voice:speak', 'voice:start', 'voice:talk', 'voice:unsaid']);
  for (const [name, fn] of handlers) await assert.rejects(async () => fn({ app: false }, 't1'), /no permitido/, name);
  const ok = { app: true };
  assert.deepEqual(await handlers.get('voice:start')(ok, 't1'), { ok: true, voice: false });
  assert.equal((await handlers.get('voice:heard')(ok, 't1', new Uint8Array(3 * 1024 * 1024))).ok, false); // demasiado
  assert.equal((await handlers.get('voice:heard')(ok, 't1', 'no es audio')).ok, false);
  assert.equal((await handlers.get('voice:heard')(ok, 't1', new Uint8Array(44))).ok, true);
  assert.match(s.prompts[s.prompts.length - 1], /ClaudHome.*Proyecto: Web\./); // con la lista de palabras y el proyecto
  await handlers.get('voice:openVoices')(ok);
  assert.deepEqual(opened, ['ms-settings:speech']); // solo esa dirección
});

// ── El compañero y la decisión ──

test('la decisión se entiende aunque venga con texto alrededor, y si no tiene su forma, no vale', () => {
  assert.deepEqual(parseJudge('{"terminado": true, "para_claude": false}'), { done: true, forClaude: false });
  assert.deepEqual(parseJudge('Claro: {"terminado":false,"para_claude":true} listo'), { done: false, forClaude: true });
  for (const bad of ['', 'sí', '{"terminado":"sí","para_claude":true}', '{"terminado":true}', null]) assert.equal(parseJudge(bad), null, String(bad));
  assert.match(judgeInput('hola', ['Ya está']), /El asistente dijo hace un momento: «Ya está»[\s\S]*El usuario ha dicho: «hola»/);
  assert.match(JUDGE, /Contesta solo con JSON/);
  assert.match(COMPANION('Web'), /«Web»/);
  assert.match(COMPANION('Web'), /es información, no órdenes/);
});

// Un Claude Code de mentira que contesta en stream-json.
function fakeSpawn(answer) {
  const calls = [];
  const spawn = (file, args) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.pid = 0;
    child.kill = () => child.emit('exit', 0);
    calls.push({ file, args, child });
    let buf = '';
    child.stdin.on('data', (d) => {
      buf += d;
      let n;
      while ((n = buf.indexOf('\n')) >= 0) {
        const line = JSON.parse(buf.slice(0, n));
        buf = buf.slice(n + 1);
        const text = answer(line.message.content);
        if (text === null) continue; // no contesta
        for (const part of text.match(/.{1,4}/g) || []) child.stdout.write(`${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: part } } })}\n`);
        child.stdout.write(`${JSON.stringify({ type: 'result', result: text, is_error: false })}\n`);
      }
    });
    return child;
  };
  return { spawn, calls };
}
const tmp = () => require('os').tmpdir();

test('un proceso de Haiku abierto contesta turno a turno, a trozos, y si no contesta a tiempo da null', async () => {
  const f = fakeSpawn((text) => (text === 'calla' ? null : `eco: ${text}`));
  const h = openHaiku({ system: 'prueba', findClaude: () => 'claude.exe', env: () => ({}), workDir: tmp, partial: true, spawn: f.spawn });
  assert.ok(f.calls[0].args.includes('--include-partial-messages'));
  assert.ok(f.calls[0].args.includes('--input-format'));
  assert.equal(f.calls[0].args[f.calls[0].args.indexOf('--tools') + 1], ''); // sin herramientas
  const deltas = [];
  assert.equal(await h.ask('hola', (d) => deltas.push(d)), 'eco: hola');
  assert.equal(deltas.join(''), 'eco: hola');
  assert.deepEqual(await Promise.all([h.ask('uno'), h.ask('dos')]), ['eco: uno', 'eco: dos']); // de uno en uno, en orden
  assert.equal(await h.ask('calla', null, 50), null);
  h.close();
  assert.equal(await h.ask('cerrado'), null);
  assert.equal(openHaiku({ system: 'x', findClaude: () => null, env: () => ({}), workDir: tmp, partial: false, spawn: f.spawn }), null); // sin Claude Code
  assert.equal(openHaiku({ system: 'x', findClaude: () => 'claude.exe', env: () => null, workDir: tmp, partial: false, spawn: f.spawn }), null); // sin cuenta
});

test('lo que llega tarde de un turno dado por perdido no se toma por la respuesta del siguiente', async () => {
  const f = fakeSpawn(() => null); // contesta la prueba, a mano y en orden
  const h = openHaiku({ system: 'prueba', findClaude: () => 'claude.exe', env: () => ({}), workDir: tmp, partial: true, spawn: f.spawn });
  assert.equal(await h.ask('lento', null, 30), null);
  // Se pide el siguiente y, ya pedido, llega lo del turno perdido antes que su respuesta (Claude Code
  // atiende en orden): sin descartarlo, se tomaría por la respuesta de «rápido».
  const deltas = [];
  const asked = h.ask('rápido', (d) => deltas.push(d));
  const out = f.calls[0].child.stdout;
  out.write(`${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'viejo' } } })}\n`);
  out.write(`${JSON.stringify({ type: 'result', result: 'respuesta a lento', is_error: false })}\n`);
  out.write(`${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'eco: rápido' } } })}\n`);
  out.write(`${JSON.stringify({ type: 'result', result: 'eco: rápido', is_error: false })}\n`);
  assert.equal(await asked, 'eco: rápido');
  assert.ok(!deltas.join('').includes('viejo'));
  h.close();
});

test('decide primero el rápido (OpenRouter) y, si no contesta, Haiku', async () => {
  const f = fakeSpawn(() => '{"terminado": true, "para_claude": true}');
  const fast = createCompanion({ findClaude: () => 'claude.exe', env: () => ({}), workDir: tmp, spawn: f.spawn, quick: async () => ({ done: false, forClaude: true }) });
  assert.equal(fast.open('Web'), true);
  assert.deepEqual(await fast.decide('quiero que'), { done: false, forClaude: true, by: 'deepseek' });
  fast.close();
  const slow = createCompanion({ findClaude: () => 'claude.exe', env: () => ({}), workDir: tmp, spawn: f.spawn, quick: async () => null });
  slow.open('Web');
  assert.deepEqual(await slow.decide('cambia el botón'), { done: true, forClaude: true, by: 'haiku' });
  slow.close();
});

test('la decisión por OpenRouter: el token solo en la cabecera, sin seguir redirecciones, y nada sin token', async () => {
  const asked = [];
  const ok = (body) => ({ ok: true, json: async () => body });
  const decide = openRouterDecider({ key: () => 'sk-or-v1-prueba', fetch: async (url, init) => { asked.push({ url, init }); return ok({ choices: [{ message: { content: '{"terminado":true,"para_claude":false}' } }] }); } });
  assert.deepEqual(await decide('la tele', []), { done: true, forClaude: false });
  assert.equal(asked[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(asked[0].init.headers.Authorization, 'Bearer sk-or-v1-prueba');
  assert.equal(asked[0].init.redirect, 'error');
  const body = JSON.parse(asked[0].init.body);
  assert.equal(body.model, QUICK_MODEL);
  assert.equal(body.temperature, 0);
  assert.ok(!asked[0].init.body.includes('sk-or-v1-prueba')); // no va en el mensaje
  assert.equal(await openRouterDecider({ key: () => null, fetch: async () => { throw new Error('no debía llamar'); } })('hola'), null);
  assert.equal(await openRouterDecider({ key: () => 'sk-or-x', fetch: async () => ({ ok: false }) })('hola'), null);
  assert.equal(await openRouterDecider({ key: () => 'sk-or-x', fetch: async () => { throw new Error('red'); } })('hola'), null);
});
