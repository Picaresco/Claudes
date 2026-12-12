// Todo lo que lanza Codex (src/main/codex.js) pasa por el cerrojo (codex-gate.js): mientras se
// actualiza no arranca ninguno, y mientras hay alguno en marcha no se actualiza. Con un Codex de
// mentira instalado como el de npm (codex.cmd → node codex.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { waitFor } = require('./helpers');

const windows = process.platform === 'win32';
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'claudes-cerrojo-'));
const launches = path.join(base, 'lanzados');
const mode = path.join(base, 'modo');
const pkg = path.join(base, 'node_modules', '@openai', 'codex');
fs.mkdirSync(path.join(pkg, 'bin'), { recursive: true });
fs.writeFileSync(path.join(base, 'codex.cmd'), '@echo off\r\n');
fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: '@openai/codex', version: '0.172.0' }));
fs.writeFileSync(path.join(pkg, 'bin', 'codex.js'), `
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(launches)}, args[0] + '\\n');
const how = fs.readFileSync(${JSON.stringify(mode)}, 'utf8');
if (args[0] === '--version') { console.log('codex-cli 0.172.0'); return; }
if (args[0] === 'login') { console.log('Logged in using ChatGPT'); return; }
if (args[0] === 'exec' && args[1] === '--help') { console.log('--ignore-user-config --ignore-rules'); return; }
if (args[0] === 'app-server') { setTimeout(() => {}, 20000); return; }
if (how === 'tarda') { setTimeout(() => {}, 20000); return; }
process.stdin.on('data', () => {}).on('end', () => {
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Mi opinión.' } }));
});
`);
process.env.CODEX_HOME = path.join(base, 'codex-home');
process.env.PATH = [base, path.join(process.env.SystemRoot || 'C:\\Windows', 'System32'), path.dirname(process.execPath)].join(path.delimiter);
const codex = require('../src/main/codex');
const { gate } = require('../src/main/codex-gate');
const { answers } = require('../src/main/codex-update');

test.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const launched = () => (fs.existsSync(launches) ? fs.readFileSync(launches, 'utf8').split('\n').filter(Boolean) : []);
const reset = (how = 'contesta') => { fs.writeFileSync(mode, how); fs.rmSync(launches, { force: true }); };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Un cambio de versión que dura hasta que se suelta.
function change() {
  let release;
  const running = gate.exclusive(() => new Promise((resolve) => { release = resolve; }));
  return { release: async () => { release(); await running; } };
}

test('mientras se cambia Codex, una consulta espera sin lanzarlo, y después contesta', { skip: !windows }, async () => {
  reset();
  const lock = change();
  const asking = codex.askCodex({ cwd: base, prompt: '¿Qué opinas?', timeout: 20000 });
  const detecting = codex.detect();
  const logged = codex.chatgptLogin();
  const limits = codex.readLimits(1500);
  await pause(400);
  assert.deepEqual(launched(), []); // ni la consulta, ni la detección, ni la sesión, ni los límites
  // Quien cambia Codex sí puede preguntarle la versión (a ese, por su carpeta), con el cerrojo echado.
  assert.equal(await answers({ at: { dir: base, pkgDir: pkg, node: process.execPath }, onChild: gate.track }), '0.172.0');
  assert.equal(codex.version, undefined); // y solo así: no hay otra forma que busque «el Codex que haya»
  await lock.release();
  const answer = await asking;
  assert.equal(answer.ok, true);
  assert.equal(answer.text, 'Mi opinión.');
  assert.equal((await detecting).installed, true);
  assert.equal(await logged, true);
  assert.equal(await limits, null); // el de mentira no contesta: se corta a su tiempo
  assert.ok(launched().includes('exec') && launched().includes('login') && launched().includes('app-server'));
  await waitFor(() => gate.busy() === 0, 8000);
});

test('con Codex trabajando no se cambia; cuando termina y se cierra, sí', { skip: !windows }, async () => {
  reset('tarda');
  const stop = new AbortController();
  const asking = codex.askCodex({ cwd: base, prompt: 'Algo largo', timeout: 20000, signal: stop.signal });
  await waitFor(() => launched().includes('exec'), 8000);
  assert.ok(gate.busy() >= 1);
  assert.deepEqual(await gate.exclusive(async () => 'cambiado'), { ran: false });
  stop.abort();
  assert.equal((await asking).aborted, true);
  await waitFor(() => gate.busy() === 0, 8000); // cuenta hasta que se cierra del todo, no hasta que se pide parar
  assert.deepEqual(await gate.exclusive(async () => 'cambiado'), { ran: true, result: 'cambiado' });
});

test('si se cancela mientras espera, Codex no llega a lanzarse', { skip: !windows }, async () => {
  reset();
  const lock = change();
  const stop = new AbortController();
  const asking = codex.askCodex({ cwd: base, prompt: 'Da igual', timeout: 20000, signal: stop.signal });
  await pause(100);
  stop.abort();
  // Contesta al cancelar, con el cambio todavía en marcha: no cuando este acabe.
  const answer = await Promise.race([asking, pause(5000).then(() => 'sigue esperando')]);
  assert.notEqual(answer, 'sigue esperando');
  assert.equal(answer.aborted, true);
  assert.equal(answer.ok, false);
  await lock.release();
  await pause(300);
  assert.deepEqual(launched(), []);
});

test('lo que espera cuenta en el plazo de la consulta', { skip: !windows }, async () => {
  reset('tarda');
  const lock = change();
  const started = Date.now();
  const asking = codex.askCodex({ cwd: base, prompt: 'Tarda', timeout: 4000 });
  await pause(2000);
  await lock.release();
  const answer = await asking;
  assert.equal(answer.timedOut, true);
  // 4 s desde que se pidió (2 esperando y 2 con Codex), no 2 + 4.
  assert.ok(Date.now() - started < 5500, `ha tardado ${Date.now() - started} ms`);
  await waitFor(() => gate.busy() === 0, 8000);
});

test('si el cambio de Codex se alarga, lo que esperaba contesta que se está actualizando, sin lanzarlo', { skip: !windows }, async (t) => {
  reset();
  // El cerrojo, como cuando se pasa el tope de espera: contesta lo que cada uno tenga dicho para ese caso.
  const real = gate.pass;
  t.after(() => { gate.pass = real; });
  gate.pass = (_start, options = {}) => Promise.resolve((options.late || options.cancelled || (() => null))());
  const answer = await codex.askCodex({ cwd: base, prompt: '¿Qué opinas?', timeout: 20000 });
  assert.equal(answer.ok, false);
  assert.equal(answer.aborted, false); // no lo ha cancelado nadie
  assert.match(answer.failure, /Codex se está actualizando/);
  assert.equal(await codex.chatgptLogin(), false);
  assert.equal(await codex.readLimits(1500), null);
  assert.equal((await codex.detect()).loggedIn, false);
  await pause(300);
  assert.deepEqual(launched(), []);
});

test('la versión instalada se sabe sin lanzar nada', { skip: !windows }, async () => {
  reset();
  const found = await codex.detect();
  assert.equal(found.version, '0.172.0');
  assert.ok(!launched().includes('--version'));
});
