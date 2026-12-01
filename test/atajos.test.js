// Los atajos de la app (src/renderer/ui/events.js) con el foco en la terminal. Escribir en ella es
// escribir en un <textarea> de xterm: si contara como un campo de texto, no funcionaría ninguno.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('la terminal no cuenta como campo de texto de la app; los demás, sí', () => {
  const [, selector] = read('src/renderer/ui/events.js').match(/e\.target\.matches\('(input, [^']+)'\)\) return;/) || [];
  assert.equal(selector, 'input, select, textarea:not(.xterm-helper-textarea)');
  // La clase es la que le pone xterm: si cambia en otra versión, hay que cambiarla aquí.
  assert.ok(read('node_modules/@xterm/xterm/lib/xterm.js').includes('xterm-helper-textarea'));
});
