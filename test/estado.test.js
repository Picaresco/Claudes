// state.json (src/main/store.js): pestañas, recientes, notas y opciones. No se puede perder porque
// el archivo esté ocupado, se haya quedado a medias o no se haya podido escribir.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Store } = require('../src/main/store');
const { tempDir } = require('./helpers');

const GOOD = { ui: { tabs: [{ id: 't1', name: 'web' }] } };
const busyError = () => Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
const quick = { wait: () => {} }; // sin esperas de verdad entre intentos

function scene(t, content) {
  const file = path.join(tempDir(t), 'state.json');
  if (content !== undefined) fs.writeFileSync(file, content);
  return file;
}
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const corruptCopies = (file) => fs.readdirSync(path.dirname(file)).filter((n) => /corrupt/.test(n));

test('la primera vez empieza vacío, sin avisar de nada, y guarda', (t) => {
  const file = scene(t);
  const store = new Store(file, quick);
  assert.equal(store.get('ui', null), null);
  assert.equal(store.problem, null);
  store.set('ui', GOOD.ui);
  store.flush();
  assert.deepEqual(read(file), GOOD);
});

test('si el archivo está ocupado un momento, espera y lo lee', (t) => {
  const file = scene(t, JSON.stringify(GOOD));
  let tries = 0;
  const store = new Store(file, { ...quick, read: (f) => { tries += 1; if (f === file && tries < 4) throw busyError(); return fs.readFileSync(f, 'utf8'); } });
  assert.deepEqual(store.get('ui'), GOOD.ui);
  assert.equal(store.problem, null);
});

test('si sigue ocupado no lo toma por la primera vez: avisa y no lo pisa nunca', (t) => {
  const file = scene(t, JSON.stringify(GOOD));
  const store = new Store(file, { ...quick, read: () => { throw busyError(); } });
  assert.equal(store.problem.kind, 'locked');
  store.set('ui', { tabs: [] });
  store.flush();
  assert.deepEqual(read(file), GOOD); // lo guardado sigue entero, aunque el archivo ya esté libre
});

test('ocupado, pero con una copia buena: se trabaja con la copia y tampoco se pisa', (t) => {
  const file = scene(t, JSON.stringify({ ui: 'lo último' }));
  fs.writeFileSync(`${file}.bak`, JSON.stringify(GOOD));
  const store = new Store(file, { ...quick, read: (f) => { if (f === file) throw busyError(); return fs.readFileSync(f, 'utf8'); } });
  assert.equal(store.problem.kind, 'locked');
  assert.deepEqual(store.get('ui'), GOOD.ui);
  store.set('x', 1);
  store.flush();
  assert.deepEqual(read(file), { ui: 'lo último' });
});

for (const [name, content] of [['lleno de ceros', '\0'.repeat(300)], ['vacío', ''], ['cortado', '{"ui":{"tabs":[{"id"'], ['con algo que no es un estado', '[1,2]']]) {
  test(`un archivo ${name} se recupera de la copia buena y se aparta`, (t) => {
    const file = scene(t, content);
    fs.writeFileSync(`${file}.bak`, JSON.stringify(GOOD));
    const store = new Store(file, quick);
    assert.deepEqual(store.get('ui'), GOOD.ui);
    assert.equal(store.problem.kind, 'recovered');
    assert.equal(corruptCopies(file).length, 1);
    store.set('y', 2);
    store.flush();
    assert.deepEqual(read(file), { ...GOOD, y: 2 });
  });
}

test('dañado y sin copia buena: empieza de cero, pero lo dice y lo aparta', (t) => {
  const file = scene(t, '\0\0\0');
  fs.writeFileSync(`${file}.bak`, '{roto');
  const store = new Store(file, quick);
  assert.equal(store.get('ui', null), null);
  assert.equal(store.problem.kind, 'reset');
  assert.equal(fs.readFileSync(path.join(path.dirname(file), corruptCopies(file)[0]), 'utf8'), '\0\0\0');
});

test('si falta el archivo pero está la copia buena, se recupera (no es la primera vez)', (t) => {
  const file = scene(t);
  fs.writeFileSync(`${file}.bak`, JSON.stringify(GOOD));
  const store = new Store(file, quick);
  assert.deepEqual(store.get('ui'), GOOD.ui);
  assert.equal(store.problem.kind, 'recovered');
  assert.deepEqual(corruptCopies(file), []); // no hay nada que apartar
  store.set('y', 2);
  store.flush();
  assert.deepEqual(read(file), { ...GOOD, y: 2 });
  // Y si la copia tampoco sirve, se dice.
  const bad = scene(t);
  fs.writeFileSync(`${bad}.bak`, '{roto');
  assert.equal(new Store(bad, quick).problem.kind, 'reset');
});

test('si hace falta la copia y está ocupada, se espera; si sigue así, no se guarda nada encima', (t) => {
  for (const content of ['{dañado', undefined]) { // dañado, o que falta
    const file = scene(t, content);
    fs.writeFileSync(`${file}.bak`, JSON.stringify(GOOD));
    let tries = 0;
    const busyTimes = (n) => (f) => { if (f !== file) { tries += 1; if (tries <= n) throw busyError(); } return fs.readFileSync(f, 'utf8'); };
    const locked = new Store(file, { ...quick, read: busyTimes(Infinity) });
    assert.equal(locked.problem.kind, 'locked');
    locked.set('ui', { tabs: [] });
    assert.equal(locked.flush(), false);
    assert.deepEqual(read(`${file}.bak`), GOOD);
    assert.equal(fs.existsSync(file), content !== undefined); // ni se toca ni se crea
    tries = 0;
    const waited = new Store(file, { ...quick, read: busyTimes(3) });
    assert.deepEqual(waited.get('ui'), GOOD.ui);
    assert.equal(waited.problem.kind, 'recovered');
  }
});

test('una copia apartada no pisa a otra anterior', (t) => {
  const file = scene(t, 'primer daño');
  new Store(file, quick);
  fs.writeFileSync(file, 'segundo daño');
  new Store(file, quick);
  const texts = corruptCopies(file).map((n) => fs.readFileSync(path.join(path.dirname(file), n), 'utf8')).sort();
  assert.deepEqual(texts, ['primer daño', 'segundo daño']);
});

test('lo que se ha podido leer bien se guarda como copia buena, y la copia se pone al día', (t) => {
  const file = scene(t, JSON.stringify(GOOD));
  let clock = 1000;
  const store = new Store(file, { ...quick, now: () => clock });
  assert.deepEqual(read(`${file}.bak`), GOOD);
  store.set('a', 1);
  store.flush();
  assert.deepEqual(read(`${file}.bak`), GOOD); // reciente: no se copia en cada guardado
  clock += 10 * 60 * 1000;
  store.set('b', 2);
  store.flush();
  assert.deepEqual(read(`${file}.bak`), { ...GOOD, a: 1 }); // lo que había justo antes de este guardado
  assert.deepEqual(read(file), { ...GOOD, a: 1, b: 2 });
});

test('si no se puede guardar lo dice una vez, no pierde los datos y lo consigue después', (t) => {
  const dir = tempDir(t);
  const blocker = path.join(dir, 'datos'); // un archivo donde tendría que ir la carpeta
  fs.writeFileSync(blocker, 'x');
  const problems = [];
  const store = new Store(path.join(blocker, 'state.json'), { ...quick, onProblem: (p) => problems.push(p.kind) });
  store.set('ui', GOOD.ui);
  assert.equal(store.flush(), false);
  assert.equal(store.flush(), false);
  assert.deepEqual(problems, ['save']);
  fs.rmSync(blocker);
  assert.equal(store.flush(), true);
  assert.deepEqual(read(path.join(blocker, 'state.json')), GOOD);
  assert.ok(!fs.existsSync(path.join(blocker, 'state.json.tmp')));
  store.close(); // sin reintentos pendientes
});

test('un archivo vacío pero válido no borra la copia buena', (t) => {
  const file = scene(t, '{}'); // p. ej. lo deja así un programa de copias o una mano ajena
  fs.writeFileSync(`${file}.bak`, JSON.stringify(GOOD));
  const problems = [];
  const store = new Store(file, { ...quick, onProblem: (p) => problems.push(p.kind) });
  assert.deepEqual(store.get('ui'), GOOD.ui); // se recupera de la copia…
  assert.deepEqual(problems, ['recovered']); // …y se dice
  assert.deepEqual(read(`${file}.bak`), GOOD); // …sin pisarla
  // Al guardar y volver a abrir, todo sigue ahí.
  store.set('nota', 'x');
  assert.equal(store.flush(), true);
  store.close();
  const again = new Store(file, quick);
  assert.deepEqual(again.get('ui'), GOOD.ui);
  assert.equal(again.get('nota'), 'x');
  assert.deepEqual(read(`${file}.bak`).ui, GOOD.ui);
  again.close();
  // Sin copia con datos, un archivo vacío es lo que hay (la primera vez, a medias).
  const empty = scene(t, '{}');
  const first = new Store(empty, quick);
  assert.equal(first.problem, null);
  first.close();
});

test('al poner la copia al día, un archivo vacío no sustituye a una copia con datos', (t) => {
  let clock = 0;
  const file = scene(t, JSON.stringify(GOOD));
  const store = new Store(file, { ...quick, now: () => clock });
  fs.writeFileSync(file, '{}'); // algo lo vacía con la app abierta
  clock += 10 * 60 * 1000; // toca renovar la copia
  store.set('nota', 'x');
  assert.equal(store.flush(), true);
  assert.deepEqual(read(`${file}.bak`).ui, GOOD.ui); // la copia buena no se cambia por el archivo vacío
  store.close();
});
