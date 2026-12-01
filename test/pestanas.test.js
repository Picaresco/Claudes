// Las pestañas de la barra superior (src/renderer/styles.css).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');

// Lo que dice la regla que empieza justo por ese selector.
function rule(selector) {
  const line = css.split(/\r?\n/).find((text) => text.startsWith(`${selector} {`));
  assert.ok(line, `falta la regla «${selector}»`);
  return line;
}

test('el fondo de la pestaña no tapa ni su nombre ni el cuadro para cambiarlo', () => {
  // El fondo va en posición absoluta: se pinta encima de lo que no tenga «position», aunque vaya antes.
  assert.match(rule('.tab-shape'), /position: absolute/);
  for (const selector of ['.tab-main', '.tab .tab-edit']) assert.match(rule(selector), /[{;] position: relative;/, selector);
});
