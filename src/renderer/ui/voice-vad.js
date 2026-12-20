// Conversación por voz: el detector de voz de la ventana. Recibe el audio del micrófono a 16 kHz en
// tramos de 20 ms y corta lo que dice el usuario en trozos para Whisper (en WAV), sin enviar nada fuera.
// Por energía, con un suelo de ruido que se adapta: empieza con 60 ms de voz (y guarda los 300 ms de
// antes, para no comerse el principio), termina con 900 ms de silencio, y parte un trozo a los 18 s sin
// dar por acabado lo que dice. Mientras suena la voz del compañero, pide más fuerza (su voz por el altavoz
// no es el usuario; la cancelación del eco no cubre la voz de Windows). Sin dependencias de la ventana,
// para probarlo con audio de mentira (voz-escucha.test.js).

export const RATE = 16000;
export const FRAME = 320; // 20 ms
const START_FRAMES = 3; // 60 ms seguidos de voz
const PREROLL = 15; // 300 ms de antes
const END_FRAMES = 45; // 900 ms de silencio
const MAX_FRAMES = 900; // 18 s: se parte el trozo
const MIN_LEVEL = 0.01; // por debajo de esto, nunca es voz
const FLOOR_RATIO = 3.5; // la voz, tantas veces por encima del ruido de fondo
const LOUD_RATIO = 2.5; // mientras habla el compañero, tantas veces más

export const rms = (frame) => {
  let sum = 0;
  for (let i = 0; i < frame.length; i += 1) sum += frame[i] * frame[i];
  return Math.sqrt(sum / (frame.length || 1));
};

// onStart(id): empieza a hablar · onSegment(id, samples, { last }): un trozo para Whisper (last: con él
// acaba lo que decía) · onEnd(id, silentMs): ha dejado de hablar, hace silentMs de su última palabra.
export function createVad({ onStart = () => {}, onSegment = () => {}, onEnd = () => {} }) {
  let floor = 0.005;
  let speaking = false;
  let voiced = 0;
  let quiet = 0;
  let id = 0;
  let loud = false; // está sonando el compañero
  const before = []; // los últimos tramos, por si empieza a hablar
  let frames = [];

  const flatten = (list) => { const out = new Float32Array(list.length * FRAME); list.forEach((f, i) => out.set(f, i * FRAME)); return out; };

  function push(frame) {
    const level = rms(frame);
    const threshold = Math.max(MIN_LEVEL, floor * FLOOR_RATIO) * (loud ? LOUD_RATIO : 1);
    const voice = level > threshold;
    // El ruido de fondo se aprende de lo que no es voz: baja enseguida y sube despacio.
    if (!voice) floor = level < floor ? floor * 0.9 + level * 0.1 : floor * 0.995 + level * 0.005;
    if (!speaking) {
      before.push(frame);
      if (before.length > PREROLL) before.shift();
      voiced = voice ? voiced + 1 : 0;
      if (voiced >= START_FRAMES) {
        speaking = true;
        id += 1;
        frames = before.splice(0);
        quiet = 0;
        onStart(id);
      }
      return;
    }
    frames.push(frame);
    quiet = voice ? 0 : quiet + 1;
    if (quiet >= END_FRAMES) {
      const keep = frames.slice(0, frames.length - END_FRAMES + 5); // 100 ms de silencio al final
      onSegment(id, flatten(keep), { last: true });
      onEnd(id, quiet * 20);
      speaking = false;
      voiced = 0;
      frames = [];
      return;
    }
    if (frames.length >= MAX_FRAMES) {
      onSegment(id, flatten(frames), { last: false });
      frames = [];
    }
  }

  return {
    push,
    set loud(value) { loud = Boolean(value); },
    get speaking() { return speaking; },
    get floor() { return floor; },
    reset() { speaking = false; voiced = 0; quiet = 0; frames = []; before.length = 0; },
  };
}

// Las muestras (de -1 a 1) en un WAV de 16 kHz, mono y 16 bits, como lo quiere Whisper.
export function toWav(samples, rate = RATE) {
  const data = samples.length * 2;
  const out = new DataView(new ArrayBuffer(44 + data));
  const text = (at, s) => { for (let i = 0; i < s.length; i += 1) out.setUint8(at + i, s.charCodeAt(i)); };
  text(0, 'RIFF'); out.setUint32(4, 36 + data, true); text(8, 'WAVE'); text(12, 'fmt ');
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true); out.setUint32(24, rate, true);
  out.setUint32(28, rate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); text(36, 'data'); out.setUint32(40, data, true);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(out.buffer);
}
