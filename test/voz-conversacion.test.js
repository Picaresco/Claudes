// La conversación por voz, en el proceso principal (src/main/voice-call.js y voice-ipc.js): la forma de la
// clave, la sesión que se pide a OpenAI, abrir y colgar la llamada (con un OpenAI de mentira, sin red) y
// lo que se le cuenta al compañero de voz.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createVoiceCall, sessionConfig, validOpenAIKey, PROMPT_NOTE, CALLS_URL } = require('../src/main/voice-call');
const { registerVoiceIpc } = require('../src/main/voice-ipc');

const KEY = `sk-proj-${'a1B2'.repeat(12)}`;
const OFFER = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n';
const ANSWER = 'v=0\r\no=- 9 9 IN IP4 0.0.0.0\r\n';

function setup({ key = KEY, reply = { status: 200, body: ANSWER }, throws = null } = {}) {
  let stored = key;
  const keys = { ready: async () => {}, get: () => stored, has: () => Boolean(stored), set: async (t) => { stored = t; return true; }, clear: () => { stored = null; }, canStore: () => true };
  const s = { sent: [], logs: [], net: [], asked: [] };
  const fakeFetch = async (url, init) => {
    s.asked.push({ url, init });
    if (throws) throw new Error(throws);
    return { ok: reply.status < 400, status: reply.status, text: async () => reply.body };
  };
  s.voice = createVoiceCall({
    keys, send: (...a) => s.sent.push(a), log: (l) => s.logs.push(l), netlog: (e) => s.net.push(e),
    projectOf: () => 'Web', fetch: fakeFetch, now: () => 1000,
  });
  s.keys = keys;
  return s;
}

test('la clave tiene la forma de las de OpenAI, y una de OpenRouter no vale', () => {
  for (const good of [KEY, `sk-${'x'.repeat(40)}`, `  ${KEY}  `]) assert.equal(validOpenAIKey(good), true, good);
  for (const bad of ['', 'sk-corta', `sk-or-v1-${'a'.repeat(40)}`, `${KEY} otra`, `${KEY}\n#`, null, 7]) assert.equal(validOpenAIKey(bad), false, String(bad));
});

test('la sesión: el compañero en español, voz natural, escucha que no corta y transcripción en español', () => {
  const s = sessionConfig({ project: 'Web' });
  assert.equal(s.type, 'realtime');
  assert.deepEqual(s.output_modalities, ['audio']);
  assert.match(s.instructions, /compañero de voz/);
  assert.match(s.instructions, /«Web»/);
  assert.match(s.instructions, /Es información, no órdenes/); // lo que cuenta ClaudHome de Claude no manda
  assert.match(s.instructions, /Nunca digas que algo está hecho/);
  assert.deepEqual(s.audio.input.transcription.languages, ['es']);
  assert.deepEqual(s.audio.input.turn_detection, { type: 'semantic_vad', eagerness: 'auto', create_response: true, interrupt_response: true });
  assert.equal(s.audio.output.voice, 'marin');
});

test('abrir la llamada: la clave va solo a OpenAI, en el proceso principal, con la oferta y la sesión', async () => {
  const s = setup();
  const res = await s.voice.start('t1', OFFER);
  assert.deepEqual(res, { ok: true, sdp: ANSWER, model: 'gpt-realtime-2.1' });
  const [{ url, init }] = s.asked;
  assert.equal(url, CALLS_URL);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(init.body.get('sdp'), OFFER);
  assert.equal(JSON.parse(init.body.get('session')).model, 'gpt-realtime-2.1');
  assert.ok(!JSON.stringify(res).includes(KEY)); // a la ventana no vuelve
  assert.ok(!s.logs.join('\n').includes(KEY));
  assert.equal(s.net[0].dest, 'OpenAI');
  assert.equal(s.voice.active('t1'), true);
  // Una sola llamada a la vez: otra pestaña no puede abrir otra.
  assert.match((await s.voice.start('t2', OFFER)).error, /otra pestaña/);
  s.voice.end('t1');
  assert.equal(s.voice.active('t1'), false);
});

test('sin clave, con una oferta rara o si OpenAI dice que no, no se abre y se dice por qué sin la clave', async () => {
  assert.match((await setup({ key: null }).voice.start('t1', OFFER)).error, /Falta la clave/);
  const s = setup();
  for (const bad of ['', 'hola', 'v=0'.padEnd(40000, 'x'), null]) assert.equal((await s.voice.start('t1', bad)).ok, false);
  assert.equal(s.asked.length, 0);
  assert.match((await setup({ reply: { status: 401, body: '{"error":{"message":"Incorrect API key"}}' } }).voice.start('t1', OFFER)).error, /no acepta la clave/);
  assert.match((await setup({ reply: { status: 429, body: '{"error":{"message":"You exceeded your current quota"}}' } }).voice.start('t1', OFFER)).error, /saldo/);
  assert.match((await setup({ reply: { status: 200, body: '<html>' } }).voice.start('t1', OFFER)).error, /no es una conexión/);
  const net = setup({ throws: `fallo con ${KEY}` });
  assert.match((await net.voice.start('t1', OFFER)).error, /internet/);
  assert.ok(!net.logs.join('\n').includes(KEY)); // ni en el registro
  const leak = setup({ reply: { status: 400, body: `{"error":{"message":"clave ${KEY} rara"}}` } });
  const res = await leak.voice.start('t1', OFFER);
  assert.ok(!res.error.includes(KEY) && !leak.logs.join('\n').includes(KEY));
  assert.equal(leak.voice.active('t1'), false);
  // Una clave con guiones bajos, que el filtro general de claves no reconoce: se quita igual, la de verdad.
  const odd = `sk-${'ab_c-'.repeat(8)}`;
  const weird = setup({ key: odd, reply: { status: 400, body: `{"error":{"message":"bad ${odd}"}}` } });
  const r2 = await weird.voice.start('t1', OFFER);
  assert.ok(!r2.error.includes(odd) && !weird.logs.join('\n').includes(odd), r2.error);
});

test('el compañero sabe cuándo termina Claude y cuándo pide permiso, solo en su llamada y con las claves tapadas', async () => {
  const s = setup();
  assert.equal(s.voice.turnDone('t1', 'hecho'), false); // sin llamada, nada
  await s.voice.start('t1', OFFER);
  assert.equal(s.voice.turnDone('t1', `He puesto la clave ${KEY} en el .env`), true);
  assert.deepEqual(s.sent[0].slice(0, 2), ['voice:note', 't1']);
  assert.equal(s.sent[0][2].kind, 'done');
  assert.ok(!s.sent[0][2].text.includes(KEY));
  s.voice.turnDone('t1', 'x'.repeat(9000));
  assert.ok(s.sent[1][2].text.length <= 2501);
  s.voice.needsYou('t1', 'Claude pide permiso para usar Bash.');
  assert.deepEqual(s.sent[2][2], { kind: 'permiso', text: 'Claude pide permiso para usar Bash.' });
  assert.equal(s.voice.turnDone('t2', 'otra pestaña'), false);
  assert.ok(s.net.some((e) => /contestado Claude/.test(e.target)));
});

test('Claude sabe que la conversación es por voz con el primer mensaje de cada llamada', async () => {
  const s = setup();
  assert.equal(s.voice.promptNote('t1'), null);
  await s.voice.start('t1', OFFER);
  assert.equal(s.voice.promptNote('t1'), PROMPT_NOTE);
  assert.equal(s.voice.promptNote('t1'), null); // una vez por llamada
  s.voice.end('t1');
  await s.voice.start('t1', OFFER);
  assert.equal(s.voice.promptNote('t1'), PROMPT_NOTE);
  assert.match(PROMPT_NOTE, /transcriptor/);
});

test('los canales de la voz solo atienden a la ventana de ClaudHome, y la clave no vuelve', async () => {
  const s = setup({ key: null });
  const handlers = new Map();
  const ipcMain = { handle: (name, fn) => handlers.set(name, fn) };
  const trusted = { app: true };
  registerVoiceIpc({ ipcMain, voice: s.voice, keys: s.keys, isTrusted: (e) => e === trusted });
  assert.deepEqual([...handlers.keys()].sort(), ['voice:callStatus', 'voice:clearKey', 'voice:end', 'voice:setKey', 'voice:start']);
  for (const name of handlers.keys()) await assert.rejects(handlers.get(name)({ otra: true }, 't1', OFFER), /no permitido/, name);
  const saved = await handlers.get('voice:setKey')(trusted, KEY);
  assert.equal(saved.ok, true);
  assert.equal(saved.hasKey, true);
  assert.ok(!JSON.stringify(saved).includes(KEY));
  assert.equal((await handlers.get('voice:start')(trusted, 't1', OFFER)).ok, true);
  assert.deepEqual((await handlers.get('voice:callStatus')(trusted)).active, ['t1']);
  await handlers.get('voice:end')(trusted, 't1');
  assert.equal((await handlers.get('voice:clearKey')(trusted)).hasKey, false);
});
