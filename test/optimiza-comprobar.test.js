// La comprobación de una mejora de «Optimiza» (src/main/optimize-verify.js): solo se ofrece si,
// medida por ClaudHome en copias limpias, gana de verdad y no empeora nada.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { stats, readNumber, judge, measureBoth, verify, runCommand, depsSize, MAX_NOISE } = require('../src/main/optimize-verify');
const { runGit } = require('../src/main/git');
const { gitBash } = require('../src/main/shells');
const { tempDir } = require('./helpers');

const manifest = (more = {}) => ({
  pruebas: 'npm test', comprobacion: 'npm test',
  medidas: [{ nombre: 'Sumar', operacion: 'sumar() con 10 000 líneas', orden: 'node .claudhome-medida/medir.js', unidad: 'ms', mejor: 'menos' }],
  ...more,
});
const green = { tests: { ok: true, counts: { pass: 10, fail: 0 } }, check: { ok: true } };
const side = (values, more = {}) => ({ ...green, values, ...more });

test('mediana, ruido y el número que da una medida', () => {
  assert.deepEqual(stats([10, 10, 10]), { median: 10, noise: 0 });
  assert.equal(stats([100, 102, 98, 101, 99]).median, 100);
  assert.equal(stats([100, 102, 98, 101, 99]).noise, 0.01);
  assert.equal(stats([1, null, 3]).noise, Infinity); // alguna medida sin número: no vale
  assert.equal(stats([]).median, null);
  assert.deepEqual([readNumber('calentando…\n123\n'), readNumber('12,5'), readNumber('{"valor": 7}'), readNumber('tardó 12 ms'), readNumber('')], [123, 12.5, 7, null, null]);
});

test('se ofrece solo si una medida gana de verdad y ninguna empeora', () => {
  const m = manifest();
  const yes = judge(m, side([[100, 101, 99, 100, 100]]), side([[70, 71, 69, 70, 70]]));
  assert.equal(yes.offer, true);
  assert.match(yes.reason, /«Sumar» 30 % mejor/);
  assert.deepEqual([yes.rows[0].antes, yes.rows[0].despues, Math.round(yes.rows[0].ganancia * 100)], [100, 70, 30]);
  // Gana poco (5 %): no.
  assert.match(judge(m, side([[100, 100, 100]]), side([[95, 95, 95]])).reason, /ninguna medida mejora lo bastante/);
  // Gana, pero con demasiado ruido para fiarse.
  assert.match(judge(m, side([[100, 120, 80, 110, 90]]), side([[60, 61, 59, 60, 60]])).reason, /demasiado ruido/);
  // Con «más es mejor» (por ejemplo, operaciones por segundo).
  const more = manifest({ medidas: [{ ...m.medidas[0], mejor: 'mas', unidad: 'op/s' }] });
  assert.equal(judge(more, side([[100, 100, 100]]), side([[130, 130, 130]])).offer, true);
  assert.equal(judge(more, side([[130, 130, 130]]), side([[100, 100, 100]])).offer, false);
  // Dos medidas: una gana mucho, la otra empeora un 5 %: no.
  const two = manifest({ medidas: [m.medidas[0], { ...m.medidas[0], nombre: 'Memoria', unidad: 'MB' }] });
  assert.match(judge(two, side([[100, 100, 100], [50, 50, 50]]), side([[60, 60, 60], [52.5, 52.5, 52.5]])).reason, /empeora «Memoria»/);
  assert.equal(judge(two, side([[100, 100, 100], [50, 50, 50]]), side([[60, 60, 60], [51, 51, 51]])).offer, true); // un 2 %: dentro del margen
});

test('la estructura también cuenta: una limpieza clara se ofrece aunque no vaya más rápida, si nada empeora', () => {
  const tidy = { gain: true, better: [{ medida: 'repetidas', nombre: 'Líneas repetidas', ganancia: 0.4 }], worse: [], rows: [], nota: { antes: 80, despues: 86 } };
  const messy = { gain: true, better: tidy.better, worse: [{ medida: 'funciones', nombre: 'Líneas de más en funciones largas' }], rows: [], nota: {} };
  const flat = { gain: false, better: [], worse: [], rows: [], nota: {} };
  const onlyStructure = manifest({ tipo: 'estructura', medidas: [] });
  const yes = judge(onlyStructure, side([]), side([]), tidy);
  assert.equal(yes.offer, true);
  assert.match(yes.reason, /«Líneas repetidas» 40 % menos/);
  assert.equal(yes.estructura, tidy);
  assert.match(judge(onlyStructure, side([]), side([]), messy).reason, /empeora la estructura: «Líneas de más en funciones largas»/);
  assert.match(judge(onlyStructure, side([]), side([]), flat).reason, /ninguna medida mejora lo bastante/);
  // Más ordenado pero más lento: no.
  assert.match(judge(manifest(), side([[100, 100, 100]]), side([[120, 120, 120]]), tidy).reason, /empeora «Sumar»/);
  // Las pruebas siguen mandando.
  assert.match(judge(onlyStructure, side([]), side([], { tests: { ok: false } }), tidy).reason, /no pasan con la mejora/);
});

test('sin pruebas en verde en las dos, con menos pruebas o si la comprobación falla, no se ofrece', () => {
  const m = manifest();
  const fast = [[50, 50, 50]];
  const slow = [[100, 100, 100]];
  assert.match(judge(m, side(slow, { tests: { ok: false } }), side(fast)).reason, /pruebas de partida no pasan/);
  assert.match(judge(m, side(slow), side(fast, { tests: { ok: false } })).reason, /no pasan con la mejora/);
  assert.match(judge(m, side(slow), side(fast, { tests: { ok: true, counts: { pass: 9, fail: 0 } } })).reason, /pasan menos pruebas/);
  assert.equal(judge(m, side(slow, { tests: { ok: true, counts: null } }), side(fast, { tests: { ok: true, counts: null } })).offer, true);
  assert.match(judge(m, side(slow), side(fast, { check: { ok: false } })).reason, /funciona igual falla/);
  assert.match(judge(m, side(slow), side([[50, null, 50]])).reason, /no da un número/);
  assert.ok(MAX_NOISE === 0.05);
});

test('las medidas alternan el orden de las dos versiones y calientan antes', async () => {
  const calls = [];
  const run = async (command, { cwd }) => { calls.push(path.basename(cwd)); return { code: 0, out: cwd.endsWith('base') ? '100' : '60' }; };
  const [b, n] = await measureBoth(manifest(), '/x/base', '/x/nueva', { run, rounds: 4 });
  assert.deepEqual(calls, ['base', 'nueva', 'base', 'nueva', 'nueva', 'base', 'base', 'nueva', 'nueva', 'base']);
  assert.deepEqual([b[0], n[0]], [[100, 100, 100, 100], [60, 60, 60, 60]]);
});

test('las órdenes pasan por la guardia antes de ejecutarse', async (t) => {
  const dir = fs.realpathSync.native(tempDir(t));
  const r = await runCommand('curl https://ejemplo.com', { cwd: dir, bash: gitBash, env: process.env });
  assert.equal(r.code, null);
  assert.match(r.problem, /red/);
});

test('de punta a punta: copias limpias con sus dependencias, pruebas, medidas y revisión del cambio', { skip: !gitBash && 'sin Git Bash' }, async (t) => {
  const root = fs.realpathSync.native(tempDir(t));
  const project = path.join(root, 'proyecto');
  const taller = path.join(root, 'taller');
  const git = (args, cwd) => runGit(args, { cwd, env: { GIT_ALLOW_PROTOCOL: 'file' } });
  const id = ['-c', 'user.name=Prueba', '-c', 'user.email=prueba@ejemplo.invalid'];
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'valor.txt'), '100');
  fs.writeFileSync(path.join(project, '.gitignore'), 'node_modules/\n');
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }));
  fs.mkdirSync(path.join(project, 'node_modules', 'lector'), { recursive: true });
  fs.writeFileSync(path.join(project, 'node_modules', 'lector', 'index.js'), "module.exports = () => require('fs').readFileSync('valor.txt', 'utf8');");
  assert.ok((await git(['init', '-q', '-b', 'main'], project)).ok);
  await git(['add', '-A'], project);
  assert.ok((await git([...id, 'commit', '-q', '-m', 'partida'], project)).ok);
  const baseSha = (await git(['rev-parse', 'HEAD'], project)).stdout.trim();
  // El «taller»: una copia donde se ha hecho la mejora.
  assert.ok((await git(['clone', '-q', project, taller], root)).ok);
  fs.writeFileSync(path.join(taller, 'valor.txt'), '60');
  await git(['add', '-A'], taller);
  assert.ok((await git([...id, 'commit', '-q', '-m', 'mejora'], taller)).ok);
  const newSha = (await git(['rev-parse', 'HEAD'], taller)).stdout.trim();
  fs.writeFileSync(path.join(taller, 'sin-confirmar.txt'), 'no debe contar');

  const reviewed = [];
  const result = await verify({
    manifest: manifest({ pruebas: 'npm test', comprobacion: 'npm test' }),
    files: { 'medir.js': "console.log(require('lector')())" },
    base: { from: project, sha: baseSha }, nueva: { from: taller, sha: newSha },
    work: path.join(root, 'trabajo'), deps: project, bash: gitBash, env: process.env, rounds: 3,
    review: async (r) => { reviewed.push(r); return { ok: true, reason: '' }; },
  });
  assert.equal(result.offer, true, result.reason);
  assert.deepEqual([result.rows[0].antes, result.rows[0].despues], [100, 60]);
  assert.equal(reviewed.length, 1);
  assert.match(reviewed[0].diff, /-100[\s\S]*\+60/);
  assert.doesNotMatch(reviewed[0].diff, /sin-confirmar/); // lo no confirmado del taller no cuenta
  assert.ok(!fs.existsSync(path.join(root, 'trabajo', 'vbase')) && !fs.existsSync(path.join(root, 'trabajo', 'vnueva')));
  assert.ok((await depsSize(project)) > 0);
  // Si la revisión no la da por buena, no se ofrece.
  const refused = await verify({
    manifest: manifest(), files: { 'medir.js': "console.log(require('lector')())" },
    base: { from: project, sha: baseSha }, nueva: { from: taller, sha: newSha },
    work: path.join(root, 'trabajo'), deps: project, bash: gitBash, env: process.env, rounds: 3,
    review: async () => ({ ok: false, reason: 'cambia lo que devuelve' }),
  });
  assert.equal(refused.offer, false);
  assert.match(refused.reason, /revisión no la da por buena: cambia lo que devuelve/);
});
