// «entender_medio» (src/main/codex-media.js): Claude pide a Codex lo que se oye o se ve en un audio o
// un vídeo. ClaudHome lo prepara (audio en WAV y fotogramas) y Codex lo recibe de forma nativa.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MEDIA_TOOL, mediaKind, sampleTimes, changedPixels, pickFrames, mediaPrompt, wavBytes, createCodexMedia, MAX_BYTES, MAX_FRAMES } = require('../src/main/codex-media');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-medio-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const file = (name, size = 10) => { const p = path.join(dir, name); fs.writeFileSync(p, Buffer.alloc(size)); return p; };

test('la herramienta pide el archivo y, si se quiere, una pregunta', () => {
  assert.equal(MEDIA_TOOL.name, 'entender_medio');
  assert.deepEqual(MEDIA_TOOL.inputSchema.required, ['archivo']);
  assert.ok(MEDIA_TOOL.inputSchema.properties.pregunta);
  assert.match(MEDIA_TOOL.description, /OpenAI/); // dice que el archivo sale del equipo
});

test('qué archivos son audio o vídeo, por su extensión', () => {
  for (const n of ['a.wav', 'a.MP3', 'a.m4a', 'a.ogg', 'a.opus', 'a.flac', 'a.aac', 'a.weba']) assert.equal(mediaKind(n), 'audio', n);
  for (const n of ['a.mp4', 'a.MOV', 'a.webm', 'a.mkv', 'a.m4v', 'a.ogv']) assert.equal(mediaKind(n), 'video', n);
  for (const n of ['a.txt', 'a.exe', 'a.png', 'wav', 'a.wav.exe']) assert.equal(mediaKind(n), null, n);
});

test('el vídeo se mira hasta 4 veces por segundo, y menos en los largos, sin pasarse', () => {
  const short = sampleTimes(10);
  assert.equal(short.length, 40); // 4 por segundo: lo que dura 0,3 s cae dentro
  assert.deepEqual(short.slice(0, 3), [0.13, 0.38, 0.63]);
  assert.ok(short.every((x, i) => i === 0 || x - short[i - 1] <= 0.26));
  const long = sampleTimes(20 * 60);
  assert.ok(long.length <= 1200 && long.length >= 1100); // uno por segundo en 20 minutos
  assert.ok(long.at(-1) < 1200);
  assert.deepEqual(sampleTimes(0.1), [0.05]);
  for (const bad of [0, -3, NaN, Infinity]) assert.deepEqual(sampleTimes(bad), []);
});

test('se nota cuándo cambia la imagen, también algo pequeño', () => {
  const W = 160; const H = 90;
  const frame = (paint) => { const d = new Uint8ClampedArray(W * H * 4).fill(150); for (let i = 3; i < d.length; i += 4) d[i] = 255; if (paint) paint(d); return d; };
  const a = frame();
  assert.equal(changedPixels(a, frame()), 0);
  // Un texto pequeño en una esquina: unos pocos píxeles muy distintos.
  const text = frame((d) => { for (let y = 5; y < 9; y += 1) for (let x = 5; x < 15; x += 1) { const i = (y * W + x) * 4; d[i] = 255; d[i + 1] = 0; d[i + 2] = 0; } });
  assert.ok(changedPixels(a, text) >= 40);
  // El ruido de la compresión (cambios suaves en toda la imagen) no cuenta.
  const noise = frame((d) => { for (let i = 0; i < d.length; i += 4) { d[i] += 6; d[i + 1] -= 6; } });
  assert.equal(changedPixels(a, noise), 0);
});

test('si hay más cambios de los que caben, se quedan los mayores, en orden, y siempre el primero', () => {
  const frames = Array.from({ length: 300 }, (_x, i) => ({ t: i / 4, score: i === 0 ? Infinity : (i * 37) % 101 }));
  const kept = pickFrames(frames, MAX_FRAMES);
  assert.equal(kept.length, MAX_FRAMES);
  assert.equal(kept[0].t, 0);
  assert.ok(kept.every((f, i) => i === 0 || f.t > kept[i - 1].t));
  const minKept = Math.min(...kept.slice(1).map((f) => f.score));
  const maxDropped = Math.max(...frames.filter((f) => !kept.includes(f)).map((f) => f.score));
  assert.ok(minKept >= maxDropped);
  assert.deepEqual(pickFrames(frames.slice(0, 5), MAX_FRAMES), frames.slice(0, 5)); // si caben, todos
  assert.equal(MAX_FRAMES, 120);
});

test('lo que se le dice a Codex: qué es, los segundos de cada fotograma y lo que pregunta Claude', () => {
  const p = mediaPrompt({ name: 'reunion.mp4', kind: 'video', duration: 93.4, times: [1, 2.5], audio: true, question: '¿Quién habla primero?' });
  assert.match(p, /reunion\.mp4/);
  assert.match(p, /vídeo de 1:33/);
  assert.match(p, /1 s, 2,5 s/);
  assert.match(p, /¿Quién habla primero\?/);
  assert.match(p, /no inventes/i);
  const sinVoz = mediaPrompt({ name: 'a.webm', kind: 'video', duration: 5, times: [1], audio: false, question: '' });
  assert.match(sinVoz, /no tiene sonido/);
  assert.match(sinVoz, /describe/i); // sin pregunta: lo que hay
  const audio = mediaPrompt({ name: 'nota.m4a', kind: 'audio', duration: 12, times: [], audio: true, question: '' });
  assert.match(audio, /audio de 0:12/);
  assert.match(audio, /palabra por palabra/);
});

test('el WAV que se le pasa: 16 bits, mono, con su cabecera', () => {
  const bytes = wavBytes(new Float32Array([0, 1, -1, 0.5, 2]), 16000);
  const b = Buffer.from(bytes);
  assert.equal(b.toString('ascii', 0, 4), 'RIFF');
  assert.equal(b.toString('ascii', 8, 12), 'WAVE');
  assert.equal(b.readUInt16LE(22), 1); // un canal
  assert.equal(b.readUInt32LE(24), 16000);
  assert.equal(b.readUInt16LE(34), 16);
  assert.equal(b.readUInt32LE(40), 10); // 5 muestras de 2 bytes
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => b.readInt16LE(44 + i * 2)), [0, 32767, -32767, 16384, 32767]); // lo que se pasa, recortado
});

// El conjunto, con la preparación y Codex de mentira.
function make(t, { prepared, answer, enabled = true, model = 'gpt-6.3-astra', serverNull = false } = {}) {
  const asked = [];
  const records = [];
  const jobs = [];
  const tabs = new Map([['t1', { folder: dir, name: 'Proyecto' }]]);
  const media = createCodexMedia({
    tempRoot: () => path.join(dir, 'trabajo'),
    prepare: async (f, out) => {
      if (prepared instanceof Error) throw prepared;
      const p = prepared || { kind: 'audio', duration: 4, frames: [], audio: true };
      fs.mkdirSync(out, { recursive: true });
      const frames = p.frames.map((t2) => { const fp = path.join(out, `f${t2}.jpg`); fs.writeFileSync(fp, 'x'); return { t: t2, path: fp }; });
      const audio = p.audio ? path.join(out, 'audio.wav') : null;
      if (audio) fs.writeFileSync(audio, 'x');
      return { kind: p.kind, duration: p.duration, frames, audio };
    },
    server: () => (serverNull ? null : { ask: async (o) => { asked.push(o); for (const f of [...o.images, ...o.audios]) assert.ok(fs.existsSync(f)); return { ok: true, message: 'Se oye: hola', seconds: 3, ...answer }; } }),
    model: () => model,
    enabled: () => enabled,
    tabs: { get: (id) => tabs.get(id) },
    busy: (delta, tabId, what) => jobs.push([delta, tabId, what]),
    record: (r) => records.push(r),
    log: () => {},
  });
  return { media, asked, records, jobs };
}

test('un audio: va tal cual a Codex con su pregunta, y se dice lo que ha oído', async (t) => {
  const { media, asked, records, jobs } = make(t);
  const f = file('nota.m4a');
  const text = await media.understand('t1', { archivo: f, pregunta: '¿Qué dice?' });
  assert.match(text, /Codex \(gpt-6\.3-astra, razonamiento medium, 3 s\) ha escuchado nota\.m4a/);
  assert.match(text, /Se oye: hola/);
  assert.equal(asked[0].model, 'gpt-6.3-astra');
  assert.equal(asked[0].effort, 'medium');
  assert.equal(asked[0].images.length, 0);
  assert.equal(asked[0].audios.length, 1);
  assert.match(asked[0].prompt, /¿Qué dice\?/);
  assert.deepEqual(jobs.map((j) => j[0]), [1, -1]); // el indicador de Codex lo enseña mientras dura
  assert.equal(records[0].dest, 'OpenAI (Codex)'); // y queda en el «Log»
  assert.match(records[0].target, /nota\.m4a/);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'trabajo')), []); // lo preparado se borra
});

test('un vídeo: sus fotogramas y su sonido, y avisa de que lo muy breve puede no verse', async (t) => {
  const { media, asked } = make(t, { prepared: { kind: 'video', duration: 9, frames: [1, 4, 7], audio: true } });
  const text = await media.understand('t1', { archivo: file('clip.mp4') });
  assert.equal(asked[0].images.length, 3);
  assert.equal(asked[0].audios.length, 1);
  assert.match(text, /ha visto y escuchado clip\.mp4/);
  assert.match(text, /3 fotogramas/);
});

test('lo que quedó preparado de una vez anterior (la app se cerró a mitad) se borra al empezar', (t) => {
  const old = path.join(dir, 'trabajo', 'de-antes');
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, 'sonido.wav'), 'x');
  make(t);
  assert.equal(fs.existsSync(old), false);
});

test('una ruta relativa es de la carpeta de la pestaña', async (t) => {
  const { media, asked } = make(t);
  file('rel.wav');
  await media.understand('t1', { archivo: 'rel.wav' });
  assert.equal(asked.length, 1);
});

test('lo que no se puede, se dice sin enviar nada', async (t) => {
  const cases = [
    [{}, { archivo: '' }, /Falta el archivo/],
    [{}, { archivo: path.join(dir, 'no-existe.wav') }, /No encuentro/],
    [{}, { archivo: file('texto.txt') }, /no es un audio ni un vídeo/],
    [{}, { archivo: dir }, /No encuentro/], // una carpeta
    [{}, { archivo: file('grande.wav', MAX_BYTES + 1) }, /demasiado grande/],
    [{ enabled: false }, { archivo: file('a.wav') }, /«Codex asesora» está apagado/], // ni se prepara
    [{ model: null }, { archivo: file('b.wav') }, /ningún modelo de Codex que entienda audio/],
    [{ serverNull: true }, { archivo: file('c.wav') }, /no se puede usar/],
    [{ prepared: new Error('Dura más de 20 minutos') }, { archivo: file('d.wav') }, /20 minutos/],
  ];
  for (const [opts, args, why] of cases) {
    const { media, asked } = make(t, opts);
    await assert.rejects(media.understand('t1', args), why);
    assert.equal(asked.length, 0);
  }
  const { media } = make(t);
  await assert.rejects(media.understand('nadie', { archivo: file('e.wav') }), /ya no está abierta/);
});

test('si se apaga «Codex asesora» mientras se prepara el archivo, no se manda', async (t) => {
  let on = true;
  const { media, asked } = make(t);
  const tabs = new Map([['t1', { folder: dir }]]);
  const off = createCodexMedia({
    tempRoot: () => path.join(dir, 'trabajo2'),
    prepare: async (_f, out) => { on = false; fs.mkdirSync(out, { recursive: true }); const a = path.join(out, 'a.wav'); fs.writeFileSync(a, 'x'); return { kind: 'audio', duration: 3, frames: [], audio: a }; },
    server: () => ({ ask: async (o) => { asked.push(o); return { ok: true, message: 'x' }; } }),
    model: () => 'gpt-6.3-astra', enabled: () => on, tabs: { get: (id) => tabs.get(id) }, log: () => {},
  });
  void media;
  await assert.rejects(off.understand('t1', { archivo: file('h.wav') }), /Codex asesora/);
  assert.equal(asked.length, 0);
});

test('si Codex no contesta, se dice', async (t) => {
  const { media } = make(t, { answer: { ok: false, message: '', failure: 'Se ha agotado tu límite de uso' } });
  await assert.rejects(media.understand('t1', { archivo: file('f.wav') }), /límite de uso/);
  const quiet = make(t, { answer: { ok: false, message: '', timedOut: true } });
  await assert.rejects(quiet.media.understand('t1', { archivo: file('g.wav') }), /ha tardado demasiado/);
});
