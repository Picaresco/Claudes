// El medidor estructural (src/main/structure.js): líneas repetidas, archivos y funciones largas,
// anidamiento profundo y una nota, sin modelo; y cuándo una versión está mejor ordenada que otra.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { measureTexts, measureRepo, compareStructure, significant, nested, longFunctions, LONG_FILE, LONG_FUNCTION, DEEP } = require('../src/main/structure');
const { runGit } = require('../src/main/git');
const { tempDir } = require('./helpers');

const block = (tag) => Array.from({ length: 6 }, (_, i) => `const v${i} = calcula('${tag}', ${i});`).join('\n');
const fn = (name, body) => `function ${name}() {\n${Array.from({ length: body }, (_, i) => `  hace(${i});`).join('\n')}\n}`;

test('solo cuentan las líneas con contenido: ni vacías, ni llaves, ni comentarios, ni importar', () => {
  const text = "import x from 'y';\nconst a = require('b');\n\n// comentario\n}\n  );\nhaz(1);\n# python\nreturn 2;";
  assert.deepEqual(significant(text).map((l) => l.key), ['haz(1);', 'return 2;']);
});

test('líneas repetidas: un bloque de 6 líneas en dos sitios, sí; de 5, no', () => {
  const six = measureTexts([{ name: 'a.js', text: `${block('x')}\nuno();` }, { name: 'b.js', text: `dos();\n${block('x')}` }]);
  assert.equal(six.repetidas, 12);
  const five = block('x').split('\n').slice(0, 5).join('\n');
  assert.equal(measureTexts([{ name: 'a.js', text: five }, { name: 'b.js', text: five }]).repetidas, 0);
  assert.equal(measureTexts([{ name: 'a.js', text: `${block('x')}\notra();\n${block('x')}` }]).repetidas, 12); // en el mismo archivo
  assert.equal(measureTexts([{ name: 'a.js', text: block('x') }, { name: 'b.js', text: block('y') }]).repetidas, 0);
});

test('archivos y funciones largas, contando solo las líneas propias de cada función', () => {
  const long = Array.from({ length: LONG_FILE + 100 }, (_, i) => `x${i}();`).join('\n');
  const m = measureTexts([{ name: 'a.js', text: long }]);
  assert.deepEqual([m.archivos, m.largos], [100, 1]);
  assert.equal(longFunctions('a.js', fn('larga', LONG_FUNCTION + 20)), 20);
  assert.equal(longFunctions('a.js', fn('corta', LONG_FUNCTION)), 0);
  // Con la llave en la línea siguiente cuenta igual (no basta moverla para «mejorar» la nota).
  assert.equal(longFunctions('a.js', fn('larga', LONG_FUNCTION + 20).replace('() {\n', '()\n{\n')), 20);
  assert.equal(longFunctions('a.cs', `public int Suma(int a, int b)\n{\n${'  x();\n'.repeat(LONG_FUNCTION + 7)}}`), 7);
  assert.equal(longFunctions('a.js', `if (a)\n{\n${'  x();\n'.repeat(200)}}`), 0); // un if, tampoco así
  // Una «fábrica» que solo agrupa funciones cortas no es larga.
  const factory = `function crea() {\n${[1, 2, 3, 4].map((i) => fn(`f${i}`, 30)).join('\n')}\n  return {};\n}`;
  assert.equal(longFunctions('a.js', factory), 0);
  assert.equal(longFunctions('a.js', `const f = () => {\n${'  x();\n'.repeat(LONG_FUNCTION + 5)}};`), 5);
  assert.equal(longFunctions('a.js', `if (a) {\n${'  x();\n'.repeat(200)}}`), 0); // un if no es una función
  assert.equal(longFunctions('a.py', `def f():\n${'    x()\n'.repeat(LONG_FUNCTION + 10)}y = 1\n`), 10);
  assert.equal(longFunctions('a.rb', `def f\n${'  x\n'.repeat(200)}end`), 0); // sin llaves ni Python: no se mide
});

test('anidamiento profundo y la nota', () => {
  const deep = `${'  '.repeat(DEEP)}muy();\n${'  '.repeat(DEEP - 1)}casi();\n${'\t'.repeat(DEEP)}tab();`;
  assert.equal(nested(deep), 2);
  assert.equal(measureTexts([]).nota, 100);
  assert.equal(measureTexts([{ name: 'a.js', text: 'uno();\ndos();' }]).nota, 100);
  const bad = measureTexts([{ name: 'a.js', text: `${block('x')}\n${block('x')}` }]);
  assert.ok(bad.nota < 100);
  assert.equal(bad.peores[0].name, 'a.js');
});

test('comparar: mejora si una medida baja lo bastante; empeora si otra sube', () => {
  const base = { lineas: 5000, repetidas: 200, archivos: 400, funciones: 100, anidadas: 50, nota: 80 };
  const tidy = compareStructure(base, { ...base, repetidas: 120, nota: 83 });
  assert.equal(tidy.gain, true);
  assert.deepEqual(tidy.better.map((r) => r.medida), ['repetidas']);
  assert.deepEqual(tidy.nota, { antes: 80, despues: 83 });
  assert.equal(compareStructure(base, { ...base, repetidas: 180 }).gain, false); // un 10 %, pero solo 20 líneas
  assert.equal(compareStructure(base, { ...base, archivos: 380 }).gain, false); // 20 de 400: un 5 %
  const moved = compareStructure(base, { ...base, repetidas: 100, funciones: 140 }); // lo repetido pasa a una función larga
  assert.deepEqual([moved.gain, moved.worse.map((r) => r.medida)], [true, ['funciones']]);
  assert.equal(compareStructure(base, { ...base, anidadas: 54 }).worse.length, 0); // 4 líneas: dentro del margen
  assert.equal(compareStructure({ ...base, anidadas: 0 }, { ...base, anidadas: 6 }).worse.length, 1);
});

test('mide lo que sigue git: ni lo no confirmado, ni dependencias, ni minimizados', async (t) => {
  const dir = fs.realpathSync.native(tempDir(t));
  const git = (args) => runGit(args, { cwd: dir });
  await git(['init', '-q']);
  fs.writeFileSync(path.join(dir, 'a.js'), block('x'));
  fs.writeFileSync(path.join(dir, 'b.js'), block('x'));
  fs.mkdirSync(path.join(dir, 'vendor'));
  fs.writeFileSync(path.join(dir, 'vendor', 'c.js'), block('x'));
  fs.writeFileSync(path.join(dir, 'd.min.js'), block('x'));
  fs.writeFileSync(path.join(dir, 'notas.md'), block('x'));
  await git(['add', '-A']);
  fs.writeFileSync(path.join(dir, 'suelto.js'), block('x')); // sin añadir a git
  const m = await measureRepo(dir);
  assert.equal(m.repetidas, 12); // solo a.js y b.js
  assert.equal(m.lineas, 12);
  const plain = fs.realpathSync.native(tempDir(t));
  assert.equal((await measureRepo(plain)).error, 'no es un repositorio de git');
});
