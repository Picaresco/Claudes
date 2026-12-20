// Whisper local para la conversación por voz (src/main/whisper-local.js): lo que se tira de lo que se
// inventa, cómo se arranca, que una descarga que no es la fijada no se instala y que solo acepta un WAV.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { createWhisper, cleanTranscript, vocabulary, echoesPrompt, silentWav, serverArgs, FILES, BIN_URL, MODEL_URL, RELEASE } = require('../src/main/whisper-local');
const { tempDir } = require('./helpers');

test('lo que Whisper se inventa con el silencio o el ruido no cuenta como dicho', () => {
  for (const made of ['Subtítulos realizados por la comunidad de Amara.org', '¡Gracias por ver el vídeo!', '[Música]', '(risas)', '...', '  ', 'Suscríbete al canal']) assert.equal(cleanTranscript(made), '', made);
  assert.equal(cleanTranscript('  Cambia el botón   a verde. '), 'Cambia el botón a verde.');
  assert.equal(cleanTranscript('Gracias.'), 'Gracias.'); // un «gracias» del usuario sí vale
  assert.equal(cleanTranscript('[Música] hola'), 'hola');
});

test('el servidor solo escucha en el propio equipo, en español y detrás de su ruta secreta', () => {
  const args = serverArgs({ model: 'm.bin', threads: 8, port: 5555, secret: '/abc' });
  assert.equal(args[args.indexOf('--host') + 1], '127.0.0.1');
  assert.equal(args[args.indexOf('-l') + 1], 'es');
  assert.equal(args[args.indexOf('--request-path') + 1], '/abc');
  assert.ok(args.includes('-nf'));
  assert.ok(!args.includes('--convert')); // nunca ffmpeg ni nada que lance otros programas
});

test('la versión y las direcciones están fijadas: programa, modelo y huella de cada archivo', () => {
  assert.equal(RELEASE, 'b5907');
  assert.match(BIN_URL, /^https:\/\/github\.com\/ggml-org\/whisper\.cpp\/releases\/download\/b5907\//);
  assert.match(MODEL_URL, /^https:\/\/huggingface\.co\/ggerganov\/whisper\.cpp\/resolve\/[0-9a-f]{40}\//); // un commit, no «main»
  assert.ok(FILES['whisper-server.exe']);
  for (const sha of Object.values(FILES)) assert.match(sha, /^[0-9a-f]{64}$/);
});

test('si lo descargado no es lo esperado (otra huella), no se instala nada y se dice por qué', async (t) => {
  const root = tempDir(t);
  const asked = [];
  const w = createWhisper({
    root: () => root,
    fetch: async (url) => { asked.push(url); return { ok: true, status: 200, body: Readable.from([Buffer.from('esto no es whisper')]) }; },
    spawn: () => { throw new Error('no debía ejecutar nada'); },
  });
  assert.equal((await w.status()).installed, false);
  const res = await w.install();
  assert.equal(res.ok, false);
  assert.match(res.error, /no es el esperado/);
  assert.deepEqual(asked, [BIN_URL]); // ni siquiera se pide el modelo
  await new Promise((r) => setTimeout(r, 200)); // la limpieza va sin esperar
  assert.deepEqual(fs.readdirSync(root).filter((n) => !n.startsWith('.instalando')), []);
  assert.equal(fs.existsSync(path.join(root, `whisper-${RELEASE}`)), false);
  assert.equal((await w.start()).ok, false); // sin instalar, no arranca
});

test('una descarga más grande de lo esperado se corta', async (t) => {
  const root = tempDir(t);
  const big = Buffer.alloc(1024 * 1024);
  const w = createWhisper({ root: () => root, fetch: async () => ({ ok: true, status: 200, body: Readable.from(Array.from({ length: 40 }, () => big)) }) });
  const res = await w.install();
  assert.equal(res.ok, false);
  assert.match(res.error, /más grande/);
});

test('solo se transcribe un WAV de tamaño razonable, y sin servidor no hay texto', async (t) => {
  const w = createWhisper({ root: () => tempDir(t) });
  assert.deepEqual(await w.transcribe(Buffer.from('hola')), { ok: false, text: '', ms: 0 });
  assert.deepEqual(await w.transcribe(Buffer.alloc(3 * 1024 * 1024)), { ok: false, text: '', ms: 0 });
  assert.equal((await w.transcribe(silentWav(1))).ok, false); // no está en marcha
  const wav = silentWav(1);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.length, 44 + 32000);
});

// Un Whisper de mentira con sus propias huellas: la descarga, el «tar» que lo abre y lo que saca.
function fakeInstall(t, { tamper = false } = {}) {
  const crypto = require('crypto');
  const { EventEmitter } = require('events');
  const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
  const root = tempDir(t);
  const pins = { files: { 'whisper-server.exe': sha('servidor'), 'whisper.dll': sha('dll') }, binSha: sha('zip'), modelSha: sha('modelo'), modelBytes: 6 };
  const ran = [];
  const spawn = (file, args) => {
    ran.push(path.basename(file));
    const child = new EventEmitter();
    if (args[0] === '-xf') {
      const out = path.join(args[3], 'Release');
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, 'whisper-server.exe'), 'servidor');
      fs.writeFileSync(path.join(out, 'whisper.dll'), tamper ? 'otra dll' : 'dll');
    }
    setImmediate(() => child.emit('close', 0));
    return child;
  };
  const fetch = async (url) => ({ ok: true, status: 200, body: Readable.from([Buffer.from(url === BIN_URL ? 'zip' : 'modelo')]) });
  const make = () => createWhisper({ root: () => root, fetch, spawn, pins });
  return { root, ran, make };
}

test('lo que sale del paquete se mira archivo a archivo: uno cambiado no se instala', async (t) => {
  const f = fakeInstall(t, { tamper: true });
  const w = f.make();
  const res = await w.install();
  assert.equal(res.ok, false);
  assert.match(res.error, /whisper\.dll no es el esperado/);
  assert.equal((await w.status()).installed, false);
});

test('lo instalado se vuelve a mirar antes de arrancar: si alguien lo cambia, no se ejecuta', async (t) => {
  const f = fakeInstall(t);
  const w = f.make();
  assert.equal((await w.install()).ok, true);
  assert.equal((await w.status()).installed, true);
  fs.writeFileSync(path.join(f.root, `whisper-${RELEASE}`, 'whisper.dll'), 'cambiada'); // entre dos llamadas
  assert.equal((await w.status()).installed, false);
  assert.equal((await w.start()).ok, false);
  assert.ok(!f.ran.includes('whisper-server.exe'));
});

test('a Whisper se le dan los nombres que se equivoca (y el del proyecto, limpio); si solo repite la lista, no cuenta', () => {
  const v = vocabulary('Mi web <script>\n');
  for (const word of ['Claude', 'ClaudHome', 'app', 'MCP', 'GitHub', 'Mi web script']) assert.ok(v.includes(word), word);
  assert.ok(!/[<>\n]/.test(v));
  assert.ok(!vocabulary('').includes('Proyecto'));
  assert.equal(echoesPrompt('Codex, MCP, Windows.', v), true); // lo devolvió del silencio
  assert.equal(echoesPrompt('Abre Codex y mira el MCP', v), false); // lo ha dicho el usuario
  assert.equal(echoesPrompt('Claude', v), false); // una palabra sola sí puede decirla
});
