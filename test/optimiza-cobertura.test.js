// Qué parte de lo cambiado ejecutan las pruebas (src/main/optimize-coverage.js), con la cobertura
// de V8 de verdad (NODE_V8_COVERAGE con node --test); y cómo lo usa el criterio (judge).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { coverageOfChanges, changedLines, projectLoaded, MIN_COVERED } = require('../src/main/optimize-coverage');
const { judge } = require('../src/main/optimize-verify');
const { tempDir } = require('./helpers');

const CALC = [
  "'use strict';",
  'function usada(a) {',
  '  if (a > 0) return a * 2;',
  '  return -a;',
  '}',
  'function nunca(b) {',
  '  const c = b + 1;',
  '  return c * 3;',
  '}',
  'module.exports = { usada, nunca };',
  '',
].join('\r\n'); // con CRLF, como lo deja git en Windows
const TEST = "const test = require('node:test');\nconst assert = require('node:assert');\nconst { usada } = require('./calc');\ntest('u', () => { assert.equal(usada(2), 4); });\n";

// Un proyecto con sus pruebas pasadas con la cobertura de V8. → { dir, cov }
function run(t, files) {
  const dir = fs.realpathSync.native(tempDir(t));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  const cov = path.join(dir, '..', `${path.basename(dir)}-cobertura`);
  t.after(() => fs.rmSync(cov, { recursive: true, force: true }));
  const env = { ...process.env, NODE_V8_COVERAGE: cov };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--test'], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return { dir, cov };
}
// Un diff -U0 que da por cambiadas esas líneas (desde 1) de cada archivo.
const diffOf = (changes) => Object.entries(changes).map(([name, lines]) => [`diff --git a/${name} b/${name}`, `--- a/${name}`, `+++ b/${name}`,
  ...lines.map((n) => `@@ -${n},0 +${n} @@\n+x`)].join('\n')).join('\n');

test('las líneas cambiadas de un diff -U0, del lado nuevo', () => {
  const diff = [
    'diff --git a/a.js b/a.js', '--- a/a.js', '+++ b/a.js', '@@ -3 +3,2 @@', '-viejo', '+nuevo', '+otro', '@@ -10,2 +11 @@', '-x', '-y', '+z',
    'diff --git a/borrado.js b/borrado.js', '--- a/borrado.js', '+++ /dev/null', '@@ -1 +0,0 @@', '-adiós',
    'diff --git a/con espacio.js b/con espacio.js', '--- "a/con espacio.js"', '+++ "b/con espacio.js"', '@@ -0,0 +1 @@', '+hola',
  ].join('\n');
  const got = changedLines(diff);
  assert.deepEqual([...got.get('a.js')], [3, 4, 11]);
  assert.equal(got.has('borrado.js'), false);
  assert.deepEqual([...got.get('con espacio.js')], [1]);
});

test('lo que ejecutan las pruebas: la función probada sí, la otra no, y la rama no tomada a medias', (t) => {
  const { dir, cov } = run(t, { 'calc.js': CALC, 'calc.test.js': TEST });
  assert.equal(projectLoaded(cov, dir), true);
  const probada = coverageOfChanges({ dir, coverageDir: cov, diff: diffOf({ 'calc.js': [2, 3] }) });
  assert.deepEqual([probada.medida, probada.lineas, probada.ejecutadas, probada.parte], [true, 2, 2, 1]);
  const noTomada = coverageOfChanges({ dir, coverageDir: cov, diff: diffOf({ 'calc.js': [4] }) }); // return -a: no se ejecuta
  assert.equal(noTomada.parte, 0);
  const nunca = coverageOfChanges({ dir, coverageDir: cov, diff: diffOf({ 'calc.js': [7, 8] }) });
  assert.deepEqual([nunca.parte, nunca.sinEjecutar], [0, ['calc.js']]);
  // Las líneas vacías, de llaves o de importar no cuentan; las de pruebas tampoco.
  const sinContar = coverageOfChanges({ dir, coverageDir: cov, diff: diffOf({ 'calc.js': [5, 11], 'calc.test.js': [4] }) });
  assert.equal(sinContar.medida, false);
});

test('una línea a medias cuenta media: «if (ok) guarda()» con la condición falsa', (t) => {
  const code = 'function f(ok) {\n  let n = 0;\n  if (ok) n = guarda(n);\n  return n;\n}\nfunction guarda(n) { return n + 1; }\nmodule.exports = { f };\n';
  const { dir, cov } = run(t, { 'f.js': code, 'f.test.js': "const t = require('node:test'); const { f } = require('./f'); t('f', () => f(false));\n" });
  const r = coverageOfChanges({ dir, coverageDir: cov, diff: diffOf({ 'f.js': [3] }) });
  assert.deepEqual([r.lineas, r.ejecutadas], [1, 0.5]);
});

test('un archivo que ninguna prueba carga: cero; otros lenguajes y lo transformado, sin medir', (t) => {
  const { dir, cov } = run(t, { 'calc.js': CALC, 'calc.test.js': TEST, 'suelto.js': 'module.exports = () => 1;\n', 'tipos.ts': 'export const a: number = 1;\n' });
  const r = coverageOfChanges({ dir, coverageDir: cov, diff: diffOf({ 'calc.js': [3], 'suelto.js': [1], 'tipos.ts': [1] }) });
  assert.deepEqual([r.lineas, r.ejecutadas, r.sinEjecutar, r.sinMedir], [2, 1, ['suelto.js'], ['tipos.ts']]);
  // Si el texto no es el que cargó Node (un envoltorio, una transformación), no se adivina.
  fs.writeFileSync(path.join(dir, 'calc.js'), `/* cabecera añadida */\n${CALC}`);
  const moved = coverageOfChanges({ dir, coverageDir: cov, diff: diffOf({ 'calc.js': [4] }) });
  assert.equal(moved.medida, false);
  assert.match(moved.motivo, /transformados/);
  assert.deepEqual(moved.sinMedir, ['calc.js']);
});

test('sin datos de cobertura o sin cargar el proyecto con Node, no se sabe nada', (t) => {
  const dir = fs.realpathSync.native(tempDir(t));
  fs.writeFileSync(path.join(dir, 'calc.js'), CALC);
  const empty = coverageOfChanges({ dir, coverageDir: path.join(dir, 'no-existe'), diff: diffOf({ 'calc.js': [3] }) });
  assert.deepEqual([empty.medida, empty.motivo], [false, 'las pruebas no cargan el proyecto con Node']);
  assert.equal(projectLoaded(path.join(dir, 'no-existe'), dir), false);
});

test('el criterio: por debajo del mínimo no se ofrece; sin medir, solo con ganancia de rendimiento', () => {
  const ok = { tests: { ok: true, counts: { pass: 3, fail: 0 } }, check: { ok: true } };
  const tidy = { gain: true, better: [{ medida: 'funciones', nombre: 'Líneas de más en funciones largas', ganancia: 0.3 }], worse: [], rows: [], nota: { antes: 90, despues: 92 } };
  const noMeasures = { medidas: [] };
  const low = { medida: true, parte: MIN_COVERED - 0.01, lineas: 100, ejecutadas: 79, sinEjecutar: ['src/main.js'], sinMedir: [] };
  const lowVerdict = judge(noMeasures, ok, ok, tidy, low);
  assert.equal(lowVerdict.offer, false);
  assert.match(lowVerdict.reason, /solo ejecutan el 79 % de lo cambiado .*main\.js/);
  assert.equal(judge(noMeasures, ok, ok, tidy, { ...low, parte: 0.95 }).offer, true);
  const unknown = { medida: false, motivo: 'solo se mide en JavaScript que ejecuta Node', parte: null, lineas: 0, ejecutadas: 0, sinEjecutar: [], sinMedir: ['a.py'] };
  const tidyUnknown = judge(noMeasures, ok, ok, tidy, unknown);
  assert.equal(tidyUnknown.offer, false);
  assert.match(tidyUnknown.reason, /solo de estructura no se ofrece/);
  // Con ganancia de rendimiento, sin medir sí: la operación medida pasa por el cambio.
  const perf = { medidas: [{ nombre: 'Buscar', operacion: 'buscar', unidad: 'ms', mejor: 'menos' }] };
  const values = (v) => Array.from({ length: 6 }, () => v);
  const verdict = judge(perf, { ...ok, values: [values(100)], firsts: ['base', 'nueva', 'nueva', 'base', 'base', 'nueva'] }, { ...ok, values: [values(50)] }, null, unknown);
  assert.equal(verdict.offer, true);
  assert.equal(verdict.cobertura, unknown);
});
