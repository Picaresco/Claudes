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

test('el «⋯» de las opciones: siempre en la elegida, y en las demás al pasar el ratón o con el tabulador', () => {
  assert.match(rule('.tab-dots'), /display: none/);
  assert.match(rule('.tab:is(.selected, :hover, :focus-within) .tab-dots, .tab-dots[aria-expanded="true"]'), /display: flex/);
  // Con muchas pestañas, el ancho mínimo de la elegida gana al de las estrechas: si no, no cabe ni su nombre.
  const strong = css.indexOf('#strip #tabs .tab.selected { min-width: 104px; }');
  assert.ok(strong > 0, 'la elegida no baja de 104 px');
});
