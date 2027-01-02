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

test('caben 10 proyectos, y el aviso al pasarse dice el máximo de verdad', async () => {
  const { MAX_TABS } = await import('../src/renderer/ui/constants.js');
  assert.equal(MAX_TABS, 10);
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
  assert.match(readme, new RegExp(`Hasta ${MAX_TABS} proyectos abiertos`));
});

test('cada paso con que se compacta la barra superior tiene sus estilos, y el último deja las pestañas en su icono', () => {
  const render = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'render.js'), 'utf8');
  const last = Number(/MAX_STRIP = (\d+)/.exec(render)[1]);
  // Con 10 pestañas en la ventana más pequeña (720 px) quedan 355 px: 9 de 26, la elegida de 90 y los huecos.
  const width = (selector) => Number(/min-width: (\d+)px/.exec(rule(selector))[1]);
  const total = 9 * width(`#strip[data-compact="${last}"] .tab`) + width(`#strip[data-compact="${last}"] #tabs .tab.selected`) + 9 * 2 + 10;
  assert.ok(total <= 355, `no caben: ${total} px`);
  // Lo que se quita en un paso sigue quitado en los siguientes.
  for (const line of css.split(/\r?\n/)) {
    if (!/^#strip:is\(/.test(line) || /min-width: 64px/.test(line)) continue;
    assert.ok(line.includes(`[data-compact="${last}"]`), line);
  }
});
