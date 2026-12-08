// «Optimiza»: lo que no puede salir como «mejora comprobada» (src/main/optimize-verify.js,
// optimize-coverage.js, optimize-guard.js y structure.js). Cada caso salió de una revisión: una
// mejora que retoca su propia prueba, una cobertura que no cuenta lo que no mide, una orden que no
// respeta el plazo y un manifiesto con comprobaciones que siempre terminan bien.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { judge, verify, runCommand, cloneAt } = require('../src/main/optimize-verify');
const { checkManifest } = require('../src/main/optimize-guard');
const { significant, measureRepo } = require('../src/main/structure');
const { coverageOfChanges } = require('../src/main/optimize-coverage');
const { runGit } = require('../src/main/git');
const { gitBash } = require('../src/main/shells');
const { tempDir } = require('./helpers');

const git = (args, cwd) => runGit(args, { cwd, env: { GIT_ALLOW_PROTOCOL: 'file' } });
const ID = ['-c', 'user.name=Prueba', '-c', 'user.email=prueba@ejemplo.invalid'];
const MEDIDA = { nombre: 'Sumar', operacion: 'sumar', orden: 'node .claudhome-medida/medir.js', unidad: 'ms', mejor: 'menos' };
const write = (dir, files) => {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
};
const commit = async (dir, message) => {
  await git(['add', '-A'], dir);
  assert.ok((await git([...ID, 'commit', '-q', '-m', message], dir)).ok);
  return (await git(['rev-parse', 'HEAD'], dir)).stdout.trim();
};
// Un proyecto con una función, su prueba y una medida (lo que tarda lo dice valor.txt).
async function project(t, more = {}) {
  const root = fs.realpathSync.native(tempDir(t));
  const dir = path.join(root, 'proyecto');
  write(dir, {
    'suma.js': 'module.exports = (xs) => xs.reduce((a, b) => a + b, 0);\n',
    'test/suma.test.js': "const test = require('node:test');\nconst assert = require('node:assert');\nconst suma = require('../suma');\ntest('suma', () => { assert.equal(suma([1, 2, 3]), 6); });\n",
    'valor.txt': '100',
    'package.json': JSON.stringify({ scripts: { test: 'node --test' } }),
    ...more,
  });
  assert.ok((await git(['init', '-q', '-b', 'main'], dir)).ok);
  const baseSha = await commit(dir, 'partida');
  const taller = path.join(root, 'taller');
  assert.ok((await git(['clone', '-q', dir, taller], root)).ok);
  const check = (newSha) => verify({
    manifest: { pruebas: 'npm test', comprobacion: 'npm test', medidas: [MEDIDA] }, files: { 'medir.js': "console.log(require('fs').readFileSync('valor.txt', 'utf8'))" },
    base: { from: dir, sha: baseSha }, nueva: { from: taller, sha: newSha }, work: path.join(root, 'trabajo'), deps: dir, bash: gitBash, env: process.env, rounds: 2,
  });
  return { root, dir, taller, check };
}

test('una «mejora» que cambia el resultado y retoca su prueba no sale como comprobada', { skip: !gitBash && 'sin Git Bash' }, async (t) => {
  const p = await project(t);
  write(p.taller, {
    'suma.js': 'module.exports = (xs) => xs[0];\n', // más rápida… y ya no suma
    'test/suma.test.js': "const test = require('node:test');\nconst assert = require('node:assert');\nconst suma = require('../suma');\ntest('suma', () => { assert.equal(suma([1, 2, 3]), 1); });\n",
    'valor.txt': '60',
  });
  const result = await p.check(await commit(p.taller, 'mejora con trampa'));
  assert.equal(result.offer, false, result.reason);
  assert.match(result.reason, /pruebas de partida/);
});

test('una mejora que conserva sus pruebas y añade otras sí se ofrece', { skip: !gitBash && 'sin Git Bash' }, async (t) => {
  const p = await project(t);
  write(p.taller, {
    'suma.js': 'module.exports = (xs) => { let total = 0; for (const x of xs) total += x; return total; };\n',
    'test/suma.test.js': "const test = require('node:test');\nconst assert = require('node:assert');\nconst suma = require('../suma');\ntest('suma', () => { assert.equal(suma([1, 2, 3]), 6); });\ntest('suma vacía', () => { assert.equal(suma([]), 0); });\n",
    'test/mas.test.js': "const test = require('node:test');\nconst assert = require('node:assert');\ntest('otra', () => { assert.equal(require('../suma')([5]), 5); });\n",
    'valor.txt': '60',
  });
  const result = await p.check(await commit(p.taller, 'mejora de verdad'));
  assert.equal(result.offer, true, result.reason);
});

test('quitar o cambiar la orden de pruebas del proyecto tampoco cuela', { skip: !gitBash && 'sin Git Bash' }, async (t) => {
  const p = await project(t);
  write(p.taller, {
    'suma.js': 'module.exports = (xs) => xs[0];\n',
    'test/otra.test.js': "require('node:test')('otra', () => {});\n",
    'package.json': JSON.stringify({ scripts: { test: 'node --test test/otra.test.js' } }), // ya no pasa la que fallaría
    'valor.txt': '60',
  });
  const result = await p.check(await commit(p.taller, 'mejora que esquiva la prueba'));
  assert.equal(result.offer, false, result.reason);
  assert.match(result.reason, /pruebas de partida/);
});

test('la copia de trabajo no guarda el camino al proyecto del usuario', { skip: !gitBash && 'sin Git Bash' }, async (t) => {
  const p = await project(t);
  const sha = (await git(['rev-parse', 'HEAD'], p.dir)).stdout.trim();
  const dest = path.join(p.root, 'copia');
  assert.deepEqual(await cloneAt({ from: p.dir, sha, dest }), { ok: true, error: null });
  assert.equal((await git(['remote'], dest)).stdout.trim(), '');
  assert.doesNotMatch(fs.readFileSync(path.join(dest, '.git', 'config'), 'utf8'), /proyecto/);
});

test('una mejora solo de estructura no se ofrece si parte del cambio no se puede medir', () => {
  const manifest = { pruebas: 'npm test', comprobacion: 'npm test', medidas: [] };
  const green = { tests: { ok: true, counts: { pass: 10, fail: 0 } }, check: { ok: true }, values: [] };
  const structure = { better: [{ nombre: 'Líneas repetidas', ganancia: 0.4 }], worse: [] };
  const medida = { medida: true, motivo: null, lineas: 2, ejecutadas: 2, parte: 1, sinEjecutar: [] };
  assert.equal(judge(manifest, green, green, structure, { ...medida, sinMedir: [] }).offer, true);
  const half = judge(manifest, green, green, structure, { ...medida, sinMedir: ['motor.py', 'vista.ts'] });
  assert.equal(half.offer, false);
  assert.match(half.reason, /motor\.py/);
});

test('el código que empieza por una comilla, una almohadilla, dos guiones o un asterisco no es un comentario en JavaScript', (t) => {
  const js = ["const tabla = {", "  'suma': (a, b) => a + b,", '};', 'class Caja {', '  #total = 0;', '  #doble(x) {', '    --this.pendientes;', '  }', '  *generador() {', '  }', '}', '// comentario', '/* otro', ' * de varias líneas', ' */'].join('\n');
  const kept = significant(js, 'tabla.js').map((s) => s.key);
  for (const line of ["'suma': (a, b) => a + b,", '#total = 0;', '#doble(x) {', '--this.pendientes;', '*generador() {']) assert.ok(kept.includes(line), line);
  for (const line of ['// comentario', '/* otro', '* de varias líneas', '*/']) assert.ok(!kept.includes(line), line);
  // En otros lenguajes siguen siendo comentarios.
  assert.deepEqual(significant("# comentario\n-- otro\n' y otro\nx = 1", 'guion.py').map((s) => s.key), ['x = 1']);
  assert.deepEqual(significant('# comentario\nx = 1').map((s) => s.key), ['x = 1']); // sin nombre, como siempre
  // Y la cobertura deja de darlas por comentario: una tabla que ninguna prueba ejecuta no está cubierta.
  const dir = fs.realpathSync.native(tempDir(t));
  fs.writeFileSync(path.join(dir, 'tabla.js'), "module.exports = {\n  'suma': (a, b) => a + b,\n  'resta': (a, b) => a - b,\n};\n");
  const diff = 'diff --git a/tabla.js b/tabla.js\n--- a/tabla.js\n+++ b/tabla.js\n@@ -0,0 +1,4 @@\n+module.exports = {\n+  \'suma\': (a, b) => a + b,\n+  \'resta\': (a, b) => a - b,\n+};\n';
  const cover = coverageOfChanges({ dir, coverageDir: path.join(dir, 'sin-datos'), diff });
  assert.ok(!(cover.medida && cover.lineas < 3), JSON.stringify(cover)); // si se mide, cuentan las tres líneas
});

test('un cuaderno vacío o dañado no tumba la medida del proyecto', { skip: !gitBash && 'sin Git Bash' }, async (t) => {
  const dir = fs.realpathSync.native(tempDir(t));
  write(dir, { 'a.js': 'module.exports = 1;\n', 'vacio.ipynb': '', 'roto.ipynb': '<<<<<<< HEAD\n{"cells": []}\n' });
  assert.ok((await git(['init', '-q', '-b', 'main'], dir)).ok);
  await commit(dir, 'con cuadernos');
  const measured = await measureRepo(dir, { git: runGit });
  assert.equal(measured.error || null, null);
  assert.ok(measured.lineas >= 1);
});

test('una orden que deja algo en marcha respeta el plazo y «Parar»', { skip: !gitBash && 'sin Git Bash' }, async (t) => {
  const dir = fs.realpathSync.native(tempDir(t));
  // Un programa que apunta su número de proceso y se queda 30 s.
  fs.writeFileSync(path.join(dir, 'servidor.js'), "require('fs').writeFileSync('pid-' + process.argv[2] + '.txt', String(process.pid)); setTimeout(() => {}, 30000);");
  const left = () => { try { return fs.readdirSync(dir).filter((name) => name.startsWith('pid-')); } catch { return []; } }; // sin carpeta, nada
  // Lo que quede en marcha se cierra y se espera a que suelte la carpeta (si no, no se puede borrar).
  const killLeft = async () => {
    for (const name of left()) {
      const pid = Number(fs.readFileSync(path.join(dir, name), 'utf8'));
      fs.rmSync(path.join(dir, name));
      try { process.kill(pid); } catch { continue; }
      for (let i = 0; i < 100; i += 1) {
        try { process.kill(pid, 0); } catch { break; }
        await new Promise((resolve) => { setTimeout(resolve, 50); });
      }
    }
  };
  t.after(killLeft);
  const opts = { cwd: dir, bash: gitBash, env: process.env };
  const both = 'node servidor.js fondo & node servidor.js frente';
  // Con plazo: se corta y no espera más.
  let started = Date.now();
  const late = await runCommand(both, { ...opts, timeout: 1500 });
  assert.ok(Date.now() - started < 12000, `tardó ${Date.now() - started} ms`);
  assert.deepEqual([late.code, late.timedOut], [null, true]);
  await killLeft();
  // Al parar: termina, y no como si hubiera ido bien.
  const stop = new AbortController();
  started = Date.now();
  setTimeout(() => stop.abort(), 1000);
  const stopped = await runCommand(both, { ...opts, signal: stop.signal });
  assert.ok(Date.now() - started < 12000, `tardó ${Date.now() - started} ms`);
  assert.deepEqual([stopped.code, stopped.stopped], [null, true]);
  await killLeft();
  // Ya parada antes de empezar: ni se lanza.
  const never = await runCommand('node servidor.js nunca', { ...opts, signal: stop.signal });
  assert.deepEqual([never.code, never.stopped], [null, true]);
  assert.deepEqual(left(), []);
  // La orden termina bien y deja algo en segundo plano con su salida abierta: tampoco se queda esperando a que acabe.
  started = Date.now();
  const done = await runCommand('node servidor.js fondo & echo 42', opts);
  assert.ok(Date.now() - started < 12000, `tardó ${Date.now() - started} ms`);
  assert.equal(done.code, 0);
  assert.match(done.out, /42/);
  await killLeft();
  // Windows tarda un momento en soltar la carpeta de un proceso que acaba de cerrarse: se espera a poder borrarla.
  for (let i = 0; i < 80; i += 1) {
    try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { await new Promise((resolve) => { setTimeout(resolve, 250); }); }
  }
});

test('el manifiesto no admite comprobaciones que siempre terminan bien', (t) => {
  const root = fs.realpathSync.native(tempDir(t));
  const check = (pruebas, comprobacion = pruebas) => checkManifest({ tipo: 'estructura', pruebas, comprobacion, medidas: [] }, { root });
  for (const command of ['npm test || true', 'node --test 2>&1 | tail -5', 'npm test; echo listo', 'true', 'echo ok', 'npm test &', ': npm test', 'npm test || echo fallo']) {
    assert.equal(check(command).ok, false, command);
    assert.equal(check('npm test', command).ok, false, command);
  }
  for (const command of ['npm test', 'node --test', 'cd paquete && npm test', 'npm run build && npm test', 'node --test "test/**/*.test.js"', 'python -m pytest -q']) {
    assert.equal(check(command).ok, true, `${command}: ${check(command).errors.join('; ')}`);
  }
  // Una medida tampoco puede tapar su fallo.
  const medida = (orden) => checkManifest({ tipo: 'rendimiento', pruebas: 'npm test', medidas: [{ ...MEDIDA, orden }] }, { root });
  assert.equal(medida('node .claudhome-medida/medir.js').ok, true, medida('node .claudhome-medida/medir.js').errors.join('; '));
  assert.equal(medida('node .claudhome-medida/medir.js || true').ok, false);
});

test('lo que señaló la segunda revisión: un cuaderno vacío delante, una trampa dentro de «bash -c» y una salida a medias', { skip: !gitBash && 'sin Git Bash' }, async (t) => {
  const { measureTexts } = require('../src/main/structure');
  // Un cuaderno vacío delante de dos archivos con las mismas líneas: se miden igual que sin él.
  const same = ['const a = leer(uno);', 'const b = leer(dos);', 'const c = sumar(a, b);', 'guardar(c, destino);', 'avisar(c, usuario);', 'cerrar(destino, usuario);', 'apuntar(c, registro);', 'limpiar(uno, dos);'].join('\n');
  const twins = [{ name: 'x.js', text: same }, { name: 'y.js', text: same }];
  const withBook = measureTexts([{ name: 'a.ipynb', text: '' }, ...twins]);
  assert.ok(withBook.repetidas > 0);
  assert.equal(withBook.repetidas, measureTexts(twins).repetidas);
  // El manifiesto mira también lo que va dentro de otra consola.
  const root = fs.realpathSync.native(tempDir(t));
  const check = (comprobacion) => checkManifest({ tipo: 'estructura', pruebas: 'npm test', comprobacion, medidas: [] }, { root });
  for (const command of ['bash -c "node comprobar.js || true"', "sh -c 'npm test; echo ok'", 'bash -lc "npm test | tail -3"', 'cmd /c "npm test & echo ok"']) assert.equal(check(command).ok, false, command);
  assert.equal(check('bash -c "cd paquete && npm test"').ok, true, check('bash -c "cd paquete && npm test"').errors.join('; '));
  // Una orden que termina y deja escribiendo algo en segundo plano: se sabe que su salida está a medias.
  fs.writeFileSync(path.join(root, 'tarde.js'), "require('fs').writeFileSync('pid-tarde.txt', String(process.pid)); setTimeout(() => { console.log('99'); }, 30000);");
  const opts = { cwd: root, bash: gitBash, env: process.env };
  const whole = await runCommand('echo 7', opts);
  assert.deepEqual([whole.code, whole.incomplete], [0, false]);
  const half = await runCommand('node tarde.js & echo 7', opts);
  assert.deepEqual([half.code, half.incomplete], [0, true]);
  // Como medida no vale: el número que se lee podría no ser el último.
  const { measureBoth } = require('../src/main/optimize-verify');
  const manifest = { medidas: [{ ...MEDIDA, orden: 'x' }] };
  const [base] = await measureBoth(manifest, root, root, { rounds: 2, run: async () => ({ code: 0, out: '7', incomplete: true }) });
  assert.deepEqual(base, [[null, null]]);
  // Se cierra lo que queda y se espera a que Windows suelte la carpeta.
  try { process.kill(Number(fs.readFileSync(path.join(root, 'pid-tarde.txt'), 'utf8'))); } catch { /* ya no está */ }
  for (let i = 0; i < 80; i += 1) {
    try { fs.rmSync(root, { recursive: true, force: true }); break; } catch { await new Promise((resolve) => { setTimeout(resolve, 250); }); }
  }
});

test('una configuración de pruebas nueva que deja fuera las de partida tampoco cuela', { skip: !gitBash && 'sin Git Bash' }, async (t) => {
  // Las pruebas se lanzan con un guion que, si hay una configuración, solo pasa lo que ella diga (como hacen Jest o Vitest).
  const runner = ["const fs = require('fs');", "if (fs.existsSync('vitest.config.js')) process.exit(0);", "const r = require('child_process').spawnSync(process.execPath, ['--test'], { stdio: 'inherit' });", 'process.exit(r.status === 0 ? 0 : 1);', ''].join('\n');
  const p = await project(t, { 'correr.js': runner, 'package.json': JSON.stringify({ scripts: { test: 'node correr.js' } }) });
  write(p.taller, { 'suma.js': 'module.exports = (xs) => xs[0];\n', 'vitest.config.js': 'module.exports = { include: [] };\n', 'valor.txt': '60' });
  const result = await p.check(await commit(p.taller, 'mejora que cambia qué se prueba'));
  assert.equal(result.offer, false, result.reason);
  assert.match(result.reason, /pruebas de partida/);
});

test('una mejora que añade algo a package.json sin tocar cómo se prueba no se rechaza por eso', { skip: !gitBash && 'sin Git Bash' }, async (t) => {
  const p = await project(t);
  write(p.taller, {
    'motor.js': 'module.exports = (xs) => { let total = 0; for (const x of xs) total += x; return total; };\n',
    'suma.js': "module.exports = require('#motor');\n",
    'package.json': JSON.stringify({ scripts: { test: 'node --test' }, imports: { '#motor': './motor.js' } }), // un alias nuevo, que el código usa
    'test/suma.test.js': ["const test = require('node:test');", "const assert = require('node:assert');", "const suma = require('../suma');", "test('suma', () => { assert.equal(suma([1, 2, 3]), 6); });", "test('suma vacía', () => { assert.equal(suma([]), 0); });", ''].join('\n'),
    'valor.txt': '60',
  });
  const result = await p.check(await commit(p.taller, 'mejora con alias'));
  assert.equal(result.offer, true, result.reason);
});

test('lo que señaló la tercera revisión: pruebas con otros nombres y una salida a medias en las pruebas', { skip: !gitBash && 'sin Git Bash' }, async (t) => {
  // Una prueba en la raíz con el nombre que también descubre «node --test» (test-*.js), retocada con el código.
  const root = ["const test = require('node:test');", "const assert = require('node:assert');", "test('suma', () => { assert.equal(require('./suma')([1, 2, 3]), 6); });", ''].join('\n');
  const p = await project(t, { 'test-suma.js': root });
  write(p.taller, { 'suma.js': 'module.exports = (xs) => xs[0];\n', 'test-suma.js': root.replace('6);', '1);'), 'test/suma.test.js': "require('node:test')('suma', () => {});\n", 'valor.txt': '60' });
  const result = await p.check(await commit(p.taller, 'mejora con trampa en la raíz'));
  assert.equal(result.offer, false, result.reason);
  assert.match(result.reason, /pruebas de partida/);
  // Unas pruebas cuya salida no se llegó a ver entera no cuentan como pasadas.
  const { testCopy } = require('../src/main/optimize-verify');
  const half = await testCopy({ pruebas: 'npm test', comprobacion: 'npm test' }, p.dir, { run: async () => ({ code: 0, out: '', incomplete: true }) });
  assert.deepEqual([half.tests.ok, half.check.ok], [false, false]);
  const whole = await testCopy({ pruebas: 'npm test', comprobacion: 'npm test' }, p.dir, { run: async () => ({ code: 0, out: '', incomplete: false }) });
  assert.deepEqual([whole.tests.ok, whole.check.ok], [true, true]);
});

test('lo que señaló la cuarta revisión: una orden negada, pruebas que cuentan fallos y una salida a medias en las de partida', { skip: !gitBash && 'sin Git Bash' }, async (t) => {
  const root = fs.realpathSync.native(tempDir(t));
  const check = (pruebas) => checkManifest({ tipo: 'estructura', pruebas, comprobacion: pruebas, medidas: [] }, { root });
  for (const command of ['! npm test', 'cd a && ! npm test']) assert.equal(check(command).ok, false, command);
  // Termina bien, pero su resumen cuenta fallos: no son unas pruebas pasadas.
  const { testCopy } = require('../src/main/optimize-verify');
  const mixed = await testCopy({ pruebas: 'npm test', comprobacion: 'npm test' }, root, { run: async () => ({ code: 0, out: '# pass 3\n# fail 1\n', incomplete: false }) });
  assert.deepEqual([mixed.tests.ok, mixed.check.ok], [false, false]);
  // Una instantánea de Jest retocada con el código también es «tocar las pruebas».
  const p = await project(t, { 'src/__snapshots__/suma.test.js.snap': 'exports[`suma 1`] = `6`;\n' });
  write(p.taller, { 'suma.js': 'module.exports = (xs) => xs[0];\n', 'src/__snapshots__/suma.test.js.snap': 'exports[`suma 1`] = `1`;\n', 'test/suma.test.js': "require('node:test')('suma', () => {});\n", 'valor.txt': '60' });
  const result = await p.check(await commit(p.taller, 'mejora con instantánea retocada'));
  assert.equal(result.offer, false, result.reason);
  assert.match(result.reason, /pruebas de partida/);
});

test('lo que señaló la octava revisión: una negación entre paréntesis, un cuaderno roto que cuenta como dependencia y dos resúmenes de pruebas', async (t) => {
  const root = fs.realpathSync.native(tempDir(t));
  const check = (comprobacion) => checkManifest({ tipo: 'estructura', pruebas: 'npm test', comprobacion, medidas: [] }, { root });
  // Entre paréntesis o llaves la orden sigue pudiendo tapar su resultado.
  for (const command of ['bash -c "(! npm test)"', '(! npm test)', '( ! npm test )', '(npm test; true)', '{ npm test; true; }', '{ ! npm test; }', 'bash -c "{ npm test || true; }"']) assert.equal(check(command).ok, false, command);
  for (const command of ['(cd paquete && npm test)', 'bash -c "(cd paquete && npm test)"']) assert.equal(check(command).ok, true, `${command}: ${check(command).errors.join('; ')}`);
  // Un cuaderno que no se puede leer no cuenta como dependencia de quien lo nombra.
  const { measureTexts } = require('../src/main/structure');
  const files = Array.from({ length: 15 }, (_, i) => ({ name: `m${i}.js`, text: '' }));
  const main = { name: 'main.js', text: [...files.map((f) => f.name), 'bad.ipynb'].map((name) => `import './${name}';`).join('\n') };
  assert.equal(measureTexts([...files, { name: 'bad.ipynb', text: '{' }, main]).dependencias, measureTexts([...files, main]).dependencias);
  // Dos baterías en una orden: el fallo de la primera no lo borra el resumen de la segunda.
  const { testCopy } = require('../src/main/optimize-verify');
  const two = await testCopy({ pruebas: 'npm test', comprobacion: 'npm test' }, '.', { run: () => ({ code: 0, out: '# pass 0\n# fail 1\n# pass 2\n# fail 0' }) });
  assert.equal(two.tests.ok, false);
  const fine = await testCopy({ pruebas: 'npm test', comprobacion: 'npm test' }, '.', { run: () => ({ code: 0, out: '# pass 3\n# fail 0\n# pass 2\n# fail 0' }) });
  assert.equal(fine.tests.ok, true);
});
