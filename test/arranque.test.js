// Arrancar y reiniciar la sesión de una pestaña: un solo Claude por pestaña (src/main/ptys.js y
// src/renderer/ui/lifecycle.js) y que un arranque fallido no la desligue de su conversación.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { createPtys } = require('../src/main/ptys');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'lifecycle.js')).href);
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// ── El proceso principal ──

// Un node-pty de mentira. exits: si al cerrarlo sale (y avisa).
function fakePty({ exits = true } = {}) {
  const procs = [];
  return {
    procs,
    spawn() {
      const proc = { pid: 1000 + procs.length, kills: 0, onData() {}, onExit(fn) { proc.exit = fn; }, write() {}, resize() {},
        kill() { proc.kills += 1; if (exits) setTimeout(() => proc.exit({ exitCode: 1 }), 5); } };
      procs.push(proc);
      return proc;
    },
  };
}
const options = { cols: 80, rows: 24, cwd: 'C:\\x', env: {} };
const quiet = { send: () => {}, log: () => {}, label: (id) => id };

test('lo que se pide para una pestaña se hace de uno en uno y en orden; otra pestaña no espera', async () => {
  const ptys = createPtys({ pty: fakePty(), ...quiet });
  const steps = [];
  const task = (name, ms, fail = false) => async () => { steps.push(`${name} empieza`); await pause(ms); steps.push(`${name} acaba`); if (fail) throw new Error(name); return name; };
  const a = ptys.inOrder('t1', task('abrir', 30));
  const b = ptys.inOrder('t1', task('cerrar', 1, true));
  const c = ptys.inOrder('t1', task('abrir otra vez', 1));
  const d = ptys.inOrder('t2', task('la otra pestaña', 1));
  assert.equal(await d, 'la otra pestaña');
  assert.equal(await a, 'abrir');
  await assert.rejects(b, /cerrar/); // un fallo no para la cola
  assert.equal(await c, 'abrir otra vez');
  assert.deepEqual(steps.filter((s) => !s.startsWith('la otra')), ['abrir empieza', 'abrir acaba', 'cerrar empieza', 'cerrar acaba', 'abrir otra vez empieza', 'abrir otra vez acaba']);
});

test('dos arranques a la vez dejan un solo proceso', async () => {
  const pty = fakePty();
  const ptys = createPtys({ pty, ...quiet });
  const create = () => ptys.inOrder('t1', async () => { await ptys.kill('t1'); await pause(10); ptys.spawn('t1', 'claude.exe', [], options); });
  await Promise.all([create(), create(), create()]);
  assert.equal(pty.procs.length, 3);
  assert.deepEqual(pty.procs.map((p) => p.kills), [1, 1, 0]); // los dos primeros, cerrados
});

test('no se abre otro Claude mientras el anterior siga vivo', async () => {
  const pty = fakePty({ exits: false });
  let living = true;
  const forced = [];
  const ptys = createPtys({ pty, ...quiet, wait: 20, alive: () => living, force: async (pid) => { forced.push(pid); } });
  ptys.spawn('t1', 'claude.exe', [], options);
  assert.equal(await ptys.kill('t1'), false); // ni forzándolo
  assert.deepEqual(forced, [1000]);
  assert.throws(() => ptys.spawn('t1', 'claude.exe', [], options), /todavía se está cerrando/);
  assert.equal(pty.procs.length, 1);
  // Cuando por fin termina (aunque node-pty no avise), se puede abrir.
  living = false;
  assert.equal(await ptys.kill('t1'), true);
  ptys.spawn('t1', 'claude.exe', [], options);
  assert.equal(pty.procs.length, 2);
  // La salida del primero, si llega tarde, no borra al segundo.
  pty.procs[0].exit({ exitCode: 1 });
  assert.equal(ptys.has('t1'), true);
});

test('forzar el cierre funciona de verdad con un programa que no sale', { skip: process.platform !== 'win32' }, async () => {
  const { spawn } = require('child_process');
  const real = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const pty = { spawn: () => ({ pid: real.pid, onData() {}, onExit(fn) { real.on('exit', (code) => fn({ exitCode: code })); }, kill() { /* no hace caso */ }, write() {}, resize() {} }) };
  const ptys = createPtys({ pty, ...quiet, wait: 300 });
  ptys.spawn('t1', 'x', [], options);
  try {
    assert.equal(await ptys.kill('t1'), true);
    assert.ok(real.exitCode !== null || real.signalCode !== null);
    assert.equal(ptys.has('t1'), false);
  } finally { real.kill(); }
});

// ── Un proceso que no sale ni forzándolo (al cerrar su pestaña la app ya no lo ve) ──

// Un cierre con un proceso que no hace caso: alive() dice si sigue vivo; lo enviado a la ventana, en sent.
function stubborn({ tries = 3 } = {}) {
  const pty = fakePty({ exits: false });
  const state = { living: true, forced: [], sent: [], logs: [] };
  const ptys = createPtys({
    pty, send: (...args) => state.sent.push(args), log: (text) => state.logs.push(text), label: (id) => `«${id}»`,
    wait: 10, alive: () => state.living, force: async (pid) => { state.forced.push(pid); }, chase: { every: 15, tries },
  });
  return { pty, ptys, state };
}

test('si el proceso no sale al cerrar, se sigue insistiendo sin avisar; cuando sale, se olvida', async () => {
  const { ptys, state } = stubborn();
  ptys.spawn('t1', 'claude.exe', [], { ...options, tag: () => ({ session: 'conv', profile: 'cuenta-2' }) });
  assert.deepEqual(ptys.lingering(), []); // mientras está abierta, no es un resto
  assert.equal(await ptys.kill('t1'), false);
  assert.deepEqual(ptys.lingering(), [{ id: 't1', pid: 1000, session: 'conv', profile: 'cuenta-2' }]);
  await pause(25);
  assert.ok(state.forced.length >= 2, `se ha vuelto a forzar: ${state.forced.length}`);
  state.living = false; // por fin
  await pause(40);
  assert.equal(ptys.has('t1'), false);
  assert.deepEqual(ptys.lingering(), []);
  assert.deepEqual(state.sent.filter(([channel]) => channel === 'pty:stuck'), []);
  const forcedThen = state.forced.length;
  await pause(40);
  assert.equal(state.forced.length, forcedThen); // y no se insiste más
});

test('si no sale tras insistir, se avisa una sola vez, con el nombre de la pestaña y el número del proceso', async () => {
  const { ptys, state } = stubborn({ tries: 2 });
  ptys.spawn('t1', 'claude.exe', [], options);
  assert.equal(await ptys.kill('t1'), false);
  await pause(80);
  assert.deepEqual(state.sent.filter(([channel]) => channel === 'pty:stuck'), [['pty:stuck', 't1', { name: '«t1»', pid: 1000 }]]);
  assert.equal(state.forced.length, 3); // el del cierre y los dos de insistir
  assert.ok(state.logs.some((text) => /sigue abierto/.test(text)), state.logs.join(' | '));
  assert.equal(await ptys.kill('t1'), false); // otro intento (p. ej. al reabrirla) no repite el aviso
  await pause(80);
  assert.equal(state.sent.filter(([channel]) => channel === 'pty:stuck').length, 1);
  assert.deepEqual(ptys.lingering().map((e) => e.id), ['t1']); // sigue contando como abierto
});

test('una conversación no se retoma mientras la tenga un proceso que no ha salido', async () => {
  const { ptys, state } = stubborn();
  ptys.spawn('t1', 'claude.exe', [], { ...options, tag: () => ({ session: 'conv' }) });
  ptys.spawn('t2', 'claude.exe', [], { ...options, tag: () => ({ session: 'otra' }) });
  assert.equal(await ptys.release('conv', 't9'), null); // abierta en su pestaña: no es cosa de esto
  await ptys.kill('t1');
  assert.deepEqual(await ptys.release('conv', 't9'), { id: 't1', pid: 1000, session: 'conv' });
  assert.equal(await ptys.release('otra', 't9'), null);
  assert.equal(await ptys.release(null, 't9'), null);
  assert.equal(await ptys.release('conv', 't1'), null); // la misma pestaña ya tiene su propia espera (spawn)
  state.living = false;
  assert.equal(await ptys.release('conv', 't9'), null); // al volver a intentarlo ha salido
  assert.equal(ptys.has('t1'), false);
});

test('al salir de la app, los que no habían salido se fuerzan otra vez', async () => {
  const { ptys, state } = stubborn();
  ptys.spawn('t1', 'claude.exe', [], options);
  ptys.spawn('t2', 'claude.exe', [], options);
  await ptys.kill('t1');
  const before = state.forced.length;
  ptys.killAll();
  assert.deepEqual(state.forced.slice(before), [1000]); // solo el que no hizo caso
  await pause(60);
  assert.equal(state.forced.length, before + 1); // y ya no queda nada insistiendo
});

test('quien cierra y quien arranca tienen en cuenta los procesos que no han salido', () => {
  const read = (rel) => fs.readFileSync(path.join(__dirname, '..', 'src', rel), 'utf8');
  const main = read('main/main.js') + read('main/launch.js');
  assert.match(main, /ptys\.lingering\(\)\.some\(\(held\) => held\.profile === id\)/); // su cuenta sigue en uso
  assert.match(main, /const held = await ptys\.release\(chosen\.sessionId, o\.id\);\s+if \(held\) \{[\s\S]{0,400}return \{ ok: false, error:/);
  assert.match(main, /tag: \(\) => \(\{ session: tab\.session, profile \}\)/);
  assert.match(read('preload/preload.js'), /onPtyStuck: on\('pty:stuck'\)/);
  assert.match(read('renderer/renderer.js'), /api\.onPtyStuck\(/);
});

test('abrir, cerrar y olvidar una pestaña pasan por su cola', () => {
  const ipc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'ipc.js'), 'utf8');
  assert.match(ipc, /ptys\.inOrder\(options && options\.id, \(\) => createPty\(options\)\)/);
  const kill = ipc.slice(ipc.indexOf("ipcMain.handle('pty:kill'"), ipc.indexOf("ipcMain.handle('debug:get'"));
  assert.match(kill, /ptys\.inOrder\(id, async \(\) => \{[\s\S]*ptys\.kill\(id\)[\s\S]*await contexts\.forget\(id\)[\s\S]*tabs\.forget\(id\)/);
});

// ── La interfaz ──

test('una conversación nueva no sustituye a la de la pestaña hasta su primer mensaje', async () => {
  const { afterStart, seen } = await load();
  // La de siempre, retomada; y la primera de una pestaña.
  assert.deepEqual(afterStart('vieja', { resumed: true, sessionId: 'vieja' }, 'resume'), { sessionId: 'vieja', mode: 'resume' });
  assert.deepEqual(afterStart(null, { resumed: false, sessionId: 'n1' }, 'new'), { sessionId: 'n1', mode: 'resume' });
  assert.deepEqual(afterStart(null, { resumed: true, sessionId: 'otra' }, 'continue'), { sessionId: 'otra', mode: 'resume' });
  // No se ha encontrado la suya (p. ej., la carpeta no respondía): se vuelve a buscar la próxima vez.
  assert.deepEqual(afterStart('vieja', { resumed: false, sessionId: 'n2' }, 'resume'), { sessionId: 'vieja', mode: 'resume' });
  assert.deepEqual(afterStart('vieja', { resumed: false, sessionId: 'n2' }, 'continue'), { sessionId: 'vieja', mode: 'resume' });
  // Has pedido una nueva: si se reinicia antes de escribirle, vuelve a ser una nueva.
  assert.deepEqual(afterStart('vieja', { resumed: false, sessionId: 'n3' }, 'new'), { sessionId: 'vieja', mode: 'new' });
  // Con el primer mensaje, la nueva ya es la de la pestaña.
  const view = { mode: 'new', tab: { sessionId: 'vieja' } };
  assert.equal(seen(view, { event: 'PreToolUse', sessionId: 'n3' }), false);
  assert.equal(seen(view, { event: 'UserPromptSubmit' }), false);
  assert.deepEqual([view.mode, view.tab.sessionId], ['new', 'vieja']);
  assert.equal(seen(view, { event: 'UserPromptSubmit', sessionId: 'n3' }), true);
  assert.deepEqual([view.mode, view.tab.sessionId], ['resume', 'n3']);
  assert.equal(seen(view, { event: 'Stop', sessionId: 'n3' }), false); // nada que guardar
  assert.equal(seen(view, { event: 'Stop', sessionId: 'n4' }), true); // tras /clear
});

test('si no se puede retomar la conversación, Intro lo vuelve a intentar y N empieza otra', async () => {
  const { afterExit, keyAfterExit } = await load();
  const view = { resumed: true, startedAt: 1000, exited: true };
  const failed = afterExit(view, 1, 5000);
  assert.equal(failed.failed, true);
  assert.match(failed.text, /Intro para volver a intentarlo/);
  assert.match(failed.text, /N para empezar una nueva/);
  for (const normal of [afterExit(view, 0, 5000), afterExit(view, 1, 60000), afterExit({ ...view, resumed: false }, 1, 5000)]) {
    assert.equal(normal.failed, false);
    assert.match(normal.text, /Pulsa Intro para retomarla/);
  }
  assert.equal(keyAfterExit({ exited: true, resumeFailed: true }, '\r'), 'again');
  assert.equal(keyAfterExit({ exited: true, resumeFailed: true }, 'n'), 'new');
  assert.equal(keyAfterExit({ exited: true, resumeFailed: true }, 'N'), 'new');
  assert.equal(keyAfterExit({ exited: true, resumeFailed: true }, 'no'), null); // texto pegado
  assert.equal(keyAfterExit({ exited: true, resumeFailed: false }, '\r'), 'again');
  assert.equal(keyAfterExit({ exited: true, resumeFailed: false }, 'n'), null);
  assert.equal(keyAfterExit({ exited: false, resumeFailed: true }, '\r'), null);
});

// Una pestaña de mentira cuyo cierre tarda lo que se diga.
function tabScene() {
  const view = { started: true, exited: false, mode: 'resume', run: 1, resets: 0 };
  const starts = [];
  const closes = [];
  const actions = (extra = {}) => ({
    kill: () => new Promise((resolve) => { closes.push(resolve); }),
    exists: () => true,
    reset: () => { view.resets += 1; },
    start: () => { starts.push(view.mode); view.started = true; },
    ...extra,
  });
  return { view, starts, closes, actions };
}

test('mientras se cierra para reiniciarse, abrir la pestaña no arranca otro Claude', async () => {
  const { restart, canStart } = await load();
  const { view, starts, closes, actions } = tabScene();
  assert.equal(canStart(view), false);
  const restarting = restart(view, actions());
  assert.equal(view.started, false);
  assert.equal(canStart(view), false); // aquí arrancaba el segundo
  closes[0]();
  await restarting;
  assert.deepEqual([starts.length, view.resets], [1, 1]);
  assert.equal(canStart({ started: false, exited: false }), true);
  assert.equal(canStart({ started: false, exited: true }), false);
});

test('si se cruzan dos reinicios, arranca uno solo y con lo que pidió cada uno', async () => {
  const { restart } = await load();
  for (const order of [[0, 1], [1, 0]]) {
    const { view, starts, closes, actions } = tabScene();
    const all = [
      restart(view, actions({ prepare: () => { view.mode = 'new'; } })), // conversación nueva
      restart(view, actions()), // otro modelo
    ];
    for (const i of order) { closes[i](); await all[i]; }
    assert.deepEqual(starts, ['new'], `orden ${order}`);
    assert.equal(view.resets, 1);
  }
});

test('lo que conteste un arranque que ya se ha sustituido no cuenta, y una pestaña cerrada no se reinicia', async () => {
  const { restart } = await load();
  const { view, starts, closes, actions } = tabScene();
  const before = view.run;
  const restarting = restart(view, actions({ exists: () => false }));
  assert.notEqual(view.run, before); // startClaude compara este número al recibir la respuesta
  closes[0]();
  await restarting;
  assert.deepEqual(starts, []);
  const sessions = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'sessions.js'), 'utf8');
  assert.match(sessions, /if \(view\.run !== run\) return;/);
});

// Dos pestañas nuevas que eligen «Continuar» en la misma carpeta a la vez (la interfaz aún no sabe
// qué conversación ha elegido la otra): solo una se la queda.
test('una conversación que está arrancando en una pestaña no la arranca otra a la vez', () => {
  const ptys = createPtys({ pty: fakePty(), ...quiet });
  assert.equal(ptys.claim('conv', 't1'), true);
  assert.equal(ptys.claim('conv', 't1'), true); // la misma, otra vez
  assert.equal(ptys.claim('conv', 't2'), false);
  assert.equal(ptys.claim('otra', 't2'), true);
  assert.equal(ptys.claim(null, 't3'), true); // sin conversación no hay nada que reservar
  ptys.unclaim('t1');
  assert.equal(ptys.claim('conv', 't3'), true);
  const main = ['main.js', 'launch.js'].map((name) => fs.readFileSync(path.join(__dirname, '..', 'src', 'main', name), 'utf8')).join('\n');
  assert.match(main, /if \(!ptys\.claim\(chosen\.sessionId, o\.id\)\) return \{ ok: false, error:/);
  assert.match(main, /finally \{\s+startingWith\.delete\(o && o\.id\);\s+deps\.ptys\.unclaim\(o && o\.id\);/);
  // Lo que llega de una pestaña ya olvidada (cerrada, con su proceso aún vivo) no se apunta a la cuenta en uso.
  assert.match(main, /if \(tab\.profile\) limits\.fromStatus\(data, tab\.profile, /);
});

// La otra mitad: la primera pestaña ya ha arrancado (y soltado su reserva) cuando la segunda, que
// eligió antes de saberlo, llega a pedir la misma conversación.
test('una conversación abierta en una pestaña no se arranca en otra', async () => {
  const pty = fakePty();
  const ptys = createPtys({ pty, ...quiet });
  const session = { t1: 'conv' };
  ptys.spawn('t1', 'claude.exe', [], { ...options, tag: () => ({ session: session.t1 }) });
  assert.deepEqual(ptys.holder('conv', 't2'), { id: 't1', pid: 1000 });
  assert.equal(ptys.holder('conv', 't1'), null); // ella misma (al reiniciarse) sí
  assert.equal(ptys.holder('otra', 't2'), null);
  assert.equal(ptys.holder(null, 't2'), null);
  session.t1 = 'nueva'; // tras un /clear ya no la tiene
  assert.equal(ptys.holder('conv', 't2'), null);
  session.t1 = 'conv';
  await ptys.kill('t1');
  assert.equal(ptys.holder('conv', 't2'), null); // cerrada
  const main = ['main.js', 'launch.js'].map((name) => fs.readFileSync(path.join(__dirname, '..', 'src', 'main', name), 'utf8')).join('\n');
  assert.match(main, /if \(ptys\.holder\(chosen\.sessionId, o\.id\)\) return \{ ok: false, error:/);
});

test('justo antes de arrancar se vuelve a mirar que nadie más tenga la conversación', () => {
  const main = ['main.js', 'launch.js'].map((name) => fs.readFileSync(path.join(__dirname, '..', 'src', 'main', name), 'utf8')).join('\n');
  // (Entre la primera comprobación y el arranque hay esperas: otra pestaña puede haber pasado a tenerla.)
  assert.match(main, /if \(ptys\.holder\(chosen\.sessionId, o\.id\)\) \{\s+appLog\([^\n]+\n\s+return \{ ok: false, error: [^\n]+\n\s+\}\n\s*tab\.session = chosen\.sessionId;[^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*ptys\.spawn\(o\.id, cmd\.file/);
});
