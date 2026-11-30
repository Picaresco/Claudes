// Mirar si hay unos archivos sin acaparar los hilos de la app (src/main/probe.js): una pregunta a una
// carpeta de red que no contesta ocupa un hilo aunque ya no se espere la respuesta.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createProbe, unitOf } = require('../src/main/probe');

const flush = () => new Promise((resolve) => { setImmediate(resolve); });
const soon = () => Date.now() + 30;
const later = () => Date.now() + 60000;
const slow = { timeout: true };
// Todas fallan porque no contestan (se espera a todas desde el principio).
const fail = (...waits) => Promise.all(waits.map((wait) => assert.rejects(wait, slow)));
// Y fallan ya, sin esperar a su límite.
const failNow = (...waits) => Promise.race([fail(...waits), flush().then(flush).then(() => { throw new Error('siguen esperando'); })]);

// Un disco de mentira: cada pregunta se queda sin contestar hasta answer(archivo).
function scene() {
  const open = new Map();
  const asked = [];
  const probe = createProbe({
    home: 'c:',
    stat: (file) => { asked.push(file); return new Promise((resolve, reject) => { open.set(file, { resolve, reject }); }); },
  });
  const answer = async (file, value = file) => { open.get(file).resolve(value); open.delete(file); await flush(); };
  return { probe, asked, open, answer };
}

test('la unidad es la letra, o el servidor de una ruta de red', () => {
  assert.equal(unitOf('C:\\Docs\\a.pdf'), 'c:');
  assert.equal(unitOf('z:/datos'), 'z:');
  assert.equal(unitOf('\\\\NAS\\datos\\a.pdf'), '\\\\nas');
  assert.equal(unitOf('//nas/otra/b.pdf'), '\\\\nas');
  assert.equal(unitOf(''), '');
});

test('a cada unidad se le pregunta de uno en uno', async () => {
  const s = scene();
  const all = ['Z:\\a', 'Z:\\b', 'Z:\\c'].map((file) => s.probe(file, later()));
  assert.deepEqual(s.asked, ['Z:\\a']);
  await s.answer('Z:\\a');
  assert.deepEqual(s.asked, ['Z:\\a', 'Z:\\b']);
  await s.answer('Z:\\b');
  await s.answer('Z:\\c');
  assert.deepEqual(await Promise.all(all), ['Z:\\a', 'Z:\\b', 'Z:\\c']);
});

test('como mucho, a dos unidades a la vez, además de la del usuario', async () => {
  const s = scene();
  const all = ['W:\\a', 'X:\\a', 'Y:\\a', 'C:\\a'].map((file) => s.probe(file, later()));
  assert.deepEqual(s.asked, ['W:\\a', 'X:\\a', 'C:\\a']);
  await s.answer('C:\\a'); // la del usuario no deja sitio a otra
  assert.equal(s.asked.length, 3);
  await s.answer('X:\\a');
  assert.deepEqual(s.asked.slice(3), ['Y:\\a']);
  await s.answer('W:\\a');
  await s.answer('Y:\\a');
  await Promise.all(all);
  // Ni quita sitio a las demás si es la primera.
  const first = scene();
  ['C:\\a', 'W:\\a', 'X:\\a', 'Y:\\a'].forEach((file) => { first.probe(file, soon()).catch(() => { /* no contesta */ }); });
  assert.deepEqual(first.asked, ['C:\\a', 'W:\\a', 'X:\\a']);
});

test('si una unidad no contesta, no se le pregunta más hasta que lo haga', async () => {
  const s = scene();
  await fail(s.probe('Z:\\a', soon()), s.probe('Z:\\b', soon()));
  assert.deepEqual(s.asked, ['Z:\\a']); // la segunda no llegó a hacerse
  // Las siguientes no esperan ni ocupan otro hilo.
  await failNow(s.probe('Z:\\a', later()));
  assert.deepEqual(s.asked, ['Z:\\a']);
  await s.answer('Z:\\a');
  const again = s.probe('Z:\\b', later());
  assert.deepEqual(s.asked, ['Z:\\a', 'Z:\\b']);
  await s.answer('Z:\\b');
  assert.equal(await again, 'Z:\\b');
});

test('con dos unidades que no contestan, no se pregunta a otras, pero sí a la del usuario', async () => {
  const s = scene();
  await fail(s.probe('X:\\a', soon()), s.probe('\\\\nas\\datos\\a', soon()));
  await failNow(s.probe('Y:\\a', later()));
  const mine = s.probe('C:\\a', later());
  await s.answer('C:\\a');
  assert.equal(await mine, 'C:\\a');
  assert.deepEqual(s.asked, ['X:\\a', '\\\\nas\\datos\\a', 'C:\\a']);
  await s.answer('X:\\a');
  const other = s.probe('Y:\\a', later());
  await s.answer('Y:\\a');
  assert.equal(await other, 'Y:\\a');
});

test('las que ya esperaban turno tampoco siguen esperando si se sabe que no les va a tocar', async () => {
  const s = scene();
  const blocked = fail(s.probe('X:\\a', soon()), s.probe('Y:\\a', soon()));
  const queued = fail(s.probe('X:\\b', later()), s.probe('Z:\\a', later()));
  await blocked;
  await Promise.race([queued, flush().then(flush).then(() => { throw new Error('siguen esperando'); })]);
  assert.deepEqual(s.asked, ['X:\\a', 'Y:\\a']);
});

test('lo que no existe falla con su motivo y deja sitio a la siguiente', async () => {
  const s = scene();
  const gone = s.probe('Z:\\a', later());
  const next = s.probe('Z:\\b', later());
  s.open.get('Z:\\a').reject(Object.assign(new Error('no existe'), { code: 'ENOENT' }));
  await assert.rejects(gone, { code: 'ENOENT' });
  await flush();
  await s.answer('Z:\\b');
  assert.equal(await next, 'Z:\\b');
});
