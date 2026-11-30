// Cómo lee limits.js las conversaciones: por trozos de 4 MB y quedándose solo con las líneas que
// llevan el uso. Lo importante es que cuente lo mismo caigan donde caigan los cortes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Limits } = require('../src/main/limits');
const { tempDir } = require('./helpers');

const CHUNK = 4 * 1024 * 1024; // el mismo que limits.js

const answer = (id, output, extra = {}) => JSON.stringify({
  type: 'assistant', sessionId: 'conv', requestId: `r${id}`, timestamp: new Date().toISOString(),
  message: { id: `m${id}`, model: 'x', ...extra, usage: { input_tokens: 1, output_tokens: output } },
});
// Una línea de usuario (sin uso) que ocupa justo `bytes`, con su salto de línea.
function filler(bytes, char = 'a') {
  const empty = Buffer.byteLength('{"type":"user","text":""}\n');
  const size = Buffer.byteLength(char);
  const room = bytes - empty;
  return `{"type":"user","text":"${char.repeat(Math.floor(room / size))}${'a'.repeat(room % size)}"}\n`;
}

function reader(t) {
  const file = path.join(tempDir(t), 'conv.jsonl');
  const limits = new Limits({ store: { get: (_k, fallback) => fallback, set() {} }, send() {}, log() {} });
  let offset = 0;
  return {
    file,
    limits,
    write: (content) => fs.writeFileSync(file, content),
    append: (content) => fs.appendFileSync(file, content),
    // Lee desde donde iba la vez anterior, como scan(). Devuelve hasta dónde ha llegado.
    read: async (end = fs.statSync(file).size) => { offset = await limits.readFrom(file, offset, end); return offset; },
    outputs: () => [...limits.answers.values()].map((a) => a.output).sort((a, b) => a - b),
  };
}

test('una respuesta partida entre dos trozos se cuenta igual, caiga donde caiga el corte', async (t) => {
  const text = answer(1, 7, { content: 'ñandú 🚀' });
  const bytes = Buffer.from(text);
  const usage = bytes.indexOf('"usage"');
  const rocket = bytes.indexOf(Buffer.from('🚀'));
  // Cortes: en el salto anterior, al principio, dentro de un carácter de varios bytes, dentro de
  // "usage", al final de la línea y justo en su salto.
  for (const at of [-1, 0, 1, rocket + 2, usage, usage + 3, usage + 6, bytes.length - 1, bytes.length, bytes.length + 1]) {
    const r = reader(t);
    r.write(`${filler(CHUNK - at)}${text}\n${answer(2, 9)}\n`);
    assert.equal(await r.read(), fs.statSync(r.file).size, `corte en ${at}`);
    assert.deepEqual(r.outputs(), [7, 9], `corte en ${at}`);
  }
});

test('una línea mayor que el trozo no impide contar lo que viene detrás', async (t) => {
  const r = reader(t);
  r.write(filler(2 * CHUNK + 12345, 'é') + `${answer(1, 3, { content: 'ü'.repeat(CHUNK) })}\n${answer(2, 4)}\n`);
  assert.equal(await r.read(), fs.statSync(r.file).size);
  assert.deepEqual(r.outputs(), [3, 4]);
});

test('solo cuentan las respuestas: nombrar el uso en otra línea no, y varias veces en una es una', async (t) => {
  const r = reader(t);
  const quoted = JSON.stringify({ type: 'user', message: { content: 'x', note: { usage: { output_tokens: 99 }, role: 'assistant' } } });
  const twice = answer(1, 5, { content: [{ usage: { output_tokens: 50 } }, { usage: {} }] });
  const synthetic = answer(3, 70, { model: '<synthetic>' });
  r.write(`${quoted}\n${twice}\n{"type":"assistant","usage" roto\n${synthetic}\n${answer(2, 6)}\n`);
  await r.read();
  assert.deepEqual(r.outputs(), [5, 6]);
  assert.deepEqual(r.limits.sessions.get('conv'), { input: 2, output: 11, cacheWrite: 0, cacheRead: 0, total: 13 });
});

test('sin la conversación en la línea, la respuesta es de la de su archivo (también en un subagente)', async (t) => {
  const r = reader(t);
  const bare = (id) => { const entry = JSON.parse(answer(id, id)); delete entry.sessionId; return `${JSON.stringify(entry)}\n`; };
  r.write(bare(1));
  await r.read();
  const sub = path.join(path.dirname(r.file), 'madre', 'subagents', 'agent-x.jsonl');
  fs.mkdirSync(path.dirname(sub), { recursive: true });
  fs.writeFileSync(sub, bare(2));
  await r.limits.readFrom(sub, 0, fs.statSync(sub).size);
  assert.deepEqual([...r.limits.sessions.keys()].sort(), ['conv', 'madre']);
});

test('avanza hasta el último salto de línea, haya o no respuestas, y lo demás queda para luego', async (t) => {
  const r = reader(t);
  const plain = '{"type":"user"}\n{"type":"system"}\n';
  r.write(`${plain}{"type":"us`);
  assert.equal(await r.read(), Buffer.byteLength(plain));
  assert.deepEqual(r.outputs(), []);
  // La última línea, entera pero sin su salto: todavía no cuenta.
  r.write(`${plain}${answer(1, 8)}`);
  assert.equal(await r.read(), Buffer.byteLength(plain));
  assert.deepEqual(r.outputs(), []);
  r.append(`\r\n${answer(2, 2)}\r\n`);
  assert.equal(await r.read(), fs.statSync(r.file).size);
  assert.deepEqual(r.outputs(), [2, 8]);
});

test('lo que haya más allá del tamaño visto no se lee, y si el archivo se ha acortado, se para', async (t) => {
  const r = reader(t);
  const first = `${answer(1, 1)}\n`;
  r.write(`${first}${answer(2, 2)}\n`);
  assert.equal(await r.read(Buffer.byteLength(first)), Buffer.byteLength(first));
  assert.deepEqual(r.outputs(), [1]);
  // Se pide más de lo que hay (se ha acortado entre medirlo y leerlo).
  assert.equal(await r.read(fs.statSync(r.file).size + 2 * CHUNK), fs.statSync(r.file).size);
  assert.deepEqual(r.outputs(), [1, 2]);
  assert.equal(await r.limits.readFrom(path.join(path.dirname(r.file), 'no-existe.jsonl'), 5, 10), 5);
});
