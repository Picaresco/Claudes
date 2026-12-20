// Conversación por voz: el detector de voz de la ventana (src/renderer/ui/voice-vad.js) con audio de
// mentira (tramos de 20 ms a 16 kHz), y el WAV que se le pasa a Whisper.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'voice-vad.js')).href);

// Tramos: silencio (un ruido de fondo flojo) o voz (una onda fuerte).
const silence = (level = 0.002) => Float32Array.from({ length: 320 }, (_, i) => (i % 2 ? level : -level));
const voice = (level = 0.2) => Float32Array.from({ length: 320 }, (_, i) => Math.sin(i / 3) * level);
const feed = (vad, frames, make) => { for (let i = 0; i < frames; i += 1) vad.push(make()); };

async function setup() {
  const { createVad, FRAME } = await load();
  const events = [];
  const vad = createVad({
    onStart: (id) => events.push(['empieza', id]),
    onSegment: (id, samples, { last }) => events.push(['trozo', id, Math.round(samples.length / FRAME), last]),
    onEnd: (id, ms) => events.push(['acaba', id, ms]),
  });
  return { vad, events };
}

test('una frase entre silencios: empieza, da un trozo con un poco de antes y acaba a los 900 ms de silencio', async () => {
  const { vad, events } = await setup();
  feed(vad, 50, silence); // un segundo de ruido de fondo: aprende el suelo
  assert.deepEqual(events, []);
  feed(vad, 100, voice); // 2 s de voz
  assert.deepEqual(events, [['empieza', 1]]);
  feed(vad, 44, silence);
  assert.equal(events.length, 1); // aún puede seguir
  feed(vad, 1, silence);
  assert.deepEqual(events[1].slice(0, 2), ['trozo', 1]);
  assert.ok(events[1][2] >= 100 && events[1][2] <= 120, `tramos: ${events[1][2]}`); // la voz, con algo de antes y de después
  assert.equal(events[1][3], true);
  assert.deepEqual(events[2], ['acaba', 1, 900]);
  feed(vad, 100, voice);
  assert.deepEqual(events[3], ['empieza', 2]); // la siguiente frase, otro trozo
});

test('un golpe suelto no es voz, y el ruido de fondo constante tampoco', async () => {
  const { vad, events } = await setup();
  feed(vad, 50, silence);
  feed(vad, 2, voice); // 40 ms: un golpe
  feed(vad, 100, silence);
  feed(vad, 300, () => silence(0.006)); // un ventilador algo más fuerte, siempre igual
  assert.deepEqual(events, []);
});

test('hablando más de 18 s seguidos, el trozo se parte sin dar por acabado lo que dice', async () => {
  const { vad, events } = await setup();
  feed(vad, 50, silence);
  feed(vad, 1000, voice); // 20 s
  const pieces = events.filter((e) => e[0] === 'trozo');
  assert.equal(pieces.length, 1);
  assert.equal(pieces[0][3], false); // no es el último
  assert.ok(!events.some((e) => e[0] === 'acaba'));
  feed(vad, 50, silence);
  assert.equal(events.filter((e) => e[0] === 'trozo').length, 2);
  assert.ok(events.some((e) => e[0] === 'acaba'));
});

test('mientras habla el compañero, su voz por el altavoz (más floja) no cuenta, y la del usuario sí', async () => {
  const { vad, events } = await setup();
  feed(vad, 50, silence);
  vad.loud = true;
  feed(vad, 100, () => voice(0.012)); // el eco: algo por encima del umbral normal
  assert.deepEqual(events, []);
  feed(vad, 100, () => voice(0.3)); // el usuario le interrumpe
  assert.deepEqual(events, [['empieza', 1]]);
});

test('el WAV es el que espera Whisper: 16 kHz, mono, 16 bits y las muestras recortadas a su rango', async () => {
  const { toWav } = await load();
  const wav = Buffer.from(toWav(Float32Array.from([0, 0.5, -0.5, 2, -2])));
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.deepEqual([wav.readUInt16LE(22), wav.readUInt32LE(24), wav.readUInt16LE(34)], [1, 16000, 16]);
  assert.equal(wav.readUInt32LE(40), 10);
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => wav.readInt16LE(44 + i * 2)), [0, 16383, -16384, 32767, -32768]);
});
