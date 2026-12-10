// Los cuatro retoques de SuperPowers que quedaron de la auditoría del 2026-12-10:
//   1. «Cambio pequeño» miraba archivos y ediciones, no cuánto cambiaba: reescribir un módulo entero
//      de una vez era «pequeño» y se quedaba con la pasada ligera.
//   2. La revisión visual se daba por buena con una captura cualquiera, no con los tres tamaños.
//   3. «Parece un fallo» no veía frases corrientes («se cierra al guardar») y saltaba con las que
//      solo hablan de errores («documenta los errores»).
//   4. Un componente (.jsx, .tsx, .vue, .svelte) contaba solo como algo que se ve: sin pruebas.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { createSuperpowers, looksLikeBug } = require('../src/main/superpowers');
const { createShellChanges } = require('../src/main/shell-changes');
const { Tabs } = require('../src/main/tabs');

const DIR = path.resolve('proyecto-de-prueba');
function make() {
  const tabs = new Tabs();
  const sp = createSuperpowers({ tabs, now: () => 1000 });
  Object.assign(tabs.ensure('t1'), { superpowers: true, folder: DIR });
  return { sp, tabs };
}
const reason = (sp) => sp.answer('t1').reason;
const LIGHT = /cambio pequeño: pasada ligera/;

// ── 1. El tamaño del cambio ──
test('reescribir un módulo en una sola edición no es un cambio pequeño', () => {
  const { sp } = make();
  sp.turnStarted('t1', 'Cambia el texto del botón');
  sp.toolUsed('t1', 'Edit', 'src/boton.js', DIR, { add: 3, del: 3 });
  sp.willAsk('t1');
  assert.match(reason(sp), LIGHT);

  sp.turnStarted('t1', 'Rehaz el cálculo del IVA');
  sp.toolUsed('t1', 'Write', 'src/iva.js', DIR, { add: 240, del: 180 }); // un archivo, una edición
  sp.willAsk('t1');
  assert.doesNotMatch(reason(sp), LIGHT);
  assert.match(reason(sp), /Pasa la suite de pruebas completa/);
});

test('las líneas se suman entre ediciones, y el tope es de 80 entre añadidas y quitadas', () => {
  const { sp } = make();
  sp.turnStarted('t1', 'Ajusta el carrito');
  sp.toolUsed('t1', 'Edit', 'src/carrito.js', DIR, { add: 30, del: 10 });
  sp.toolUsed('t1', 'Edit', 'src/carrito.js', DIR, { add: 25, del: 15 }); // 80 justas
  sp.willAsk('t1');
  assert.match(reason(sp), LIGHT);

  sp.turnStarted('t1', 'Ajusta el carrito otra vez');
  sp.toolUsed('t1', 'Edit', 'src/carrito.js', DIR, { add: 30, del: 10 });
  sp.toolUsed('t1', 'Edit', 'src/carrito.js', DIR, { add: 25, del: 16 }); // 81
  sp.willAsk('t1');
  assert.doesNotMatch(reason(sp), LIGHT);
});

test('cada turno empieza de cero, y lo de fuera del proyecto no cuenta', () => {
  const { sp } = make();
  sp.turnStarted('t1', 'Rehaz el módulo');
  sp.toolUsed('t1', 'Write', 'src/grande.js', DIR, { add: 500, del: 0 });
  sp.turnStarted('t1', 'Cambia una coma');
  sp.toolUsed('t1', 'Edit', 'src/grande.js', DIR, { add: 1, del: 1 });
  // Un guion de comprobación largo que deja en su carpeta temporal no agranda el cambio.
  sp.toolUsed('t1', 'Write', path.resolve(DIR, '..', 'temporal', 'comprueba.js'), DIR, { add: 400, del: 0 });
  sp.willAsk('t1');
  assert.match(reason(sp), LIGHT);
});

test('sin saber las líneas, deciden los archivos y las ediciones, como antes', () => {
  const { sp } = make();
  for (const diff of [undefined, null, {}, { add: 'muchas', del: NaN }, { add: -5, del: Infinity }, 'texto', 7]) {
    sp.turnStarted('t1', 'Cambia el texto');
    sp.toolUsed('t1', 'Edit', 'src/a.js', DIR, diff);
    sp.willAsk('t1');
    assert.match(reason(sp), LIGHT, `con ${JSON.stringify(diff)}`);
  }
  sp.turnStarted('t1', 'Cambia tres archivos');
  for (const file of ['src/a.js', 'src/b.js', 'src/c.js']) sp.toolUsed('t1', 'Edit', file, DIR, { add: 1, del: 1 });
  sp.willAsk('t1');
  assert.doesNotMatch(reason(sp), LIGHT);
});

test('lo que cambia una orden de la terminal también cuenta por sus líneas', async () => {
  const { sp } = make();
  sp.turnStarted('t1', 'Genera el cliente de la API');
  assert.deepEqual(sp.shellChanged('t1', ['salida.log', 'src/cliente.js'], [{ add: 9000, del: 0 }, { add: 300, del: 20 }]), [{ file: 'src/cliente.js', diff: { add: 300, del: 20 } }]);
  sp.willAsk('t1');
  assert.doesNotMatch(reason(sp), LIGHT); // el registro no cuenta; el código generado, sí

  sp.turnStarted('t1', 'Renombra la variable');
  sp.shellChanged('t1', ['src/cliente.js'], [{ add: 2, del: 2 }]);
  sp.willAsk('t1');
  assert.match(reason(sp), LIGHT);
  sp.turnStarted('t1', 'Renombra otra');
  sp.shellChanged('t1', ['src/cliente.js'], 'no es una lista'); // sin líneas: como antes
  sp.willAsk('t1');
  assert.match(reason(sp), LIGHT);

  // Y la foto de la carpeta se las pasa, en el mismo orden que los archivos.
  const seen = [];
  let shots = 0;
  const watcher = createShellChanges({
    wait: 0, folderOf: () => DIR, found: (...args) => seen.push(args),
    look: async () => {
      shots += 1;
      const changes = shots === 1 ? [] : [{ rel: 'src/a.js', add: 4, del: 1 }, { rel: 'datos.bin', add: null, del: null }];
      return { files: new Map(), skip: [], changes, memo: {} };
    },
  });
  watcher.turnStarted('t1');
  await watcher.settled('t1');
  watcher.toolDone('t1', 'Bash');
  await new Promise((resolve) => setTimeout(resolve, 20));
  await watcher.settled('t1');
  assert.deepEqual(seen, [['t1', ['src/a.js', 'datos.bin'], [{ add: 4, del: 1 }, { add: null, del: null }], { tests: false }]]);
  watcher.forget('t1');
});

// ── 2. Los tres tamaños de la revisión visual ──
test('la revisión visual está hecha con los tres tamaños después del último cambio', () => {
  const { sp } = make();
  const pass = (shots) => {
    sp.turnStarted('t1', 'Rediseña la cabecera');
    sp.toolUsed('t1', 'Edit', 'cabecera.css');
    sp.willAsk('t1');
    for (const widths of shots) sp.captured('t1', widths.length, widths);
    return sp.summary('t1', { tests: 'ok' });
  };
  let got = pass([[390, 1024, 1440]]);
  assert.equal(got.captures, 'ok');
  assert.deepEqual(got.lacking, []);

  got = pass([[1440]]); // una sola, de escritorio: no dice cómo se ve en el móvil
  assert.equal(got.captures, 'partial');
  assert.deepEqual(got.lacking, ['móvil', 'tableta']);
  assert.equal(got.captured, 1);

  got = pass([[390], [1440]]);
  assert.deepEqual([got.captures, got.lacking], ['partial', ['tableta']]);

  got = pass([[1440], [390], [1024]]); // en varias llamadas también vale
  assert.equal(got.captures, 'ok');

  got = pass([[375, 768, 1280]]); // otros anchos: cuenta el tamaño en el que cae cada uno
  assert.equal(got.captures, 'ok');
  got = pass([[1200, 1440, 1920]]); // tres capturas, pero las tres de escritorio
  assert.deepEqual([got.captures, got.lacking], ['partial', ['móvil', 'tableta']]);
  got = pass([[599, 600, 1199]]);
  assert.deepEqual([got.captures, got.lacking], ['partial', ['escritorio']]);

  got = pass([]);
  assert.deepEqual([got.captures, got.lacking], ['missing', []]);
});

test('un cambio visual posterior deja sin valor las capturas de antes', () => {
  const { sp } = make();
  sp.turnStarted('t1', 'Rediseña el pie');
  sp.toolUsed('t1', 'Edit', 'pie.css');
  sp.captured('t1', 2, [390, 1024]);
  sp.toolUsed('t1', 'Edit', 'pie.css'); // vuelve a cambiarlo…
  sp.willAsk('t1');
  sp.captured('t1', 1, [1440]); // …y solo mira el escritorio
  const got = sp.summary('t1', { tests: 'ok' });
  assert.deepEqual([got.captures, got.lacking, got.captured], ['partial', ['móvil', 'tableta'], 3]);
});

test('sin anchos no se sabe qué se ha visto, y sin nada visual una captura basta', () => {
  const { sp } = make();
  sp.turnStarted('t1', 'Rediseña el pie');
  sp.toolUsed('t1', 'Edit', 'pie.html');
  sp.willAsk('t1');
  sp.captured('t1', 3);
  for (const bad of [null, 'tres', [null, 'ancho', NaN, {}]]) sp.captured('t1', 1, bad);
  sp.captured('t1', 0, [390, 1024, 1440]); // una captura que no ha dado imágenes no cuenta
  const got = sp.summary('t1', { tests: 'ok' });
  assert.deepEqual([got.captures, got.lacking], ['partial', ['móvil', 'tableta', 'escritorio']]);

  sp.turnStarted('t1', 'Cambia el cálculo');
  sp.toolUsed('t1', 'Edit', 'calc.js');
  sp.willAsk('t1');
  sp.captured('t1', 1, [1440]);
  assert.deepEqual(sp.summary('t1', { tests: 'ok' }).captures, 'ok'); // no hacía falta ninguna: la que haya, bien
});

test('la tarjeta de la pasada dice qué tamaño falta', () => {
  const { passText } = require('../src/main/narrator');
  assert.match(passText({ tests: 'ok', captures: 'partial', captured: 1, lacking: ['móvil', 'tableta'] }), /capturas a medias \(falta móvil y tableta\)/);
  assert.match(passText({ tests: 'ok', captures: 'partial', captured: 2, lacking: ['tableta'] }), /capturas a medias \(falta tableta\)/);
  assert.match(passText({ tests: 'ok', captures: 'partial', captured: 1 }), /capturas a medias \(falta algún tamaño\)/); // una tarjeta guardada sin el dato
  assert.match(passText({ tests: 'ok', captures: 'ok', captured: 3, lacking: [] }), /3 capturas/);
  assert.doesNotMatch(passText({ tests: 'ok', captures: 'ok', captured: 3, lacking: [] }), /a medias/);
  // Y la fila del panel «Actividad» (activity.js, que no se puede cargar sin ventana) lleva su texto.
  const source = require('fs').readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'activity.js'), 'utf8');
  assert.match(source, /partial: \['warn', `Revisión visual a medias: falta la captura de \$\{\(pass\.lacking \|\| \[\]\)\.join\(' y '\)/);
});

// (En la prueba real, con una captura hecha, Haiku decía «no se miró ninguna imagen»: la herramienta
// se las devuelve a Claude al hacerlas, y «imágenes miradas» contaba solo los archivos que abre.)
test('lo que se le cuenta a Haiku de las capturas no le hace creer que no se han mirado', () => {
  const { deepPrompt } = require('../src/main/claims');
  const done = deepPrompt('La captura muestra bien el botón.', { verdict: 'none', files: [], captures: 1, images: 0 });
  assert.match(done, /Capturas de pantalla hechas: 1 \(la herramienta le devuelve las imágenes al hacerlas, así que las ha visto\)\. Otros archivos de imagen que ha abierto: 0\./);
  assert.doesNotMatch(done, /Imágenes miradas/);
  const none = deepPrompt('Hecho.', { verdict: 'none', files: [], captures: 0, images: 2 });
  assert.match(none, /Capturas de pantalla hechas: 0\. Otros archivos de imagen que ha abierto: 2\./);
});

// ── 3. «Parece un fallo» ──
test('frases corrientes de algo que falla: parece un fallo', () => {
  const bugs = [
    'Arregla el cálculo del IVA', 'Corrige el total', 'Hay que corregir el pie', 'Repara el enlace de la portada', 'Soluciona lo del login',
    'Al guardar sale un error', 'Me da error 500 al entrar', 'El login falla con contraseñas con ñ', 'Ayer falló la copia', 'Hay un fallo en el carrito',
    'La app se cierra al guardar', 'Se me cierra sola', 'Se cierra de repente cuando abro un pedido',
    'La página sale en blanco', 'Se queda en blanco al entrar', 'Se queda colgado al exportar', 'Se queda pensando y no termina',
    'El botón no funciona', 'No me guarda los cambios', 'No se ve el menú en el móvil', 'No aparece el total', 'El formulario no envía nada', 'No hace nada al pulsar',
    'Ha dejado de funcionar el buscador', 'Dejó de enviar los correos',
    'El total se calcula mal', 'El IVA sale mal', 'En el móvil se ve mal', 'Está mal el descuento',
    'El botón desaparece al bajar', 'Los datos se pierden al recargar', 'Los pedidos se duplican',
    'Me da un 500 al entrar', 'La web se cae cada noche', 'Peta al abrir el informe', 'Está roto el enlace',
    'TypeError: Cannot read properties of undefined', 'Da una excepción al importar', 'Fix the login', "The button doesn't work", 'This is broken',
    'No hay errores en la consola pero no carga', 'Documenta los errores y arregla el del login', 'Cuando falla la red, la app se cuelga',
    'EL BOTÓN NO FUNCIONA', 'Se quedó en blanco… y FALLÓ',
  ];
  for (const said of bugs) assert.equal(looksLikeBug(said), true, said);
});

test('hablar de errores o pedir algo nuevo no es un fallo', () => {
  const calm = [
    'Documenta los errores', 'Documenta los posibles errores de la API', 'Añade un mensaje de error si falta el nombre', 'Diseña la página de error 404',
    'Añade manejo de errores a la subida', 'Traduce los mensajes de error al inglés', 'Lista los códigos de error', 'Explícame el error de antes',
    'Valida el formulario y muestra los errores debajo de cada campo', 'Añade una prueba para el caso de error',
    'Si falla el pago, muestra un aviso', 'Cuando falle la conexión, reintenta tres veces', 'En caso de error, vuelve a la portada',
    'Si hay algún error, avísame', 'Pasa el lint y comprueba que no hay errores', 'Que compile sin errores', 'Hazlo a prueba de fallos',
    'Registra los errores en un archivo', 'Captura las capturas y gestiona los errores de red',
    'Añade un ErrorBoundary', 'Edita errores.js', 'Abre error.log',
    'Reparte el espacio entre las tres columnas', 'Añade un pétalo más al logo', 'No va a hacer falta el pie', 'Todas las páginas a excepción de la portada',
    'Añade un botón para exportar a PDF', 'Rediseña la cabecera', 'Deja el campo en blanco por defecto', 'Haz que el aviso desaparezca a los tres segundos',
    'Que el menú se cierre al pulsar fuera', '', null, undefined, 42,
  ];
  for (const said of calm) assert.equal(looksLikeBug(said), false, String(said));
});

test('el aviso de reproducirlo sale con las frases nuevas y no con las que solo hablan de errores', () => {
  const { sp } = make();
  sp.turnStarted('t1', 'La app se cierra al guardar');
  assert.match(sp.bugHint('t1'), /reprodúcelo/);
  sp.turnStarted('t1', 'Documenta los errores');
  assert.equal(sp.bugHint('t1'), null);
  // Lo que cuenta es lo que escribió el usuario, no lo que le añade la app.
  sp.turnStarted('t1', 'Documenta los errores\n\n[ClaudHome: arregla lo que falle]', 'Documenta los errores');
  assert.equal(sp.bugHint('t1'), null);
});

// ── 4. Los componentes: vista y lógica ──
test('un componente cuenta como algo que se ve y como lógica: capturas y pruebas', () => {
  const { sp } = make();
  for (const file of ['src/Carrito.jsx', 'src/Carrito.tsx', 'src/Carrito.vue', 'src/Carrito.svelte', 'SRC/CARRITO.TSX']) {
    sp.turnStarted('t1', 'Añade el descuento al carrito');
    sp.toolUsed('t1', 'Edit', file, DIR, { add: 4, del: 1 });
    sp.willAsk('t1');
    const text = reason(sp);
    assert.match(text, /Pasa las pruebas que tenga el proyecto y que toquen lo cambiado/, file);
    assert.match(text, new RegExp(`Has cambiado archivos que se ven \\(${path.basename(file).replace('.', '\\.')}\\)`), file);
  }
  // Lo que solo es de vista sigue sin pedir pruebas.
  sp.turnStarted('t1', 'Cambia el color del botón');
  sp.toolUsed('t1', 'Edit', 'src/boton.css', DIR, { add: 1, del: 1 });
  sp.willAsk('t1');
  assert.match(reason(sp), /No hace falta escribir pruebas nuevas para un cambio que solo cambia cómo se ve/);
});

test('un fallo arreglado en un componente pide verlo reproducido, y en uno grande, las pruebas que falten', () => {
  const { sp } = make();
  sp.turnStarted('t1', 'El carrito calcula mal el total');
  sp.toolUsed('t1', 'Edit', 'src/Carrito.jsx', DIR, { add: 2, del: 2 });
  sp.willAsk('t1');
  assert.match(reason(sp), /no ha visto una prueba que fallara antes del arreglo/);
  assert.equal(sp.summary('t1', { tests: 'ok' }).repro, 'missing');

  sp.turnStarted('t1', 'Rehaz el carrito');
  sp.toolUsed('t1', 'Write', 'src/Carrito.tsx', DIR, { add: 200, del: 150 });
  sp.willAsk('t1');
  assert.match(reason(sp), /añade las pruebas que falten para la lógica cambiada/);
});
