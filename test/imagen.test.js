// «generar_imagen» (src/main/codex.js) con un Codex de mentira, instalado como el de npm: un
// codex.cmd que lanza node con codex.js, y este a su vez el programa de verdad.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { waitFor } = require('./helpers');

const windows = process.platform === 'win32';
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'claudes-imagen-'));
const pids = path.join(base, 'pids');
const mode = path.join(base, 'modo');
const bin = path.join(base, 'node_modules', '@openai', 'codex', 'bin');
fs.mkdirSync(bin, { recursive: true });
fs.writeFileSync(path.join(base, 'codex.cmd'), '@echo off\r\n');
fs.writeFileSync(path.join(bin, 'codex.js'), `
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const say = (text) => console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }));
if (fs.readFileSync(${JSON.stringify(mode)}, 'utf8') === 'tarda') {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'inherit' });
  fs.writeFileSync(${JSON.stringify(pids)}, process.pid + ',' + child.pid + ',');
  child.on('exit', () => process.exit());
} else {
  let asked = '';
  process.stdin.on('data', (d) => { asked += d; }).on('end', () => {
    if (!asked.includes('un faro')) { say('No entiendo la petición.'); return; }
    const image = path.join(${JSON.stringify(base)}, 'faro.png');
    fs.writeFileSync(image, 'imagen');
    say(image);
  });
}
`);
process.env.CODEX_HOME = path.join(base, 'codex-home');
// Solo este Codex: uno de verdad instalado en el equipo (un codex.exe) mandaría más.
process.env.PATH = [base, path.join(process.env.SystemRoot || 'C:\\Windows', 'System32'), path.dirname(process.execPath)].join(path.delimiter);
const codex = require('../src/main/codex');

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
test.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

function ask(t, options = {}) {
  const cwd = fs.mkdtempSync(path.join(base, 'proyecto-'));
  return { cwd, image: codex.generateImage({ description: 'un faro', file: 'img/faro.png', cwd, workDir: path.join(base, 'trabajo'), ...options }) };
}

test('la imagen que hace Codex se copia a la carpeta de la sesión', { skip: !windows }, async (t) => {
  fs.writeFileSync(mode, 'dibuja');
  const { cwd, image } = ask(t);
  const { path: file } = await image;
  assert.equal(file, path.join(cwd, 'img', 'faro.png'));
  assert.equal(fs.readFileSync(file, 'utf8'), 'imagen');
  await assert.rejects(ask(t, { description: 'otra cosa' }).image, /no ha generado ninguna imagen. No entiendo la petición/);
  await assert.rejects(ask(t, { description: '  ' }).image, /Falta la descripción/);
  await assert.rejects(ask(t, { file: '../fuera.png' }).image, /dentro de la carpeta de la sesión/);
});

// Lanza una imagen que no acaba nunca y devuelve los procesos que ha abierto Codex.
async function slow(t, options) {
  fs.writeFileSync(mode, 'tarda');
  fs.rmSync(pids, { force: true });
  const { image } = ask(t, options);
  const failed = assert.rejects(image, /cancelad/);
  await waitFor(() => fs.existsSync(pids) && /^\d+,\d+,$/.test(fs.readFileSync(pids, 'utf8')), 8000);
  const list = fs.readFileSync(pids, 'utf8').split(',').filter(Boolean).map(Number);
  t.after(() => { for (const pid of list) try { process.kill(pid); } catch { /* ya no está */ } });
  assert.ok(list.every(alive));
  return { failed, list };
}

test('al cerrar la app no queda ningún proceso de Codex dibujando', { skip: !windows }, async (t) => {
  const { failed, list } = await slow(t);
  codex.stopReviews();
  await failed;
  await waitFor(() => !list.some(alive), 5000);
});

test('si Claude deja de esperar la imagen, Codex se para', { skip: !windows }, async (t) => {
  const controller = new AbortController();
  const { failed, list } = await slow(t, { signal: controller.signal });
  controller.abort();
  await failed;
  await waitFor(() => !list.some(alive), 5000);
});

test('y si tarda demasiado, también', { skip: !windows }, async (t) => {
  const { failed, list } = await slow(t, { timeout: 2500 });
  await failed;
  await waitFor(() => !list.some(alive), 5000);
});
