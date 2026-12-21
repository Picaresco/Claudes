// Solo cuenta la última petición (src/renderer/ui/latest.js): lo usa la vista «Lo que recibe Claude».
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'latest.js')).href);

test('un cambio lento que acaba tarde no pisa lo que se pidió después', async () => {
  const { createLatest } = await load();
  const ask = createLatest();
  const other = createLatest(); // otra pestaña: cada una lleva su cuenta
  let shown = '';
  const paint = async (answer) => { const newest = ask(); const text = await answer; if (newest()) shown = text; };
  let finishOld;
  const old = paint(new Promise((resolve) => { finishOld = resolve; }));
  other();
  await paint(Promise.resolve('lo nuevo'));
  finishOld('lo viejo');
  await old;
  assert.equal(shown, 'lo nuevo');
  await paint(Promise.resolve('y lo siguiente'));
  assert.equal(shown, 'y lo siguiente');
});
