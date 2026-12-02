// La preparación en segundo plano de «Optimiza» (src/main/optimize-prep.js), con un Claude
// simulado que hace los dos pasos sobre un proyecto de verdad (git y Git Bash reales).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createPreparer, stepArgs, promptA, promptB, reviewPrompt, testFailure } = require('../src/main/optimize-prep');
const { createGuardServer, MEASURE_DIR } = require('../src/main/optimize-guard');
const { runGit } = require('../src/main/git');
const { gitBash } = require('../src/main/shells');
const { tempDir } = require('./helpers');

const SLOW = 'exports.pasos = (n) => { let p = 0; for (let i = 0; i < n; i += 1) for (let j = 0; j < n; j += 1) p += 1; return p; };\nexports.suma = (a, b) => a + b;\n';
const FAST = 'exports.pasos = (n) => n * n;\nexports.suma = (a, b) => a + b;\n';
const hypothesis = { tipo: 'rendimiento', objetivo: 'pasos() con n grande', causa: 'dos bucles anidados', como_medir: 'contar los pasos', motivo: 'pasos() es cuadrática' };

async function project(t) {
  const dir = path.join(fs.realpathSync.native(tempDir(t)), 'proyecto');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'calc.js'), SLOW);
  fs.writeFileSync(path.join(dir, 'calc.test.js'), "const t = require('node:test'); const a = require('node:assert'); const c = require('./calc');\nt('suma', () => a.equal(c.suma(2, 3), 5));\nt('pasos', () => a.equal(c.pasos(30), 900));\n");
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'p', scripts: { test: 'node --test' } }));
  const git = (args) => runGit(args, { cwd: dir });
  await git(['init', '-q', '-b', 'main']);
  await git(['add', '-A']);
  await git(['-c', 'user.name=Prueba', '-c', 'user.email=p@ejemplo.invalid', 'commit', '-q', '-m', 'partida']);
  const sha = (await git(['rev-parse', 'HEAD'])).stdout.trim();
  return { folder: dir, name: 'proyecto', branch: 'main', sha };
}

// Claude simulado: paso 1 escribe el guion de medida; paso 2 hace (o no) la mejora.
function fakeClaude({ improve = FAST, verdict = { igual: true, motivo: 'mismo resultado' } } = {}) {
  const calls = [];
  const run = async ({ prompt, cwd, review }) => {
    calls.push(review ? 'revisión' : /paso 1 de 2/.test(prompt) ? 'medida' : 'mejora');
    if (review) return { code: 0, text: JSON.stringify(verdict) };
    if (/paso 1 de 2/.test(prompt)) {
      fs.mkdirSync(path.join(cwd, MEASURE_DIR), { recursive: true });
      fs.writeFileSync(path.join(cwd, MEASURE_DIR, 'medir.js'), "const t = process.hrtime.bigint(); require('../calc').pasos(300); console.log(require('../calc').pasos(300) === 90000 ? 1 + 0 * Number(t) : 0); console.log(require('../calc').pasos.toString().length)");
      return { code: 0, text: `Hecho.\n${JSON.stringify({ medible: true, tipo: 'rendimiento', pruebas: 'npm test', comprobacion: 'npm test', medidas: [{ nombre: 'Tamaño de pasos()', operacion: 'el código de pasos()', orden: `node ${MEASURE_DIR}/medir.js`, unidad: 'car.', mejor: 'menos' }] })}` };
    }
    if (improve) {
      fs.writeFileSync(path.join(cwd, 'calc.js'), improve);
      await runGit(['add', '-A'], { cwd });
      await runGit(['commit', '-q', '-m', 'pasos() sin bucles'], { cwd });
    }
    return { code: 0, text: '{"cambios": 1, "resumen": "pasos() calcula el resultado directamente."}' };
  };
  return { run, calls };
}

async function setup(t, claude) {
  const guard = createGuardServer();
  await guard.start();
  t.after(() => guard.stop());
  const root = path.join(fs.realpathSync.native(tempDir(t)), 'mejoras');
  const net = [];
  const logs = [];
  const prep = createPreparer({
    findClaude: () => null, env: () => process.env, guard, root: () => root, bash: gitBash,
    netlog: (x) => net.push(x), log: (x) => logs.push(x), runClaude: claude.run,
  });
  return { prep, root, net, logs };
}

test('los argumentos de Claude Code: sin MCP ni ajustes, sin permisos propios y con la guardia', () => {
  const args = stepArgs({ settings: 'C:\\g.json', turns: 60 });
  for (const a of ['-p', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']) assert.ok(args.includes(a), a);
  assert.deepEqual(args.slice(args.indexOf('--setting-sources'), args.indexOf('--setting-sources') + 2), ['--setting-sources', '']);
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'default');
  assert.equal(args[args.indexOf('--model') + 1], 'sonnet');
  assert.equal(args[args.indexOf('--settings') + 1], 'C:\\g.json');
  assert.equal(args[args.indexOf('--max-turns') + 1], '60');
  assert.ok(!args.includes('--allowedTools') && !args.includes('--dangerously-skip-permissions'));
  assert.ok(args.includes('WebFetch') && args.includes('WebSearch'));
  // Los encargos dicen lo importante.
  assert.match(promptA({ name: 'p', hypothesis, tests: 'npm test' }), /no cambies el código del proyecto[\s\S]*\.claudhome-medida[\s\S]*"medible"/);
  assert.match(promptB({ name: 'p', hypothesis: { ...hypothesis, tipo: 'estructura' }, tests: 'npm test', manifest: { medidas: [] }, structure: { nota: 80, lineas: 10, repetidas: 1, archivos: 0, funciones: 0, anidadas: 0, peores: [] } }), /nota 80\/100[\s\S]*No cambies lo que hace[\s\S]*un commit por mejora/);
  assert.match(reviewPrompt('+a'), /SIN cambiar lo que hace[\s\S]*"igual"/);
});

test('prepara, mide y comprueba: se ofrece la mejora con lo ganado, y el taller se conserva', { skip: !gitBash && 'sin Git Bash' }, async (t) => {
  const p = await project(t);
  const claude = fakeClaude();
  const s = await setup(t, claude);
  const result = await s.prep.prepare({ key: 'k', project: p, hypothesis });
  assert.equal(result.offer, true, result.reason);
  assert.deepEqual(claude.calls, ['medida', 'mejora', 'revisión']);
  assert.equal(result.baseSha, p.sha);
  assert.notEqual(result.newSha, p.sha);
  assert.match(result.reason, /«Tamaño de pasos\(\)» \d+ % mejor/);
  // Las pruebas del proyecto (node --test) pasan por todo lo cambiado en calc.js.
  assert.deepEqual([result.cobertura.medida, result.cobertura.parte, result.cobertura.sinEjecutar], [true, 1, []], JSON.stringify(result.cobertura));
  assert.equal(result.resumen, 'pasos() calcula el resultado directamente.');
  assert.deepEqual(Object.keys(result.files), ['medir.js']);
  assert.ok(fs.existsSync(path.join(result.taller, '.git')));
  assert.equal(fs.readFileSync(path.join(result.taller, 'calc.js'), 'utf8'), FAST);
  assert.ok(!fs.existsSync(path.join(result.taller, MEASURE_DIR))); // el paso 2 no ve los guiones
  assert.ok(s.net.some((n) => /Sonnet prepara cómo medir/.test(n.detail)));
  // Al arrancar otra vez, la oferta lista se conserva.
  assert.deepEqual(s.prep.restore().map((r) => [r.key, r.offer.newSha]), [['k', result.newSha]]);
  s.prep.forget(p.folder);
  assert.deepEqual(s.prep.restore(), []);
});

test('si no gana, si no cambia nada o si la revisión no la da por buena, no se ofrece y no queda nada', { skip: !gitBash && 'sin Git Bash' }, async (t) => {
  const p = await project(t);
  for (const [claude, why] of [
    [fakeClaude({ improve: `${SLOW}// comentario\n` }), /ninguna medida mejora lo bastante/],
    [fakeClaude({ improve: null }), /no ha encontrado ninguna mejora/],
    [fakeClaude({ verdict: { igual: false, motivo: 'cambia el resultado' } }), /revisión no la da por buena: cambia el resultado/],
    [fakeClaude({ improve: FAST.replace('n * n', 'n * n + 1') }), /pruebas no pasan con la mejora/],
  ]) {
    const s = await setup(t, claude);
    const result = await s.prep.prepare({ key: 'k', project: p, hypothesis });
    assert.equal(result.offer, false, `${why}: ${result.reason}`);
    assert.match(result.reason, why);
    assert.deepEqual(fs.readdirSync(s.root).filter((d) => d !== 'registros'), []); // los registros de los pasos se guardan aparte
  }
});

test('sin pruebas en verde de partida no se gasta nada en el modelo', { skip: !gitBash && 'sin Git Bash' }, async (t) => {
  const p = await project(t);
  fs.writeFileSync(path.join(p.folder, 'calc.js'), SLOW.replace('a + b', 'a - b'));
  await runGit(['-c', 'user.name=P', '-c', 'user.email=p@e.invalid', 'commit', '-qam', 'rota'], { cwd: p.folder });
  const broken = { ...p, sha: (await runGit(['rev-parse', 'HEAD'], { cwd: p.folder })).stdout.trim() };
  const claude = fakeClaude();
  const s = await setup(t, claude);
  const result = await s.prep.prepare({ key: 'k', project: broken, hypothesis });
  assert.match(result.reason, /pruebas de partida no pasan/);
  assert.match(result.reason, /: .*suma|: \S/); // y dice cuál falla
  assert.deepEqual(claude.calls, []);
});

test('una mejora de estructura, si no se puede medir qué ejecutan las pruebas, ni se empieza', { skip: !gitBash && 'sin Git Bash' }, async (t) => {
  const p = await project(t);
  // Unas pruebas que pasan sin cargar el proyecto con Node (como las de otro lenguaje).
  fs.writeFileSync(path.join(p.folder, 'package.json'), JSON.stringify({ name: 'p', scripts: { test: 'node -e "process.exit(0)"' } }));
  await runGit(['-c', 'user.name=P', '-c', 'user.email=p@e.invalid', 'commit', '-qam', 'otras pruebas'], { cwd: p.folder });
  const other = { ...p, sha: (await runGit(['rev-parse', 'HEAD'], { cwd: p.folder })).stdout.trim() };
  const claude = fakeClaude();
  const s = await setup(t, claude);
  const result = await s.prep.prepare({ key: 'k', project: other, hypothesis: { ...hypothesis, tipo: 'estructura' } });
  assert.match(result.reason, /no se puede comprobar qué ejecutan las pruebas/);
  assert.deepEqual(claude.calls, []); // no se gasta nada del plan
});

test('por qué no pasan las pruebas en la copia: la primera que falla, o que usan git para copiar repositorios', () => {
  const nodeTest = '✔ suma (1.2ms)\n✖ las copias de un submódulo también se encuentran (1270.8786ms)\nℹ fail 1\n✖ failing tests:\n';
  assert.equal(testFailure(nodeTest), '✖ las copias de un submódulo también se encuentran');
  assert.equal(testFailure(`${nodeTest}  fatal: transport 'file' not allowed\n`), 'usan git para copiar repositorios, y en la copia git no puede traer nada');
  assert.equal(testFailure('not ok 3 - divide por cero\n'), 'not ok 3 - divide por cero');
  assert.equal(testFailure(' FAIL  src/calc.test.js\n'), 'FAIL  src/calc.test.js');
  assert.equal(testFailure('npm ERR! missing script: test'), null);
  assert.equal(testFailure(''), null);
});
