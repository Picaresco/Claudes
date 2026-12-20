// La captura de la pantalla en la conversación por voz: la foto de cada pantalla
// (src/main/screen-capture.js) y cuándo se hace (src/main/voice-call.js): solo en la llamada y con permiso.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createScreenCapture, MAX_SIDE } = require('../src/main/screen-capture');
const { createVoiceCall } = require('../src/main/voice-call');
const { tempDir } = require('./helpers');

// Un Electron de mentira: dos pantallas (una 4K con escala 1,5) y lo que pide el que las captura.
function fakeElectron() {
  const asked = [];
  const image = (png) => ({ isEmpty: () => !png, toPNG: () => Buffer.from(png || '') });
  return {
    asked,
    desktopCapturer: { getSources: async (opts) => { asked.push(opts); return [{ thumbnail: image('PNG1') }, { thumbnail: image('PNG2') }, { thumbnail: image('') }]; } },
    screen: { getAllDisplays: () => [{ size: { width: 1920, height: 1080 }, scaleFactor: 1 }, { size: { width: 2560, height: 1440 }, scaleFactor: 1.5 }] },
  };
}

test('una foto por pantalla, guardada con las imágenes pegadas y como mucho de 1600 px de lado', async (t) => {
  const dir = tempDir(t);
  const e = fakeElectron();
  const files = await createScreenCapture({ ...e, dir: () => dir, stamp: () => '20261220-1800' }).capture();
  assert.deepEqual(files.map((f) => path.basename(f)), ['pantalla-20261220-1800-1.png', 'pantalla-20261220-1800-2.png']); // la vacía, no
  assert.equal(fs.readFileSync(files[1], 'utf8'), 'PNG2');
  assert.deepEqual(e.asked[0].types, ['screen']); // pantallas, no ventanas
  assert.equal(Math.max(e.asked[0].thumbnailSize.width, e.asked[0].thumbnailSize.height), MAX_SIDE);
  assert.equal(e.asked[0].thumbnailSize.width, 1600); // de la grande (3840 × 2160), en proporción
  assert.equal(e.asked[0].thumbnailSize.height, 900);
});

test('la captura solo se hace en la llamada y con permiso; sin respuesta, se pregunta', async () => {
  let consent;
  const shots = [];
  const net = [];
  const v = createVoiceCall({
    whisper: { status: async () => ({ installed: true }), install: async () => ({ ok: true }), start: async () => ({ ok: true }), stop: () => {}, transcribe: async () => ({}) },
    companion: { open: () => true, close: () => {}, reply: async () => '', unsaid: () => {}, decide: async () => null },
    screenCapture: { capture: async () => { shots.push(1); return ['C:\\pegado\\pantalla.png']; } },
    screenConsent: { get: () => consent, set: (on) => { consent = on; } },
    netlog: (e) => net.push(e),
  });
  assert.deepEqual(await v.capture('t1'), { ok: false }); // sin llamada
  await v.start('t1', 'A');
  assert.deepEqual(await v.capture('t1'), { ok: false, ask: true }); // aún no ha contestado
  v.allowScreen(false);
  assert.deepEqual(await v.capture('t1'), { ok: false, ask: false }); // dijo que no: ni se pregunta
  assert.equal(shots.length, 0);
  v.allowScreen(true);
  assert.equal((await v.status()).screen, true);
  assert.deepEqual(await v.capture('t1'), { ok: true, files: ['C:\\pegado\\pantalla.png'] });
  assert.equal(net[net.length - 1].dest, 'Anthropic'); // queda en el «Log»
  assert.match(net[net.length - 1].target, /captura de tu pantalla/);
  v.end('t1', 'A');
  assert.deepEqual(await v.capture('t1'), { ok: false });
  assert.equal(shots.length, 1);
});
