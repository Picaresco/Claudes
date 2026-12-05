const test = require('node:test');
const assert = require('node:assert/strict');
const { createInstructions, DEFAULT_GENERAL, MAX_GENERAL } = require('../src/main/instructions');

function fakeStore() {
  const data = {};
  return { data, get: (key, fallback) => (key in data ? data[key] : fallback), set: (key, value) => { data[key] = value; } };
}

test('sin tocarlas, las de partida: guiar con tarjetas, lo imprescindible, instaladores sencillos y palabras sencillas', () => {
  const instructions = createInstructions({ store: fakeStore() });
  assert.equal(instructions.text(), DEFAULT_GENERAL);
  assert.match(DEFAULT_GENERAL, /tarjetas de ayuda horizontales/);
  assert.match(DEFAULT_GENERAL, /solo lo imprescindible/);
  assert.match(DEFAULT_GENERAL, /los menos clics posibles y todo empaquetado/);
  assert.match(DEFAULT_GENERAL, /no es experto/);
  assert.deepEqual(instructions.get(), { text: DEFAULT_GENERAL, isDefault: true, defaultText: DEFAULT_GENERAL, max: MAX_GENERAL });
});

test('se guardan las del usuario; vacías son ninguna, y se puede volver a las de partida', () => {
  const store = fakeStore();
  const instructions = createInstructions({ store });
  assert.equal(instructions.set('  Usa euros.\r\nFechas en español.\r  '), 'Usa euros.\nFechas en español.');
  assert.equal(store.data.generalInstructions, '  Usa euros.\nFechas en español.\n  ');
  assert.equal(instructions.get().isDefault, false);
  // Otra ejecución de la app las lee del store.
  assert.equal(createInstructions({ store }).text(), 'Usa euros.\nFechas en español.');
  assert.equal(instructions.set(''), '');
  assert.equal(instructions.get().isDefault, false); // vacías, no las de partida
  assert.equal(instructions.set(null), ''); // lo que no es texto, nada
  assert.equal(instructions.reset(), DEFAULT_GENERAL);
  assert.equal(instructions.get().isDefault, true);
});

test('no pasan de 8000 caracteres, y lo guardado que no sea texto vale como sin tocar', () => {
  const store = fakeStore();
  const instructions = createInstructions({ store });
  assert.equal(instructions.set('x'.repeat(MAX_GENERAL + 500)).length, MAX_GENERAL);
  store.data.generalInstructions = 42;
  assert.equal(instructions.text(), DEFAULT_GENERAL);
});
