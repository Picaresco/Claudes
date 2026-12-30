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
const argsFile = path.join(base, 'argumentos');
const mode = path.join(base, 'modo');
const bin = path.join(base, 'node_modules', '@openai', 'codex', 'bin');
fs.mkdirSync(bin, { recursive: true });
fs.writeFileSync(path.join(base, 'codex.cmd'), '@echo off\r\n');
fs.writeFileSync(path.join(bin, 'codex.js'), `
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const say = (text) => console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }));
fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
if (fs.readFileSync(${JSON.stringify(mode)}, 'utf8') === 'tarda') {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'inherit' });
  fs.writeFileSync(${JSON.stringify(pids)}, process.pid + ',' + child.pid + ',');
  child.on('exit', () => process.exit());
} else if (fs.readFileSync(${JSON.stringify(mode)}, 'utf8') === 'varias') {
  // Varias a la vez: ninguna acaba hasta que han empezado las cuatro, y cada una deja la suya en su conversación.
  let asked = '';
  process.stdin.on('data', (d) => { asked += d; }).on('end', () => {
    const mine = /dibujo-(\\d)/.exec(asked)[1];
    const started = path.join(${JSON.stringify(base)}, 'empezadas');
    fs.mkdirSync(started, { recursive: true });
    fs.writeFileSync(path.join(started, mine), '');
    console.log(JSON.stringify({ type: 'thread.started', thread_id: 'hilo-' + mine }));
    const look = setInterval(() => {
      if (fs.readdirSync(started).length < 4) return;
      clearInterval(look);
      const folder = path.join(${JSON.stringify(base)}, 'codex-home', 'generated_images', 'hilo-' + mine);
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'exec.png'), 'dibujo ' + mine);
      say('Hecho.');
    }, 20);
  });
} else if (['ajena', 'propia', 'sin-hilo'].includes(fs.readFileSync(${JSON.stringify(mode)}, 'utf8'))) {
  // Como el Codex de verdad cuando no contesta con la ruta: dice qué conversación es y deja la
  // imagen en la carpeta de esa conversación (generated_images/<conversación>/).
  const how = fs.readFileSync(${JSON.stringify(mode)}, 'utf8');
  const store = path.join(${JSON.stringify(base)}, 'codex-home', 'generated_images');
  const put = (thread, text, when) => {
    fs.mkdirSync(path.join(store, thread), { recursive: true });
    const file = path.join(store, thread, 'exec-' + thread + '.png');
    fs.writeFileSync(file, text);
    fs.utimesSync(file, when, when);
  };
  const now = Date.now() / 1000;
  if (how !== 'sin-hilo') console.log(JSON.stringify({ type: 'thread.started', thread_id: 'hilo-b' }));
  if (how === 'propia') put('hilo-b', 'la de esta pestaña', now);
  if (how === 'sin-hilo') put('suelta', 'sin saber de quién', now);
  if (how !== 'sin-hilo') put('hilo-a', 'la de otra pestaña', now + 5); // otra pestaña acaba la suya justo después
  say(how === 'ajena' ? 'No he podido dibujarla.' : 'Hecho.');
  process.exitCode = how === 'ajena' ? 1 : 0;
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
  // Con el mismo razonamiento que todo lo demás que ClaudHome pide a Codex: medio.
  const args = JSON.parse(fs.readFileSync(argsFile, 'utf8'));
  assert.equal(args[args.indexOf('-c') + 1], 'model_reasoning_effort="medium"');
  assert.equal(args.at(-1), '-'); // la petición sigue yendo por la entrada estándar
  await assert.rejects(ask(t, { description: 'otra cosa' }).image, /no ha generado ninguna imagen. No entiendo la petición/);
  await assert.rejects(ask(t, { description: '  ' }).image, /Falta la descripción/);
  await assert.rejects(ask(t, { file: '../fuera.png' }).image, /dentro de la carpeta de la sesión/);
});

test('cuatro imágenes pedidas a la vez se dibujan a la vez, cada una es la suya y ninguna pisa a otra', { skip: !windows }, async () => {
  fs.writeFileSync(mode, 'varias');
  const cwd = fs.mkdtempSync(path.join(base, 'proyecto-'));
  // Las cuatro con el mismo nombre de archivo, que es lo peor que puede pasar.
  const made = await Promise.all([1, 2, 3, 4].map((n) => codex.generateImage({ description: `dibujo-${n}`, file: 'img/a.png', cwd, workDir: path.join(base, 'trabajo'), timeout: 20000 })));
  assert.deepEqual(made.map(({ path: file }) => fs.readFileSync(file, 'utf8')), ['dibujo 1', 'dibujo 2', 'dibujo 3', 'dibujo 4']);
  assert.equal(new Set(made.map((m) => m.path)).size, 4);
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
  const start = Date.now();
  const { failed, list } = await slow(t, { timeout: 2500 });
  await failed;
  assert.ok(Date.now() - start < 10000); // no porque acabe solo (a los 20 s)
  await waitFor(() => !list.some(alive), 5000);
});

test('una segunda opinión que se queda colgada se para entera, y se sabe si fue por tiempo o la paraste', { skip: !windows }, async (t) => {
  const hang = async (options) => {
    fs.writeFileSync(mode, 'tarda');
    fs.rmSync(pids, { force: true });
    const answer = codex.askCodex({ cwd: fs.mkdtempSync(path.join(base, 'proyecto-')), prompt: '¿Va bien?', ...options });
    await waitFor(() => fs.existsSync(pids) && /^\d+,\d+,$/.test(fs.readFileSync(pids, 'utf8')), 8000);
    const list = fs.readFileSync(pids, 'utf8').split(',').filter(Boolean).map(Number);
    t.after(() => { for (const pid of list) try { process.kill(pid); } catch { /* ya no está */ } });
    return { answer, list };
  };
  const late = await hang({ timeout: 2500 });
  const { ok, timedOut, aborted, seconds } = await late.answer;
  assert.ok(seconds < 10); // no porque acabe solo (a los 20 s)
  assert.deepEqual({ ok, timedOut, aborted }, { ok: false, timedOut: true, aborted: false });
  await waitFor(() => !late.list.some(alive), 5000);

  const controller = new AbortController();
  const stopped = await hang({ timeout: 60000, signal: controller.signal });
  controller.abort();
  const result = await stopped.answer;
  assert.deepEqual([result.ok, result.timedOut, result.aborted], [false, false, true]);
  await waitFor(() => !stopped.list.some(alive), 5000);
});

// ── Por el servidor de Codex (codex-api.js) ──
// La imagen llega en el aviso, así que se guarda sin buscarla en ninguna carpeta. Aquí, con un servidor de mentira.
const png = (text) => Buffer.from(`\x89PNG ${text}`, 'latin1').toString('base64');
function withServer(t, draw) {
  const asked = [];
  codex.useServer({ draw: async (o) => { asked.push(o); return { ok: true, message: 'hecho', failure: '', aborted: false, timedOut: false, image: null, ...await draw(o) }; }, close() {} });
  t.after(() => codex.useServer(null));
  return asked;
}

test('por su servidor, la imagen que manda Codex se guarda en la carpeta de la sesión, sin lanzar otro', { skip: !windows }, async (t) => {
  fs.rmSync(argsFile, { force: true });
  fs.writeFileSync(mode, 'dibuja');
  const asked = withServer(t, async (o) => ({ image: png(/dibujo-\d|un faro/.exec(o.prompt)[0]) }));
  const { cwd, image } = ask(t, { shape: 'cuadrada', transparent: true });
  const { path: file } = await image;
  assert.equal(file, path.join(cwd, 'img', 'faro.png'));
  assert.equal(fs.readFileSync(file, 'latin1'), '\x89PNG un faro');
  assert.equal(asked[0].effort, 'medium');
  assert.match(asked[0].prompt, /Proporción: cuadrada/);
  assert.match(asked[0].prompt, /fondo debe ser transparente/);
  assert.doesNotMatch(asked[0].prompt, /ruta absoluta/); // no hay ninguna que decir
  // Varias a la vez y con el mismo nombre: cada una la suya y ninguna pisa a otra.
  const made = await Promise.all([1, 2, 3, 4].map((n) => codex.generateImage({ description: `dibujo-${n}`, file: 'a.png', cwd, workDir: path.join(base, 'trabajo') })));
  assert.deepEqual(made.map((m) => fs.readFileSync(m.path, 'latin1')), [1, 2, 3, 4].map((n) => `\x89PNG dibujo-${n}`));
  assert.equal(fs.existsSync(argsFile), false); // codex exec no se ha lanzado
  // Fuera de la carpeta de la sesión, ni se pide.
  await assert.rejects(ask(t, { file: '../fuera.png' }).image, /dentro de la carpeta de la sesión/);
  assert.equal(asked.length, 5);
});

test('por su servidor: si la imagen ya ha llegado vale aunque luego falle, y si no, se dice por qué sin pedirla otra vez', { skip: !windows }, async (t) => {
  fs.rmSync(argsFile, { force: true });
  fs.writeFileSync(mode, 'dibuja');
  let next = {};
  withServer(t, async () => next);
  next = { ok: false, timedOut: true, image: png('a tiempo') };
  assert.equal(fs.readFileSync((await ask(t).image).path, 'latin1'), '\x89PNG a tiempo');
  for (const [result, why] of [
    [{ timedOut: true }, /ha tardado más de/],
    [{ aborted: true, image: png('tarde') }, /Se ha cancelado/],
    [{ failure: 'Se ha agotado el límite de imágenes' }, /no ha generado ninguna imagen. Se ha agotado el límite/],
    [{ image: Buffer.from('<html>no es una imagen').toString('base64'), message: 'No puedo.' }, /no ha generado ninguna imagen. No puedo/],
  ]) {
    next = result;
    const { cwd, image } = ask(t);
    await assert.rejects(image, why);
    assert.deepEqual(fs.readdirSync(cwd), []);
  }
  assert.equal(fs.existsSync(argsFile), false);
});

test('si su servidor no se puede usar, la imagen se pide como antes', { skip: !windows }, async (t) => {
  fs.writeFileSync(mode, 'dibuja');
  withServer(t, async () => ({ unavailable: true }));
  assert.equal(fs.readFileSync((await ask(t).image).path, 'utf8'), 'imagen');
});

// ── Cada imagen, la de su petición ──
// Codex guarda todas las imágenes en una carpeta común, cada una en la de su conversación. Si no
// contesta con la ruta, antes se cogía «la más reciente»: con dos pestañas pidiendo a la vez, una
// podía recibir (y anunciar como suya) la de la otra.
const store = path.join(base, 'codex-home', 'generated_images');
const cleanStore = () => fs.rmSync(store, { recursive: true, force: true });

test('una petición que no dibuja nada no se lleva la imagen reciente de otra pestaña', { skip: !windows }, async (t) => {
  cleanStore();
  fs.writeFileSync(mode, 'ajena');
  await assert.rejects(ask(t).image, /no ha generado ninguna imagen/);
});

test('si Codex no dice la ruta, vale la de la carpeta de su conversación, aunque haya otra más reciente', { skip: !windows }, async (t) => {
  cleanStore();
  fs.writeFileSync(mode, 'propia');
  const { path: file } = await ask(t).image;
  assert.equal(fs.readFileSync(file, 'utf8'), 'la de esta pestaña');
});

test('sin saber qué conversación es, la más reciente solo vale si no había otra petición a la vez', { skip: !windows }, async (t) => {
  cleanStore();
  fs.writeFileSync(mode, 'sin-hilo');
  const { path: file } = await ask(t).image;
  assert.equal(fs.readFileSync(file, 'utf8'), 'sin saber de quién');
  // Con otra dibujando a la vez, no se sabe de cuál es: mejor decir que no hay imagen.
  cleanStore();
  const controller = new AbortController();
  const other = await slow(t, { signal: controller.signal });
  fs.writeFileSync(mode, 'sin-hilo');
  await assert.rejects(ask(t).image, /no ha generado ninguna imagen|no se sabe de qué petición/);
  controller.abort();
  await other.failed;
  await waitFor(() => !other.list.some(alive), 5000);
});
