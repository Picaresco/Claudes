// Cuando algo falla de verdad: el arranque (src/main/boot.js y hooks.js) o la interfaz (window.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boot } = require('../src/main/boot');
const { HookServer } = require('../src/main/hooks');
const { createPtys } = require('../src/main/ptys');
const { fakeWindow, settle } = require('./fake-window');
const { tempDir } = require('./helpers');

test('un archivo ocupado de la vez anterior no impide arrancar', async (t) => {
  const dir = path.join(tempDir(t), 'hooks');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'viejo.json'), '{}');
  t.mock.method(fs, 'rmSync', () => { throw Object.assign(new Error('ocupado'), { code: 'EBUSY' }); });
  const server = new HookServer(dir, () => {});
  await server.start();
  t.after(() => server.stop());
  t.mock.restoreAll();
  assert.ok(server.port > 0);
  assert.ok(fs.existsSync(server.settingsFile('t1', {}))); // y las sesiones tienen sus avisos
});

test('si el arranque falla, se dice y la app se cierra (no se queda abierta sin ventana)', async (t) => {
  const logs = path.join(tempDir(t), 'logs');
  const seen = [];
  const deps = {
    app: { exit: (code) => seen.push(['sale', code]) },
    dialog: { showErrorBox: (title, text) => seen.push(['aviso', title, text]) },
    logsDir: () => logs,
  };
  await boot(async () => { seen.push(['arranca']); }, deps);
  assert.deepEqual(seen, [['arranca']]);
  seen.length = 0;
  for (const fail of [async () => { throw new Error('puerto ocupado'); }, () => { throw new Error('puerto ocupado'); }]) {
    seen.length = 0;
    await boot(fail, deps);
    assert.deepEqual(seen.map(([what]) => what), ['aviso', 'sale']);
    assert.ok(seen[0][2].includes('puerto ocupado') && seen[0][2].includes(logs));
    assert.equal(seen[1][1], 1);
    // Escrito en el acto: la app se cierra justo después.
    assert.match(fs.readFileSync(path.join(logs, 'fallo-al-arrancar.log'), 'utf8'), /Error: puerto ocupado[\s\S]* at /);
  }
  // Aunque no se pueda apuntar en el registro.
  seen.length = 0;
  await boot(async () => { throw new Error('x'); }, { ...deps, logsDir: () => { throw new Error('sin carpeta'); } });
  assert.deepEqual(seen.map(([what]) => what), ['aviso', 'sale']);
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.match(main, /app\.whenReady\(\)\.then\(\(\) => boot\(start, \{/);
});

test('si la interfaz se cae, se cierran las sesiones y después se recarga, con un aviso', async () => {
  const steps = [];
  const scene = fakeWindow({ onCrash: async () => { await settle(); steps.push(`sesiones cerradas, recargas: ${scene.state.reloads}`); } });
  const { wm, state, win } = scene;
  assert.equal(wm.takeCrash(), false);
  wm.setBusy(2);
  win.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 5 });
  await settle();
  await settle();
  assert.deepEqual(steps, ['sesiones cerradas, recargas: 0']);
  assert.equal(state.reloads, 1);
  assert.match(state.logs[0], /se ha caído: crashed/);
  assert.equal(wm.takeCrash(), true); // la interfaz lo cuenta al volver…
  assert.equal(wm.takeCrash(), false); // …una vez
  assert.equal(state.questions.length, 0);
  // Cerrar la app no es una caída.
  win.webContents.emit('render-process-gone', {}, { reason: 'clean-exit', exitCode: 0 });
  await settle();
  assert.equal(state.reloads, 1);
});

test('con la interfaz caída se puede cerrar la app: no se le pide nada a una ventana que no contesta', async () => {
  let sessionsClosed = null;
  const { wm, state, win } = fakeWindow({ onCrash: () => new Promise((resolve) => { sessionsClosed = resolve; }) });
  wm.setBusy(1);
  state.answers = [0];
  wm.close(); // «Guardar estado y cerrar»…
  await settle();
  win.webContents.emit('render-process-gone', {}, { reason: 'oom', exitCode: 1 }); // …y se cae mientras guarda
  wm.close();
  assert.equal(state.closed, 1);
  assert.equal(state.questions.length, 1);
  sessionsClosed();
  await settle();
  assert.equal(state.reloads, 0); // la ventana ya no está
  assert.ok(!state.logs.some((line) => /no se ha podido recargar/.test(line)), state.logs.join('; '));
});

test('si se cae una y otra vez, deja de recargarse sola y pregunta', async () => {
  let at = 0;
  const { state, win } = fakeWindow({ now: () => at });
  const crash = async () => { win.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 }); await settle(); };
  for (let i = 0; i < 3; i += 1) { await crash(); at += 1000; }
  assert.deepEqual([state.reloads, state.questions.length], [3, 0]);
  state.answers = [0, 1];
  await crash(); // volver a intentarlo
  assert.deepEqual(state.questions[0].buttons, ['Volver a intentarlo', 'Cerrar ClaudHome']);
  assert.match(state.questions[0].detail, /conversaciones están guardadas/);
  assert.equal(state.reloads, 4);
  for (let i = 0; i < 4; i += 1) { at += 1000; await crash(); } // otras tres veces sola, y a la cuarta pregunta
  assert.deepEqual([state.questions.length, state.closed, state.reloads], [2, 1, 7]); // cerrar
});

test('unas caídas de hace tiempo no cuentan para el límite', async () => {
  let at = 0;
  const { state, win } = fakeWindow({ now: () => at });
  for (let i = 0; i < 8; i += 1) {
    win.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
    await settle();
    at += 4 * 60 * 1000;
  }
  assert.deepEqual([state.reloads, state.questions.length], [8, 0]);
});

test('cerrar todas las sesiones espera a que salgan, en la cola de cada una', async () => {
  const procs = [];
  const pty = { spawn: () => { const proc = { pid: 1, onData() {}, onExit(fn) { proc.exit = fn; }, kill() { setTimeout(() => { proc.out = true; proc.exit({ exitCode: 1 }); }, 10); } }; procs.push(proc); return proc; } };
  const ptys = createPtys({ pty, send() {}, log() {}, label: (id) => id });
  for (const id of ['t1', 't1:sh', 't2']) ptys.spawn(id, 'x', [], { cols: 80, rows: 24, cwd: 'C:\\x', env: {} });
  const closing = ptys.closeAll();
  const next = ptys.inOrder('t2', () => ptys.has('t2')); // lo que se pida después espera
  await closing;
  assert.ok(procs.every((proc) => proc.out));
  assert.equal(await next, false);
});

test('una sesión que se estaba abriendo al caerse la interfaz también se cierra', async () => {
  const procs = [];
  const pty = { spawn: () => { const proc = { pid: 1, onData() {}, onExit(fn) { proc.exit = fn; }, kill() { proc.out = true; proc.exit({ exitCode: 1 }); } }; procs.push(proc); return proc; } };
  const ptys = createPtys({ pty, send() {}, log() {}, label: (id) => id });
  let ready;
  ptys.inOrder('t1', async () => { // se prepara antes de lanzarla (git, el contexto…)
    await new Promise((resolve) => { ready = resolve; });
    ptys.spawn('t1', 'x', [], { cols: 80, rows: 24, cwd: 'C:\\x', env: {} });
  });
  await settle();
  const closing = ptys.closeAll();
  ready();
  await closing;
  assert.deepEqual(procs.map((proc) => proc.out), [true]);
  assert.equal(ptys.has('t1'), false);
});

test('si la interfaz no se puede cargar, la app no arranca a medias', async () => {
  const fail = () => Promise.reject(new Error('ERR_FILE_NOT_FOUND'));
  await assert.rejects(fakeWindow({ load: fail }).created, /ERR_FILE_NOT_FOUND/);
  assert.equal(await fakeWindow({ load: async () => 'cargada' }).created, undefined);
  // Si es porque se ha caído mientras cargaba, ya se está recargando.
  let reject;
  const scene = fakeWindow({ load: () => new Promise((_resolve, no) => { reject = no; }) });
  scene.win.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 5 });
  reject(new Error('ERR_ABORTED'));
  await scene.created;
  await settle();
  assert.equal(scene.state.reloads, 1);
  // Y si se cierra antes de terminar de cargar, no es un fallo.
  const early = fakeWindow({ load: () => new Promise((_resolve, no) => { reject = no; }) });
  early.win.close();
  reject(new Error('ERR_ABORTED'));
  await early.created;
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8'), /\n {4}await wm\.create\(\);/);
});

test('la interfaz cuenta la recarga y main.js cierra las sesiones', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');
  // …y cancela el inicio de sesión de una cuenta que estuviera abierto (la interfaz nueva no sabría cuál es).
  assert.match(read('main/main.js'), /onCrash: \(\) => \{\s+if \(workflow\) workflow\.closeAll\(\);[^\n]*\n\s+if \(profiles\) profiles\.cancelAll\(\);[^\n]*\n\s+return ptys\.closeAll\(\);/);
  assert.match(read('main/ipc.js'), /crashed: wm\.takeCrash\(\)/);
  assert.match(read('renderer/renderer.js'), /info\.crashed/);
});
