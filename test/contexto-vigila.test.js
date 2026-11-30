// Lo que se sabe de los elementos de «Contexto» para el botón de la barra: qué se mira, cuándo y qué
// respuesta vale (src/renderer/ui/context-watch.js). Es un módulo ESM: se carga con import().
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'context-watch.js')));
const flush = () => new Promise((resolve) => { setImmediate(resolve); });
const here = { exists: true };
const gone = { exists: false };
const slow = { exists: false, slow: true };

// Cada consulta se queda sin contestar hasta s.answer(infos) (o s.fail()).
async function scene({ changed = () => {} } = {}) {
  const { createWatch } = await load();
  const s = { asked: [], told: [], open: [] };
  s.watch = createWatch({
    ask: (items) => { s.asked.push(items); return new Promise((resolve, reject) => { s.open.push({ resolve, reject }); }); },
    changed: (tab, moved) => { s.told.push(moved); changed(tab, s); },
  });
  s.answer = async (...infos) => { s.open.shift().resolve(infos); await flush(); };
  s.fail = async () => { s.open.shift().reject(new Error('fallo')); await flush(); };
  return s;
}
const tabWith = (...items) => ({ context: { note: '', items } });

test('solo mira lo activo: lo desactivado puede estar en una carpeta de red que no contesta', async () => {
  const s = await scene();
  const on = { path: 'C:\\a.pdf', enabled: true };
  const off = { path: 'Z:\\b.pdf', enabled: false };
  const tab = tabWith(on, off);
  assert.equal(s.watch.missing(tab), true);
  s.watch.look(tab);
  assert.deepEqual(s.asked, [[on]]);
  await s.answer(here);
  assert.equal(s.watch.missing(tab), false); // lo desactivado no cuenta
  assert.equal(s.watch.info(on), here);
  assert.equal(s.watch.info(off), null);
  off.enabled = true; // al activarlo, sí hace falta
  assert.equal(s.watch.missing(tab), true);
  s.watch.look(tabWith());
  s.watch.look(tabWith({ path: 'C:\\c.pdf', enabled: false }));
  s.watch.look({});
  assert.equal(s.asked.length, 1); // sin nada activo, no pregunta
});

test('si piden mirar otra vez mientras se mira, se repite una vez al acabar', async () => {
  const s = await scene();
  const item = { path: 'C:\\a.pdf' };
  const tab = tabWith(item);
  s.watch.look(tab);
  s.watch.look(tab);
  s.watch.look(tab);
  assert.equal(s.asked.length, 1);
  await s.answer(here); // se miró antes de borrar el archivo
  assert.equal(s.asked.length, 2);
  await s.answer(gone);
  assert.equal(s.watch.info(item), gone);
  assert.equal(s.asked.length, 2);
  assert.deepEqual(s.told, [false, true]); // la segunda vez, ha desaparecido
  s.watch.look(tab); // y se puede volver a mirar después
  assert.equal(s.asked.length, 3);
});

test('cada pestaña se mira por su cuenta', async () => {
  const s = await scene();
  s.watch.look(tabWith({ path: 'Z:\\a.pdf' }));
  s.watch.look(tabWith({ path: 'C:\\b.pdf' }));
  assert.equal(s.asked.length, 2);
});

test('lo que se añade mientras se mira se mira al acabar', async () => {
  const added = { path: 'C:\\nuevo.pdf' };
  const s = await scene({ changed: (tab, now) => { if (now.watch.missing(tab)) now.watch.look(tab); } });
  const first = { path: 'C:\\a.pdf' };
  const tab = tabWith(first);
  s.watch.look(tab);
  tab.context.items.push(added);
  await s.answer(here);
  assert.deepEqual(s.asked, [[first], [first, added]]);
  await s.answer(here, here);
  assert.equal(s.watch.info(added), here);
  assert.equal(s.asked.length, 2);
});

test('una respuesta antigua del panel no pisa otra más reciente, y se sabe que es antigua', async () => {
  const s = await scene();
  const item = { path: 'C:\\a.pdf' };
  const tab = tabWith(item);
  const panel = s.watch.turn(); // el panel pregunta y tarda (cuenta una carpeta grande)
  s.watch.look(tab);
  await s.answer(gone);
  assert.deepEqual(s.watch.learn([item], [here], panel), { moved: false, old: true });
  assert.equal(s.watch.info(item), gone);
  // Si dicen lo mismo, no es antigua; y una más reciente sí vale.
  assert.deepEqual(s.watch.learn([item], [gone], panel), { moved: false, old: false });
  assert.deepEqual(s.watch.learn([item], [here], s.watch.turn()), { moved: true, old: false });
  assert.equal(s.watch.info(item), here);
});

test('y al revés: si el panel pregunta después, vale lo suyo', async () => {
  const s = await scene();
  const item = { path: 'C:\\a.pdf' };
  s.watch.look(tabWith(item));
  s.watch.learn([item], [gone], s.watch.turn());
  await s.answer(here);
  assert.equal(s.watch.info(item), gone);
  assert.deepEqual(s.told, [false]);
});

test('de lo que no contesta vale lo de antes, aunque sea de una pregunta anterior', async () => {
  const s = await scene();
  const item = { path: 'Z:\\a.pdf' };
  const tab = tabWith(item);
  const panel = s.watch.turn();
  s.watch.look(tab);
  await s.answer(slow);
  assert.equal(s.watch.info(item), null);
  assert.equal(s.watch.missing(tab), false); // ya se ha mirado: no se repite sin fin
  s.watch.learn([item], [here], panel);
  assert.equal(s.watch.info(item), here);
  s.watch.look(tab);
  await s.answer(slow);
  assert.equal(s.watch.info(item), here);
  assert.deepEqual(s.told, [false, false]);
});

test('si la consulta falla, no se repite sin fin y se puede volver a mirar', async () => {
  const s = await scene({ changed: (tab, now) => { if (now.watch.missing(tab)) now.watch.look(tab); } });
  const item = { path: 'C:\\a.pdf' };
  const tab = tabWith(item);
  s.watch.look(tab);
  await s.fail();
  assert.equal(s.asked.length, 1);
  assert.equal(s.watch.info(item), null);
  s.watch.look(tab);
  await s.answer(here);
  assert.equal(s.watch.info(item), here);
});
