// La boca de Amancio en el botón de la llamada (src/renderer/ui/voice-mouth.js): cómo se abre con su voz,
// y que solo se pinta mientras se mueve. Con un lienzo y unos fotogramas de mentira.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'voice-mouth.js')).href);

// Un lienzo que apunta la altura de cada barra que se pinta y si se ha pintado la línea.
function fakeCanvas() {
  const drawn = [];
  const ctx = {
    setTransform() {}, clearRect() { drawn.push({ kind: 'clear', bars: [] }); }, beginPath() {}, fill() {},
    roundRect(x, y, w, h) { drawn[drawn.length - 1].bars.push(h); },
    createLinearGradient: () => ({ addColorStop() {} }),
  };
  return { canvas: { width: 0, height: 0, getContext: () => ctx }, drawn };
}
function frames() {
  let queued = null;
  let now = 0;
  return {
    raf: (f) => { queued = f; return 1; },
    caf: () => { queued = null; },
    step(n = 1) { for (let i = 0; i < n && queued; i += 1) { const f = queued; queued = null; now += 40; f(now); } },
    get running() { return Boolean(queued); },
  };
}
global.window = { devicePixelRatio: 1 };
global.getComputedStyle = () => ({ color: 'rgb(127, 212, 160)' });

test('la boca se abre más en el centro con la voz, y sin voz se queda casi cerrada', async () => {
  const { barsFromSpectrum, barsFromRhythm } = await load();
  const loud = barsFromSpectrum(new Uint8Array(128).fill(200));
  assert.equal(loud.length, 13);
  assert.ok(loud[6] > loud[0] && loud[6] > loud[12]); // como unos labios
  assert.ok(Math.abs(loud[3] - loud[9]) < 1e-9); // simétrica
  assert.ok(barsFromSpectrum(new Uint8Array(128)).every((v) => v === 0));
  // Sin oírla (la voz de Windows), también se mueve: cambia de un momento a otro.
  assert.notDeepEqual(barsFromRhythm(0.1), barsFromRhythm(0.15));
  assert.ok(barsFromRhythm(0.3).every((v) => v >= 0 && v <= 1));
});

test('solo se pinta mientras Amancio habla y al callarse se cierra y para', async () => {
  const { createMouth } = await load();
  const { canvas, drawn } = fakeCanvas();
  const f = frames();
  const voice = { context: { sampleRate: 22050 }, frequencyBinCount: 128, getByteFrequencyData: (a) => a.fill(180) };
  const mouth = createMouth(canvas, { raf: f.raf, caf: f.caf, reduced: () => false });
  assert.equal(drawn.length, 1); // la línea, quieta
  assert.equal(f.running, false);
  mouth.talk(true, voice);
  f.step(6);
  const open = drawn[drawn.length - 1].bars;
  assert.equal(open.length, 13);
  assert.ok(Math.max(...open) > 10); // abierta (el lienzo mide 18 px)
  mouth.talk(false);
  f.step(60);
  assert.equal(f.running, false); // cerrada: ya no se pinta
  assert.deepEqual(drawn[drawn.length - 1].bars, [2]); // vuelve a ser la línea
  // Con «reducir animaciones», se abre sin moverse.
  const still = createMouth(fakeCanvas().canvas, { raf: f.raf, caf: f.caf, reduced: () => true });
  still.talk(true, voice);
  assert.equal(f.running, false);
});
