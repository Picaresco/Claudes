// Botón «Workflow»: qué se envía al modelo, cómo se comprueba lo que devuelve, cuándo se
// rehace el mapa y dónde va cada cosa al dibujarlo.
process.env.CLAUDES_WORKFLOW_EVERY_MS = '60'; // el ciclo de 5 minutos, en milisegundos para las pruebas
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { tempDir } = require('./helpers');
const digest = require('../src/main/workflow-digest');
const { createWorkflow, validate, fullPrompt, refreshPrompt, GUIDE } = require('../src/main/workflow');

const loadLayout = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'workflow-layout.js')).href);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Al acabar una prueba con el mapa abierto: se para y se espera a lo que estuviera a medias, antes de
// que se borren sus carpetas. En Windows, borrar una carpeta que se está leyendo da EBUSY; visto en
// GitHub, eso además dejaba el mapa sin parar y el proceso de pruebas colgado.
async function quiet(...workflows) {
  for (const w of workflows) w.stop();
  await wait(200);
}
async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await wait(10); }
  return false;
}
// Las claves de prueba se montan al ejecutar: así este archivo no dispara el aviso de claves.
const fakeKey = () => `sk-ant-${'Ab3'.repeat(12)}`;

function project(t) {
  const dir = tempDir(t);
  const w = (rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
  w('package.json', '{"name":"tienda","main":"src/index.js"}\n');
  w('README.md', '# Tienda\nVende pan.\n');
  w('src/index.js', "const http = require('http');\nconst db = require('./db');\nhttp.createServer(handler).listen(8080);\nfunction handler(req, res) { db.save(req); }\n");
  w('src/db.js', `const password = "${'Pw9'.repeat(4)}Zq";\nmodule.exports = { save() {} };\n`);
  w('.env', `ANTHROPIC_KEY=${fakeKey()}\n`);
  w('logo.png', 'PNG');
  w('node_modules/x/index.js', 'module.exports = 1;\n');
  return dir;
}

const MAP = {
  resumen: 'Una tienda que guarda pedidos',
  bloques: [
    { id: 'cliente', nombre: 'Cliente', tipo: 'persona', resumen: 'Hace pedidos' },
    { id: 'api', nombre: 'Servidor', tipo: 'nucleo', resumen: 'Recibe y guarda pedidos' },
    { id: 'bd', nombre: 'Base de datos', tipo: 'datos', resumen: 'Pedidos guardados' },
    { id: 'pago', nombre: 'Pasarela', tipo: 'externo', resumen: 'Cobra' },
  ],
  modulos: [
    { id: 'http', bloque: 'api', nombre: 'Servidor HTTP', sub: 'src/index.js', detalle: ['Escucha en el puerto 8080'], archivos: ['src/index.js'], reglas: [{ texto: 'Solo pedidos válidos', fuente: 'src/index.js' }], bucles: [{ texto: 'Inventado', fuente: 'no/existe.js' }] },
    { id: 'guarda', bloque: 'api', nombre: 'Guardado', sub: 'src/db.js', detalle: [], archivos: ['src/db.js'] },
    { id: 'huerfano', bloque: 'nada', nombre: 'Sin bloque' },
  ],
  flechas: [
    { de: 'cliente', a: 'api', tipo: 'datos', texto: 'pide' },
    { de: 'api', a: 'bd', tipo: 'datos', texto: 'guarda', doble: true },
    { de: 'api', a: 'pago', tipo: 'regla', texto: '✕ con token' },
    { de: 'api', a: 'fantasma', tipo: 'datos', texto: 'rota' },
  ],
  internas: [{ de: 'http', a: 'guarda', tipo: 'datos' }],
  reglas: [{ bloque: 'api', texto: 'Solo desde la red local', fuente: 'src/index.js' }],
};

test('la guía del Workflow (SKILL.md) está completa y los dos motores la reciben entera', () => {
  assert.equal(GUIDE.name, 'workflow-de-proyecto');
  assert.match(GUIDE.version, /^\d+$/);
  assert.equal(GUIDE.number, Number(GUIDE.version));
  for (const part of ['## Método', '## Cómo escribir', '## Formato', '## Ejemplo', '"flechas"', 'persona | interfaz | nucleo | proceso | datos | externo']) assert.ok(GUIDE.body.includes(part), `falta «${part}»`);
  // El ejemplo de la guía es un mapa válido: lo que se pide se puede dibujar.
  const example = JSON.parse(/## Ejemplo[\s\S]*?```\n([\s\S]*?)\n```/.exec(GUIDE.body)[1]);
  const map = validate(example);
  assert.equal(map.bloques.length, 5);
  assert.equal(map.flechas.length, 4);
  assert.deepEqual(map.stack.map((s) => s.nombre), ['Python', 'FastAPI', 'PostgreSQL', 'Vue', 'Docker Compose']);
  assert.equal(map.stack[0].version, '3.12');
  const full = fullPrompt({ name: 'tienda', text: 'MATERIAL', partial: false });
  const again = refreshPrompt({ name: 'tienda', text: 'CAMBIOS', map, changes: { added: [], modified: ['a.js'], removed: [] } });
  for (const prompt of [full, again]) assert.ok(prompt.includes(GUIDE.body));
  assert.ok(full.endsWith('MATERIAL') && again.endsWith('CAMBIOS'));
});

test('lo que se envía: sin .env, binarios ni node_modules, y lo que parece una clave sale tapado', async (t) => {
  const dir = project(t);
  const { files } = await digest.listFiles(dir);
  const rels = files.map((f) => f.rel);
  assert.ok(rels.includes('src/index.js') && rels.includes('package.json'));
  assert.ok(!rels.includes('.env') && !rels.includes('logo.png') && !rels.some((r) => r.startsWith('node_modules/')));
  assert.equal(rels[0], 'package.json'); // los manifiestos, primero
  const shown = await digest.material(dir);
  assert.match(shown.text, /createServer/);
  assert.ok(!shown.text.includes('Pw9Pw9Pw9Pw9Zq'), 'la contraseña no sale');
  assert.ok(!shown.text.includes(fakeKey()));
  assert.ok(shown.masked >= 1);
  assert.deepEqual(new Set(shown.used), new Set(['package.json', 'README.md', 'src/index.js', 'src/db.js']));
});

test('la huella dice qué archivos han cambiado, sin releer los que no', async (t) => {
  const dir = project(t);
  const first = await digest.fingerprint(dir);
  const again = await digest.fingerprint(dir, first.manifest);
  assert.equal(digest.diff(first.manifest, again.manifest).count, 0);
  assert.equal(again.manifest['src/index.js'], first.manifest['src/index.js']); // el mismo objeto: no se ha releído
  fs.writeFileSync(path.join(dir, 'src', 'index.js'), 'cambiado\n');
  fs.writeFileSync(path.join(dir, 'src', 'nuevo.js'), 'nuevo\n');
  fs.rmSync(path.join(dir, 'README.md'));
  const changes = digest.diff(first.manifest, (await digest.fingerprint(dir, first.manifest)).manifest);
  assert.deepEqual(changes.modified, ['src/index.js']);
  assert.deepEqual(changes.added, ['src/nuevo.js']);
  assert.deepEqual(changes.removed, ['README.md']);
});

test('mirar un proyecto grande no congela la app: nada de lecturas que la paren, y unas pocas a la vez', async (t) => {
  const dir = tempDir(t);
  for (let i = 0; i < 120; i += 1) {
    const sub = path.join(dir, `m${i % 6}`);
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, `f${i}.js`), `import x from './x${i}';\n`);
  }
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"grande"}');
  fs.writeFileSync(path.join(dir, 'binario.js'), 'a\0b');
  // Las lecturas síncronas dentro del proyecto, apuntadas; y cuántas de las otras hay a la vez.
  const blocking = [];
  for (const name of ['lstatSync', 'statSync', 'readFileSync', 'readdirSync', 'openSync', 'existsSync']) {
    const original = fs[name];
    t.mock.method(fs, name, (file, ...rest) => {
      if (String(file).startsWith(dir)) blocking.push(`${name} ${file}`);
      return original(file, ...rest);
    });
  }
  let open = 0;
  let most = 0;
  const { lstat } = fs.promises;
  t.mock.method(fs.promises, 'lstat', async (...args) => {
    open += 1;
    most = Math.max(most, open);
    try { await new Promise((resolve) => { setTimeout(resolve, 2); }); return await lstat(...args); } finally { open -= 1; }
  });
  const print = await digest.fingerprint(dir);
  assert.equal(Object.keys(print.manifest).length, 122);
  assert.equal(Object.keys(print.manifest)[0], 'package.json'); // en el mismo orden: por interés
  assert.ok(most > 1 && most <= 8, `${most} a la vez`);
  const shown = await digest.material(dir);
  assert.ok(shown.used.includes('package.json') && shown.used.includes('m0/f0.js') && !shown.used.includes('binario.js'));
  assert.deepEqual(blocking, []);
});

test('arrancar una sesión y elegir carpetas tampoco esperan al disco parando la app', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'src', 'main', file), 'utf8');
  // Los canales con la interfaz: ipc.js y los de cada área (*-ipc.js).
  for (const file of fs.readdirSync(path.join(__dirname, '..', 'src', 'main')).filter((f) => /(^|-)ipc\.js$/.test(f))) assert.doesNotMatch(read(file), /statSync/, file);
  assert.doesNotMatch(read('launch.js'), /statSync/); // el arranque de las sesiones
});

test('lo que devuelve el modelo se comprueba: referencias rotas fuera y reglas solo con su archivo', () => {
  const map = validate(MAP, new Set(['src/index.js', 'src/db.js', 'package.json']));
  assert.deepEqual(map.bloques.map((b) => b.id), ['cliente', 'api', 'bd', 'pago']);
  assert.deepEqual(map.modulos.map((m) => m.id), ['http', 'guarda']); // sin el que no tiene bloque
  assert.equal(map.flechas.length, 3); // sin la que va a un bloque que no existe
  assert.deepEqual(map.modulos[0].reglas, ['Solo pedidos válidos']);
  assert.deepEqual(map.modulos[0].bucles, []); // cita un archivo que no se le enseñó
  assert.equal(map.reglas.length, 1);
  // La vuelta de una flecha se junta con la ida: una sola, de doble sentido.
  const both = validate({ ...MAP, flechas: [{ de: 'cliente', a: 'api', tipo: 'datos', texto: 'pide' }, { de: 'api', a: 'cliente', tipo: 'datos', texto: 'responde' }] });
  assert.deepEqual(both.flechas, [{ de: 'cliente', a: 'api', tipo: 'datos', texto: 'pide', doble: true }]);
  assert.equal(validate({ bloques: [{ id: 'a', tipo: 'nucleo' }] }), null); // con un solo bloque no hay mapa
  assert.equal(validate(null), null);
  const secret = validate({ ...MAP, resumen: `usa ${fakeKey()}` });
  assert.ok(!secret.resumen.includes(fakeKey()));
  const long = validate({ ...MAP, resumen: 'palabra '.repeat(60) });
  assert.ok(long.resumen.length <= 160);
});

test('el mapa se dibuja sin bloques montados y con cada flecha y tarjeta en su sitio', async () => {
  const { layoutMap, wrap } = await loadLayout();
  const big = {
    ...MAP,
    bloques: [...MAP.bloques, { id: 'web', nombre: 'Web', tipo: 'interfaz', resumen: 'La tienda' }, { id: 'cola', nombre: 'Cola', tipo: 'proceso', resumen: 'Tareas' }, { id: 'mail', nombre: 'Correo', tipo: 'externo', resumen: 'Envía' }],
    modulos: [...MAP.modulos.slice(0, 2), ...[1, 2, 3, 4, 5].map((n) => ({ id: `w${n}`, bloque: 'web', nombre: `Pantalla ${n}`, sub: 'web' }))],
    flechas: [...MAP.flechas.slice(0, 3), { de: 'cliente', a: 'bd', tipo: 'datos', texto: 'lejos' }, { de: 'cola', a: 'bd', tipo: 'bucle', texto: '↻ cada 5 min' }, { de: 'web', a: 'mail', tipo: 'datos', texto: 'avisa' }, { de: 'cliente', a: 'web', tipo: 'datos', texto: 'usa' }],
  };
  const L = layoutMap(validate(big));
  const boxes = [...L.blocks, ...L.ext];
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
      assert.ok(apart, `«${a.id}» y «${b.id}» se montan`);
    }
  }
  for (const c of L.cards) {
    const b = L.blocks.find((x) => x.id === c.bloque);
    assert.ok(c.x >= b.x && c.y >= b.y && c.x + c.w <= b.x + b.w && c.y + c.h <= b.y + b.h, `la tarjeta «${c.id}» se sale de su bloque`);
  }
  assert.equal(L.blocks.find((b) => b.id === 'web').cols, 2); // cinco piezas: dos columnas
  assert.equal(L.arrows.length, 7);
  for (const a of L.arrows) {
    assert.match(a.d, /^M[\d.-]+ [\d.-]+/);
    assert.ok(a.at[0] >= 0 && a.at[0] <= L.W && a.at[1] >= 0 && a.at[1] <= L.H, `la etiqueta «${a.text}» se sale del lienzo`);
  }
  for (const e of L.ext) assert.ok(e.y + e.h < L.band, 'los servicios de internet van en su banda');
  assert.deepEqual(wrap('una frase bastante larga que no cabe en un renglón', 14, 2), ['una frase', 'bastante larga…']);
  // Las flechas que van por debajo: sus tramos verticales, bien separados para seguirlas.
  const under = layoutMap(validate({ ...big, flechas: [...big.flechas, { de: 'web', a: 'bd', tipo: 'datos', texto: 'lejos 2' }] }));
  const verticals = under.arrows.map((a) => /^M[\d.]+ [\d.]+H([\d.]+)V[\d.]+H([\d.]+)V/.exec(a.d)).filter(Boolean).flatMap((m) => [Number(m[1]), Number(m[2])]);
  assert.ok(verticals.length >= 4, 'hacen falta dos flechas por debajo');
  for (let i = 0; i < verticals.length; i += 1) {
    for (let j = i + 1; j < verticals.length; j += 1) {
      const gap = Math.abs(verticals[i] - verticals[j]);
      assert.ok(gap >= 20 || gap > 150, `dos tramos verticales a ${gap.toFixed(0)} unidades`);
    }
  }
  // Las conexiones internas van cada una por su carril del pasillo, dentro de su bloque.
  const inside = validate({
    ...big,
    internas: [
      { de: 'w1', a: 'w4', tipo: 'datos' }, { de: 'w2', a: 'w5', tipo: 'datos' }, { de: 'w3', a: 'w1', tipo: 'bucle' },
      { de: 'w1', a: 'w3', tipo: 'datos' }, { de: 'w2', a: 'w4', tipo: 'datos' }, { de: 'w1', a: 'w5', tipo: 'datos' },
    ],
  });
  const L2 = layoutMap(inside);
  const web = L2.blocks.find((b) => b.id === 'web');
  const lanes = L2.inner.filter((a) => a.bloque === 'web').map((a) => /H([\d.]+)V/.exec(a.d)).filter(Boolean).map((m) => Number(m[1]));
  assert.ok(lanes.length >= 3);
  assert.equal(new Set(lanes).size, lanes.length, 'dos conexiones comparten carril');
  for (const x of lanes) assert.ok(x > web.x && x < web.x + web.w, 'un carril se sale del bloque');
  const cardsWeb = L2.cards.filter((c) => c.bloque === 'web');
  for (const x of lanes) assert.ok(!cardsWeb.some((c) => x > c.x && x < c.x + c.w), 'un carril pasa por encima de una pieza');
  // Y sus tramos horizontales nunca van a la misma altura que los de otra conexión.
  const heights = L2.inner.filter((a) => a.bloque === 'web').map((a) => /^M[\d.]+ ([\d.]+)H[\d.]+V([\d.]+)H/.exec(a.d)).filter(Boolean);
  const seenY = new Map();
  heights.forEach((m, i) => {
    for (const y of new Set([m[1], m[2]].map(Number))) {
      assert.ok(!seenY.has(y) || seenY.get(y) === i, `dos conexiones a la misma altura (${y})`);
      seenY.set(y, i);
    }
  });
});

test('«Empieza aquí», «datos sensibles» y las reglas del bloque tienen su fila: no pisan nada', async () => {
  const { layoutMap } = await loadLayout();
  const sources = new Set(['src/index.js', 'src/db.js']);
  const map = validate({
    ...MAP,
    bloques: MAP.bloques.map((b) => (b.id === 'cliente' || b.id === 'api' ? { ...b, inicio: true } : b.id === 'pago' ? { ...b, inicio: true } : b)),
    modulos: [
      { ...MAP.modulos[0], notas: [{ texto: '🛡 Guarda nombre y dirección', fuente: 'src/index.js' }, { texto: '⇢ Responde sin esperar', fuente: 'src/index.js' }] },
      MAP.modulos[1],
      { id: 'cola', bloque: 'api', nombre: 'Cola', sub: 'src/db.js', detalle: ['Envía correos'], archivos: ['src/db.js'], notas: [{ texto: 'sin signo', fuente: 'src/db.js' }] },
    ],
    flechas: [...MAP.flechas.slice(0, 3), { de: 'bd', a: 'cliente', tipo: 'fondo', texto: '⇢ avisa luego' }],
    reglas: [{ bloque: 'api', texto: '✕ Solo desde la red local', fuente: 'src/index.js' }, { bloque: 'cliente', texto: '🔑 Con su cuenta', fuente: 'src/index.js' }],
  }, sources);
  // Solo bloques propios llevan «inicio»; las notas sin 🛡 o ⇢ no entran.
  assert.deepEqual(map.bloques.filter((b) => b.inicio).map((b) => b.id), ['cliente', 'api']);
  assert.deepEqual(map.modulos.find((m) => m.id === 'cola').notas, []);
  assert.equal(map.flechas.find((f) => f.de === 'bd').tipo, 'fondo');
  const L = layoutMap(map);
  const overlap = (a, b) => !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
  const api = L.blocks.find((b) => b.id === 'api');
  const cliente = L.blocks.find((b) => b.id === 'cliente');
  assert.ok(api.sensible && !cliente.sensible);
  assert.deepEqual(L.badges.map((g) => `${g.kind}:${g.bloque}`).sort(), ['inicio:api', 'inicio:cliente', 'sensible:api']);
  // Una etiqueta de regla de dos renglones mide 46 de alto (chip): con su centro y esa altura.
  const pillBox = (p) => ({ x: p.at[0] - 75, y: p.at[1] - 23, w: 150, h: 46 });
  for (const b of L.blocks) {
    const mine = [...L.badges.filter((g) => g.bloque === b.id), ...L.pills.filter((p) => p.bloque === b.id).map(pillBox)];
    const cards = L.cards.filter((c) => c.bloque === b.id);
    for (const g of mine) {
      assert.ok(g.x >= b.x && g.y >= b.y && g.x + g.w <= b.x + b.w && g.y + g.h <= b.y + b.h, `algo de «${b.id}» se sale del bloque`);
      for (const c of cards) assert.ok(!overlap(g, c), `en «${b.id}», una insignia o regla pisa la pieza «${c.id}»`);
    }
    for (let i = 0; i < mine.length; i += 1) for (let j = i + 1; j < mine.length; j += 1) assert.ok(!overlap(mine[i], mine[j]), `en «${b.id}», dos cosas del bloque se montan`);
    // El hueco del resumen no toca ni «Empieza aquí» ni lo del pie.
    for (const g of mine) assert.ok(g.y + g.h <= b.body[0] || g.y >= b.body[1], `en «${b.id}», el resumen pisaría una insignia o regla`);
    assert.ok(b.body[1] - b.body[0] >= 60, `en «${b.id}», no queda sitio para el resumen`);
  }
});

// Si Codex se puede usar y lo que enseña su indicador mientras hace un mapa.
const working = [];
const codexIs = (usable) => ({
  usable: () => usable,
  during: async (job, task) => { working.push(`+ ${job.kind} ${job.icon} ${job.name}`); try { return await task(); } finally { working.push(`- ${job.name}`); } },
});

test('si la interfaz se cae con mapas abiertos, dejan de actualizarse solos', async (t) => {
  const dir = project(t);
  const data = tempDir(t);
  let asked = 0;
  const codex = { chatgptLogin: async () => true, askCodex: async () => { asked += 1; return { ok: true, text: JSON.stringify(MAP) }; } };
  const wf = createWorkflow({ codexState: codexIs(true), codex, model: 'm', findClaude: () => null, workDir: () => path.join(data, 'v'), dir: () => path.join(data, 'm') });
  wf.open(dir, 't1');
  wf.open(dir, 't2');
  assert.ok(await until(() => wf.get(dir).status === 'ready'));
  assert.ok(wf.get(dir).next > 0); // hay otra comprobación programada
  wf.closeAll();
  assert.equal(wf.get(dir).next, 0);
  fs.writeFileSync(path.join(dir, 'src', 'index.js'), 'cambio\n');
  await wait(200);
  assert.equal(asked, 1);
  wf.open(dir, 't1'); // y al volver a abrirlo, sigue como siempre
  assert.ok(await until(() => asked === 2));
  wf.stop();
  working.length = 0;
});

test('el mapa se hace al abrir, se guarda, y solo se rehace si el proyecto cambia con la ventana abierta', async (t) => {
  const dir = project(t);
  const data = tempDir(t);
  const asked = [];
  const sent = [];
  const codex = {
    chatgptLogin: async () => true,
    askCodex: async ({ prompt, effort }) => { asked.push({ prompt, effort }); return { ok: true, text: JSON.stringify(MAP) }; },
  };
  const make = (extra = {}) => createWorkflow({
    codexState: codexIs(true), codex, model: 'modelo', findClaude: () => null,
    workDir: () => path.join(data, 'vacia'), dir: () => path.join(data, 'mapas'), send: (ch, snap) => sent.push(snap), ...extra,
  });
  const wf = make();
  const first = wf.open(dir, 't1');
  assert.equal(first.status, 'working');
  assert.ok(await until(() => wf.get(dir).status === 'ready'));
  assert.equal(asked.length, 1);
  assert.equal(asked[0].effort, 'medium');
  assert.deepEqual(working.splice(0), [`+ map map ${path.basename(dir)}`, `- ${path.basename(dir)}`]); // el indicador de Codex lo enseña
  assert.match(asked[0].prompt, /Dibuja el mapa/);
  assert.ok(!asked[0].prompt.includes(fakeKey()));
  assert.equal(wf.get(dir).map.bloques.length, 4);
  assert.ok(fs.readdirSync(path.join(data, 'mapas')).some((f) => f.endsWith('.json')));
  // Sin cambios, los ciclos no preguntan nada.
  await wait(200);
  assert.equal(asked.length, 1);
  // Un cambio: se rehace con el mapa actual (y con razonamiento medio, como todo).
  fs.writeFileSync(path.join(dir, 'src', 'index.js'), "const cola = require('./cola');\n");
  assert.ok(await until(() => asked.length === 2));
  assert.equal(asked[1].effort, 'medium');
  assert.match(asked[1].prompt, /Este es el mapa actual/);
  assert.match(asked[1].prompt, /src\/index\.js/);
  // Cerrada la ventana, no se rehace aunque cambie.
  wf.close(dir);
  fs.writeFileSync(path.join(dir, 'src', 'db.js'), 'otro\n');
  await wait(250);
  assert.equal(asked.length, 2);
  wf.stop();
  // Otra vez la app: el mapa guardado se enseña al momento.
  const again = make();
  const snap = again.open(dir, 't1');
  assert.equal(snap.status, 'ready');
  assert.equal(snap.map.bloques.length, 4);
  again.stop();
  // Un mapa hecho con una versión anterior de la guía (p. ej. sin stack) se completa al abrirlo,
  // con el modelo rápido y sin rehacerlo desde cero. Retocar el texto de la guía no cuenta: solo
  // el número de versión.
  const file = fs.readdirSync(path.join(data, 'mapas')).find((f) => f.endsWith('.json'));
  const saved = JSON.parse(fs.readFileSync(path.join(data, 'mapas', file), 'utf8'));
  assert.equal(saved.guideVersion, GUIDE.number);
  fs.writeFileSync(path.join(data, 'mapas', file), JSON.stringify({ ...saved, guideVersion: 1 }));
  const before = asked.length;
  const third = make();
  third.open(dir, 't1');
  assert.ok(await until(() => asked.length === before + 1));
  assert.equal(asked[before].effort, 'medium');
  assert.match(asked[before].prompt, /Se hizo con la versión 1 de la guía/);
  assert.match(asked[before].prompt, /=== package\.json ===/); // los manifiestos, para sacar el stack
  assert.ok(await until(() => third.get(dir).status === 'ready' && !third.get(dir).oldGuide));
  third.stop();
});

test('al actualizar se conservan las reglas y bucles ya comprobados; uno nuevo sin archivo, no', () => {
  const prev = validate(MAP, new Set(['src/index.js']));
  assert.deepEqual(prev.modulos[0].reglas, ['Solo pedidos válidos']);
  const echoed = { ...MAP, modulos: [{ ...MAP.modulos[0], reglas: ['Solo pedidos válidos', 'Inventada sin archivo'] }] };
  const again = validate(echoed, new Set(['src/db.js']), prev);
  assert.deepEqual(again.modulos[0].reglas, ['Solo pedidos válidos']);
});

test('lo que pide una credencial va con llave (🔑) y tipo «credencial»; lo que bloquea, con ✕', () => {
  const map = validate({
    ...MAP,
    flechas: [
      { de: 'cliente', a: 'api', tipo: 'datos', texto: 'pide' },
      { de: 'api', a: 'pago', tipo: 'credencial', texto: '🔑 con token' },
      { de: 'api', a: 'bd', tipo: 'regla', texto: '🔑 con usuario y clave' }, // el texto manda
      { de: 'bd', a: 'api', tipo: 'credencial', texto: '✕ solo lectura' },
    ],
  });
  assert.deepEqual(map.flechas.map((a) => a.tipo), ['datos', 'credencial', 'credencial', 'regla']);
  // Un mapa de la guía anterior, al actualizarlo: la regla que pasa de «✕» a «🔑» se conserva,
  // aunque vuelva sin su archivo; y también la del bloque.
  const prev = validate({ ...MAP, modulos: [{ ...MAP.modulos[0], reglas: [{ texto: '✕ Requiere sesión', fuente: 'src/index.js' }] }], reglas: [{ bloque: 'api', texto: '✕ Requiere token', fuente: 'src/index.js' }] }, new Set(['src/index.js']));
  const echoed = { ...MAP, modulos: [{ ...MAP.modulos[0], reglas: ['🔑 Requiere sesión'] }], reglas: [{ bloque: 'api', texto: '🔑 Requiere token' }] };
  const again = validate(echoed, new Set(['src/db.js']), prev);
  assert.deepEqual(again.modulos[0].reglas, ['🔑 Requiere sesión']);
  assert.deepEqual(again.reglas, [{ bloque: 'api', texto: '🔑 Requiere token' }]);
});

test('el mapa solo se pide al abrirlo, de uno en uno; con la ventana cerrada no se gasta nada', async (t) => {
  const one = project(t);
  const two = project(t);
  const data = tempDir(t);
  const asked = [];
  let running = 0;
  let most = 0;
  const codex = {
    chatgptLogin: async () => true,
    askCodex: async ({ effort }) => {
      running += 1;
      most = Math.max(most, running);
      asked.push(effort);
      await wait(80);
      running -= 1;
      return { ok: true, text: JSON.stringify({ ...MAP, stack: [{ nombre: 'Node.js', version: '22', para: 'el servidor' }] }) };
    },
  };
  // Cuántas comprobaciones hay en marcha.
  let checking = 0;
  const { fingerprint } = digest;
  t.mock.method(digest, 'fingerprint', async (...args) => { checking += 1; try { return await fingerprint(...args); } finally { checking -= 1; } });
  const wf = createWorkflow({ codexState: codexIs(true), codex, model: 'm', findClaude: () => null, workDir: () => path.join(data, 'v'), dir: () => path.join(data, 'mapas') });
  t.after(() => wf.stop());
  assert.equal(wf.enter, undefined, 'entrar en un proyecto ya no prepara el mapa');
  wf.open(one, 't1');
  wf.open(two, 't2'); // otro proyecto: espera su turno
  assert.ok(await until(() => wf.get(one)?.status === 'ready' && wf.get(two)?.status === 'ready'));
  assert.deepEqual(asked, ['medium', 'medium']);
  assert.equal(most, 1, 'nunca dos mapas a la vez');
  assert.deepEqual(wf.get(one).map.stack, [{ nombre: 'Node.js', version: '22', para: 'el servidor' }]);
  // Cerrada la ventana, el proyecto cambia: no se pide nada hasta volver a abrirla.
  wf.close(one);
  wf.close(two);
  assert.ok(await until(() => checking === 0)); // una que ya estuviera en marcha al cerrar termina (no hay cambios)
  await wait(20);
  fs.writeFileSync(path.join(one, 'src', 'index.js'), 'cambio\n');
  await wait(220);
  assert.equal(asked.length, 2);
  wf.open(one, 't1');
  assert.ok(await until(() => asked.length === 3));
  assert.equal(asked[2], 'medium');
  await quiet(wf);
});

test('una carpeta sin nada que enseñar no gasta: no se le pide el mapa al modelo', async (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'datos.csv'), 'a;b\n1;2\n');
  const data = tempDir(t);
  let asked = 0;
  const logs = [];
  const codex = { chatgptLogin: async () => true, askCodex: async () => { asked += 1; return { ok: true, text: JSON.stringify(MAP) }; } };
  const wf = createWorkflow({ codexState: codexIs(true), codex, model: 'm', findClaude: () => null, workDir: () => path.join(data, 'v'), dir: () => path.join(data, 'mapas'), log: (x) => logs.push(x) });
  t.after(() => wf.stop());
  wf.open(dir, 't1');
  assert.ok(await until(() => wf.get(dir).status === 'error'));
  assert.match(wf.get(dir).error, /todavía no hay nada que dibujar/);
  assert.equal(asked, 0);
  assert.ok(logs.some((l) => /no se pide el mapa/.test(l)));
  // En cuanto hay código, se dibuja.
  fs.writeFileSync(path.join(dir, 'index.js'), "require('http').createServer(() => {}).listen(8080);\n");
  assert.ok(await until(() => wf.get(dir).status === 'ready'));
  assert.equal(asked, 1);
  await quiet(wf);
});

test('un mapa que el modelo no supo devolver no se vuelve a pedir hasta que el proyecto cambie o se pulse «Rehacer»', async (t) => {
  const dir = project(t);
  const data = tempDir(t);
  let asked = 0;
  let good = false;
  const codex = { chatgptLogin: async () => true, askCodex: async () => { asked += 1; return { ok: true, text: good ? JSON.stringify(MAP) : 'No puedo hacerlo.' }; } };
  const make = () => createWorkflow({ codexState: codexIs(true), codex, model: 'm', findClaude: () => null, workDir: () => path.join(data, 'v'), dir: () => path.join(data, 'mapas') });
  const first = make();
  first.open(dir, 't1');
  assert.ok(await until(() => first.get(dir).status === 'error'));
  assert.equal(asked, 1);
  await wait(220); // con la ventana abierta pasan varias comprobaciones: no se repite
  assert.equal(asked, 1);
  first.stop();
  // Otro día (otra vez la app): al abrirlo se dice lo que pasó, sin pedirlo otra vez.
  const second = make();
  t.after(() => second.stop());
  second.open(dir, 't1');
  assert.ok(await until(() => second.get(dir).status === 'error' && second.get(dir).checkedAt > 0));
  assert.match(second.get(dir).error, /no tiene un mapa que se pueda dibujar/);
  assert.equal(asked, 1);
  // «Rehacer» lo intenta aunque no haya cambiado nada.
  await second.redo(dir);
  assert.ok(await until(() => asked === 2 && second.get(dir).status === 'error'));
  // Y al cambiar el proyecto, también.
  good = true;
  fs.writeFileSync(path.join(dir, 'src', 'index.js'), 'cambio\n');
  assert.ok(await until(() => second.get(dir).status === 'ready'));
  assert.equal(asked, 3);
  await quiet(second);
});

test('si el modelo no contesta (un fallo pasajero), al volver a abrir el mapa se intenta otra vez', async (t) => {
  const dir = project(t);
  const data = tempDir(t);
  let asked = 0;
  const codex = { chatgptLogin: async () => true, askCodex: async () => { asked += 1; return asked === 1 ? { ok: false, failure: 'Codex no ha contestado.' } : { ok: true, text: JSON.stringify(MAP) }; } };
  const make = () => createWorkflow({ codexState: codexIs(true), codex, model: 'm', findClaude: () => null, workDir: () => path.join(data, 'v'), dir: () => path.join(data, 'mapas') });
  const first = make();
  first.open(dir, 't1');
  assert.ok(await until(() => first.get(dir).status === 'error'));
  first.stop();
  const second = make();
  t.after(() => second.stop());
  second.open(dir, 't1');
  assert.ok(await until(() => second.get(dir).status === 'ready'));
  assert.equal(asked, 2);
  await quiet(second);
});

test('sin Codex y con el plan al 80 %, al pulsar «Workflow» el primer mapa se intenta igual', async (t) => {
  const dir = project(t);
  const data = tempDir(t);
  const wf = createWorkflow({ codexState: codexIs(false), codex: {}, model: 'm', findClaude: () => null, workDir: () => path.join(data, 'v'), dir: () => path.join(data, 'mapas'), planBusy: () => true });
  t.after(() => wf.stop());
  wf.open(dir, 't1'); // el usuario lo pide: se intenta (aquí sin Claude Code, así que falla)
  assert.ok(await until(() => wf.get(dir).status === 'error'));
  assert.match(wf.get(dir).error, /Claude Code/);
  await quiet(wf);
});

test('sin Codex y con el plan de Claude al 80 %, el mapa no se rehace solo', async (t) => {
  const dir = project(t);
  const data = tempDir(t);
  const codex = { chatgptLogin: async () => true, askCodex: async () => ({ ok: true, text: JSON.stringify(MAP) }) };
  const opts = { codex, model: 'm', findClaude: () => null, workDir: () => path.join(data, 'v'), dir: () => path.join(data, 'mapas') };
  const withCodex = createWorkflow({ ...opts, codexState: codexIs(true) });
  withCodex.open(dir, 't1');
  assert.ok(await until(() => withCodex.get(dir).status === 'ready'));
  withCodex.stop();
  const noCodex = createWorkflow({ ...opts, codexState: codexIs(false), planBusy: () => true });
  noCodex.open(dir, 't1');
  fs.writeFileSync(path.join(dir, 'src', 'index.js'), 'cambio\n');
  assert.ok(await until(() => noCodex.get(dir).paused));
  assert.equal(noCodex.get(dir).status, 'ready'); // conserva el mapa anterior, sin errores
  assert.ok(noCodex.get(dir).pending >= 1);
  noCodex.stop();
});

test('un archivo de código vaciado no se da por dibujado sin pedirlo; lo que ni se dibuja ni nombra el mapa (unas notas) sí', async (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'main.py'), 'import http\nprint("hola")\n');
  fs.writeFileSync(path.join(dir, 'notas.txt'), 'pendiente: nada\n');
  const data = tempDir(t);
  const asked = [];
  const codex = { chatgptLogin: async () => true, askCodex: async ({ effort }) => { asked.push(effort); return { ok: true, text: JSON.stringify(MAP) }; } };
  const wf = createWorkflow({ codexState: codexIs(true), codex, model: 'm', findClaude: () => null, workDir: () => path.join(data, 'v'), dir: () => path.join(data, 'mapas') });
  t.after(() => wf.stop());
  wf.open(dir, 't1');
  assert.ok(await until(() => wf.get(dir).status === 'ready'));
  assert.deepEqual(asked, ['medium']);
  // Solo cambian las notas (están en la huella, pero ni se dibujan ni las nombra el mapa): no se gasta.
  fs.writeFileSync(path.join(dir, 'notas.txt'), 'pendiente: repasar\notra línea\n');
  fs.writeFileSync(path.join(dir, 'mas-notas.txt'), 'x\n');
  await wait(260);
  assert.deepEqual(asked, ['medium']);
  assert.equal(wf.get(dir).pending, 0);
  // Se vacía el único archivo de código: no se enseña nada, pero el mapa ya no vale; se pide.
  fs.writeFileSync(path.join(dir, 'main.py'), '');
  assert.ok(await until(() => asked.length === 2));
  assert.equal(asked[1], 'medium');
  await quiet(wf);
});

test('si desaparece un archivo que el mapa nombra, aunque no sea código, el mapa se rehace', async (t) => {
  const dir = project(t);
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'settings.json'), '{"puerto":8080}\n');
  const data = tempDir(t);
  let asked = 0;
  const withConfig = { ...MAP, modulos: [{ ...MAP.modulos[0], archivos: ['src/index.js', 'config/settings.json'] }, ...MAP.modulos.slice(1)] };
  const codex = { chatgptLogin: async () => true, askCodex: async () => { asked += 1; return { ok: true, text: JSON.stringify(asked === 1 ? MAP : withConfig) }; } };
  const wf = createWorkflow({ codexState: codexIs(true), codex, model: 'm', findClaude: () => null, workDir: () => path.join(data, 'v'), dir: () => path.join(data, 'mapas') });
  t.after(() => wf.stop());
  wf.open(dir, 't1');
  assert.ok(await until(() => wf.get(dir).status === 'ready'));
  // Al actualizarlo, el modelo apunta el archivo de configuración en una pieza.
  fs.writeFileSync(path.join(dir, 'src', 'index.js'), "require('../config/settings.json');\n");
  assert.ok(await until(() => asked === 2 && wf.get(dir).status === 'ready' && JSON.stringify(wf.get(dir).map).includes('config/settings.json')));
  await wait(200);
  assert.equal(asked, 2);
  // Se borra: el mapa enseñaría un archivo que ya no existe.
  fs.rmSync(path.join(dir, 'config', 'settings.json'));
  assert.ok(await until(() => asked === 3));
  await quiet(wf);
});

test('si se borra lo último que se dibujaba, no se gasta: se conserva el mapa y se dice', async (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'main.py'), 'import http\nprint("hola")\n');
  fs.writeFileSync(path.join(dir, 'notas.txt'), 'x\n');
  const data = tempDir(t);
  let asked = 0;
  const codex = { chatgptLogin: async () => true, askCodex: async () => { asked += 1; return { ok: true, text: JSON.stringify(MAP) }; } };
  const wf = createWorkflow({ codexState: codexIs(true), codex, model: 'm', findClaude: () => null, workDir: () => path.join(data, 'v'), dir: () => path.join(data, 'mapas') });
  t.after(() => wf.stop());
  wf.open(dir, 't1');
  assert.ok(await until(() => wf.get(dir).status === 'ready'));
  fs.rmSync(path.join(dir, 'main.py'));
  assert.ok(await until(() => /ya no hay nada que dibujar/.test(wf.get(dir).error)));
  await wait(200);
  assert.equal(asked, 1);
  assert.equal(wf.get(dir).status, 'ready');
  assert.equal(wf.get(dir).map.bloques.length, 4, 'el mapa anterior sigue ahí');
  await quiet(wf);
});

test('un fallo apuntado con otra versión de la guía no vale: con la guía nueva se intenta', async (t) => {
  const dir = project(t);
  const data = tempDir(t);
  let asked = 0;
  let good = false;
  const codex = { chatgptLogin: async () => true, askCodex: async () => { asked += 1; return { ok: true, text: good ? JSON.stringify(MAP) : 'No puedo.' }; } };
  const make = () => createWorkflow({ codexState: codexIs(true), codex, model: 'm', findClaude: () => null, workDir: () => path.join(data, 'v'), dir: () => path.join(data, 'mapas') });
  const first = make();
  first.open(dir, 't1');
  assert.ok(await until(() => first.get(dir).status === 'error'));
  first.stop();
  const file = path.join(data, 'mapas', fs.readdirSync(path.join(data, 'mapas')).find((f) => f.endsWith('.json')));
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.failed.guide, GUIDE.number);
  fs.writeFileSync(file, JSON.stringify({ ...saved, failed: { ...saved.failed, guide: GUIDE.number - 1 } }));
  good = true;
  const second = make();
  t.after(() => second.stop());
  second.open(dir, 't1');
  assert.ok(await until(() => second.get(dir).status === 'ready'));
  assert.equal(asked, 2);
  await quiet(second);
});

test('un mapa en cola no se pide si su ventana se cierra antes de que le toque', async (t) => {
  const one = project(t);
  const two = project(t);
  const data = tempDir(t);
  let asked = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const codex = { chatgptLogin: async () => true, askCodex: async () => { asked += 1; await gate; return { ok: true, text: JSON.stringify(MAP) }; } };
  const wf = createWorkflow({ codexState: codexIs(true), codex, model: 'm', findClaude: () => null, workDir: () => path.join(data, 'v'), dir: () => path.join(data, 'mapas') });
  t.after(() => wf.stop());
  wf.open(one, 't1');
  assert.ok(await until(() => asked === 1));
  wf.open(two, 't2');
  assert.ok(await until(() => wf.get(two).waiting));
  wf.close(two); // se cierra estando en cola
  assert.equal(wf.get(two).waiting, false);
  release();
  assert.ok(await until(() => wf.get(one).status === 'ready'));
  await wait(200);
  assert.equal(asked, 1, 'el de la ventana cerrada no se ha pedido');
  await quiet(wf);
});

test('«Rehacer» olvida también en disco el fallo anterior: si ahora falla por otra cosa, al reabrir la app se intenta', async (t) => {
  const dir = project(t);
  const data = tempDir(t);
  let asked = 0;
  let mode = 'bad';
  const codex = { chatgptLogin: async () => true, askCodex: async () => { asked += 1; return mode === 'bad' ? { ok: true, text: 'No puedo.' } : mode === 'down' ? { ok: false, failure: 'Codex no ha contestado.' } : { ok: true, text: JSON.stringify(MAP) }; } };
  const make = () => createWorkflow({ codexState: codexIs(true), codex, model: 'm', findClaude: () => null, workDir: () => path.join(data, 'v'), dir: () => path.join(data, 'mapas') });
  const first = make();
  first.open(dir, 't1');
  assert.ok(await until(() => first.get(dir).status === 'error'));
  mode = 'down';
  await first.redo(dir);
  assert.ok(await until(() => asked === 2 && /no ha contestado/.test(first.get(dir).error)));
  first.stop();
  mode = 'ok';
  const second = make();
  t.after(() => second.stop());
  second.open(dir, 't1');
  assert.ok(await until(() => second.get(dir).status === 'ready'));
  assert.equal(asked, 3);
  await quiet(second);
});

test('el mapa usa el modelo de Codex de ahora, y lo dice', async (t) => {
  const dir = project(t);
  const data = tempDir(t);
  let now = 'gpt-6.3-sol';
  const asked = [];
  const logs = [];
  const codex = { chatgptLogin: async () => true, askCodex: async (o) => { asked.push(o.model); return { ok: true, text: JSON.stringify(MAP) }; } };
  const wf = createWorkflow({ codexState: codexIs(true), codex, model: () => now, findClaude: () => null, workDir: () => path.join(data, 'v'), dir: () => path.join(data, 'mapas'), log: (x) => logs.push(x) });
  wf.open(dir, 't1');
  assert.ok(await until(() => wf.get(dir).status === 'ready'));
  assert.deepEqual(asked, ['gpt-6.3-sol']);
  assert.match(logs.join('\n'), /Codex \(gpt-6\.3-sol, razonamiento medio\)/);
  now = 'gpt-7-sol'; // sale uno nuevo: el siguiente mapa ya va con él
  wf.redo(dir);
  assert.ok(await until(() => asked.length === 2 && wf.get(dir).status === 'ready'));
  assert.equal(asked[1], 'gpt-7-sol');
  await quiet(wf);
});

test('si la cuenta no tiene ese modelo, el mapa se pide con el que tenga Codex y con el razonamiento de siempre', async (t) => {
  const dir = project(t);
  const data = tempDir(t);
  const asked = [];
  const codex = {
    chatgptLogin: async () => true,
    askCodex: async (o) => { asked.push([o.model, o.effort]); return o.model ? { ok: false, failure: 'The model gpt-9-sol does not exist' } : { ok: true, text: JSON.stringify(MAP) }; },
  };
  const wf = createWorkflow({ codexState: codexIs(true), codex, model: () => 'gpt-9-sol', findClaude: () => null, workDir: () => path.join(data, 'v'), dir: () => path.join(data, 'mapas') });
  wf.open(dir, 't1');
  assert.ok(await until(() => wf.get(dir).status === 'ready'));
  assert.deepEqual(asked, [['gpt-9-sol', 'medium'], [null, 'medium']]);
  await quiet(wf);
});

test('el mapa pide a Codex un esfuerzo que su modelo admita, y lo dice', async (t) => {
  const dir = project(t);
  const data = tempDir(t);
  const asked = [];
  const logs = [];
  const codex = { chatgptLogin: async () => true, askCodex: async (o) => { asked.push([o.model, o.effort]); return { ok: true, text: JSON.stringify(MAP) }; } };
  const wf = createWorkflow({ codexState: codexIs(true), codex, model: () => 'gpt-7-luna', fitEffort: (_m, effort) => (effort === 'medium' ? 'low' : effort), findClaude: () => null, workDir: () => path.join(data, 'v'), dir: () => path.join(data, 'mapas'), log: (x) => logs.push(x) });
  wf.open(dir, 't1');
  assert.ok(await until(() => wf.get(dir).status === 'ready'));
  assert.deepEqual(asked, [['gpt-7-luna', 'low']]);
  assert.match(logs.join('\n'), /Codex \(gpt-7-luna, razonamiento bajo\)/);
  await quiet(wf);
});
