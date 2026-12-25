// La tarjeta de la pestaña en palabras (src/renderer/ui/tabcard-words.js): las cifras en corto y lo que ha
// aportado SuperPowers, sin comparar cuando hay pocos datos.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'tabcard-words.js')).href);
const side = (o) => ({ turns: 0, minutes: 0, fixed: 0, tested: 0, green: 0, detail: 0, code: 0, added: 0, ...o });

test('SuperPowers en la tarjeta: solo dice lo que se sabe, y compara con al menos tres tareas de cada lado', async () => {
  const { powerLines } = await load();
  const nb = String.fromCharCode(0xa0);
  assert.deepEqual(powerLines({ with: side({ turns: 10, fixed: 3, tested: 9, green: 8, detail: 8, code: 5, added: 2 }), without: side({ turns: 51, tested: 25, green: 20 }), codex: 73 }), [
    `Tras la pasada final cambió algo en 3 de 10 (30${nb}%)`,
    'De las 8 últimas: código en 5, pruebas en 2',
    'Pruebas en verde al terminar: 8 de 9 (sin: 20 de 25)',
    'Codex señaló 73 posibles problemas',
  ]);
  const few = powerLines({ with: side({ turns: 2, fixed: 1, tested: 2, green: 1, detail: 2 }), without: side({ turns: 9, tested: 9, green: 9 }), codex: 1 });
  assert.deepEqual(few.slice(1), ['Pruebas en verde al terminar: 1 de 2', 'Codex señaló un posible problema']);
  assert.equal(powerLines({ with: side({ turns: 1 }), without: side(), codex: 0 }).length, 1); // ni pruebas ni Codex: no se nombran
});

test('las cifras de la tarjeta, en corto', async () => {
  const { tokens, mins } = await load();
  assert.deepEqual([tokens(900), tokens(149200), tokens(2300000)], ['900', '149 mil', '2,3 M']);
  assert.deepEqual([mins(6.8), mins(0.5), mins(0)], ['6,8 min', '30 s', '1 s']);
});
