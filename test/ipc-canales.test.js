// Los canales de ipc.js por lo que hacen: registerIpc con un ipcMain de mentira que guarda los
// manejadores y piezas de mentira (test/fakes.js). Sustituye a comprobaciones que leían ipc.js como texto.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { registerIpc } = require('../src/main/ipc');
const { Tabs } = require('../src/main/tabs');
const { fakes } = require('./fakes');
const { tempDir } = require('./helpers');

const DEPS = ['store', 'wm', 'ptys', 'pasteboard', 'hookServer', 'contexts', 'logger', 'sessions', 'codex', 'codexState',
  'review', 'style', 'limits', 'systemUsage', 'web', 'previewer', 'netlog', 'updater', 'optimizeHints', 'narrator', 'workflow',
  'planTracker', 'ideas', 'powerStats', 'reviewGit', 'profiles', 'instructions', 'autoBackground', 'models', 'shellChanges',
  'guardKeys', 'app', 'dialog', 'shell', 'clipboard'];

function setup(t, { answers = {}, props = {}, deps = {} } = {}) {
  const handlers = new Map();
  const listeners = new Map();
  const ipcMain = { handle: (channel, fn) => handlers.set(channel, fn), on: (channel, fn) => listeners.set(channel, fn) };
  const f = fakes(DEPS, answers, props);
  const p = f.parts;
  const tabs = new Tabs();
  const dir = tempDir(t);
  registerIpc({
    electron: { app: p.app, ipcMain, dialog: p.dialog, Notification: function Notification() {}, clipboard: p.clipboard, shell: p.shell },
    DEV: false, tabs, logsDir: () => path.join(dir, 'logs'), appLog: () => {}, send: () => {},
    shellList: () => [], createPty: async (o) => ({ ok: true, made: o.id }), sessionSettings: () => ({}), restartToUpdate: () => {},
    gitHere: async () => null, maybeInterrupted: async () => {},
    ...Object.fromEntries(['store', 'wm', 'ptys', 'pasteboard', 'hookServer', 'contexts', 'logger', 'sessions', 'codex', 'codexState',
      'review', 'style', 'limits', 'systemUsage', 'web', 'previewer', 'netlog', 'updater', 'optimizeHints', 'narrator', 'workflow',
      'planTracker', 'ideas', 'powerStats', 'reviewGit', 'profiles', 'instructions', 'autoBackground', 'models', 'shellChanges', 'guardKeys']
      .map((name) => [name, p[name]])),
    ...deps,
  });
  const event = {};
  const invoke = (channel, ...args) => {
    assert.ok(handlers.has(channel), `no hay manejador de ${channel}`);
    return handlers.get(channel)(event, ...args);
  };
  const emit = (channel, ...args) => {
    assert.ok(listeners.has(channel), `nadie escucha ${channel}`);
    return listeners.get(channel)(event, ...args);
  };
  return { ...f, tabs, dir, invoke, emit, handlers, listeners };
}

// ── Pestañas: abrir y cerrar pasan por su cola ───────────────────────

test('abrir una pestaña pasa por su cola (ptys.inOrder) y arranca con lo pedido', async (t) => {
  const s = setup(t, { answers: { 'ptys.inOrder': (id, fn) => fn() } });
  assert.deepEqual(await s.invoke('pty:create', { id: 't1', cwd: 'C:/p' }), { ok: true, made: 't1' });
  assert.equal(s.of('ptys.inOrder')[0][0], 't1');
  // Si falla, se dice sin romper la interfaz.
  const broken = setup(t, { answers: { 'ptys.inOrder': () => Promise.reject(new Error('sin terminal')) } });
  assert.deepEqual(await broken.invoke('pty:create', { id: 't1' }), { ok: false, error: 'No se pudo iniciar: sin terminal' });
});

test('cerrar una pestaña: que no espere a sus fichas, y en su cola, por orden, se para y se olvida todo', async (t) => {
  let freeKill;
  let freeForget;
  const queued = [];
  const s = setup(t, {
    answers: {
      'ptys.inOrder': (id, fn) => { queued.push(id); return fn(); },
      'ptys.kill': () => new Promise((resolve) => { freeKill = resolve; }),
      'contexts.forget': () => new Promise((resolve) => { freeForget = resolve; }),
    },
  });
  s.tabs.ensure('t1');
  const closing = s.invoke('pty:kill', 't1');
  assert.deepEqual(s.order(['contexts.hurry', 'ptys.']), ['contexts.hurry', 'ptys.inOrder', 'ptys.kill']); // hurry, antes de la cola
  assert.deepEqual(queued, ['t1']);
  freeKill();
  await new Promise(setImmediate);
  assert.deepEqual(s.order(['hookServer.forget', 'shellChanges.forget', 'contexts.forget']), ['hookServer.forget', 'shellChanges.forget', 'contexts.forget']);
  assert.ok(s.tabs.get('t1'), 'la pestaña se olvida después de su contexto');
  freeForget();
  await closing;
  assert.equal(s.tabs.get('t1'), undefined);
  // Y todo, de esa pestaña.
  for (const key of ['contexts.hurry', 'ptys.kill', 'hookServer.forget', 'shellChanges.forget', 'contexts.forget']) assert.deepEqual(s.of(key), [['t1']], key);
});

test('cerrar la terminal extra solo para su proceso: la pestaña y su sesión siguen', async (t) => {
  const s = setup(t, { answers: { 'ptys.inOrder': (id, fn) => fn() } });
  s.tabs.ensure('t1');
  await s.invoke('pty:kill', 't1:sh');
  assert.deepEqual(s.of('ptys.kill'), [['t1:sh']]);
  for (const key of ['contexts.hurry', 'hookServer.forget', 'shellChanges.forget', 'contexts.forget']) assert.deepEqual(s.of(key), [], key);
  assert.ok(s.tabs.get('t1'));
});

// ── La ventana ───────────────────────────────────────────────────────

test('al recargarse tras una caída, la interfaz se entera (app:info)', async (t) => {
  const s = setup(t, { answers: { 'wm.takeCrash': { at: 1, count: 2 }, 'app.getVersion': '9.9.9', 'sessions.findClaude': 'claude.exe' } });
  const info = await s.invoke('app:info');
  assert.deepEqual(info.crashed, { at: 1, count: 2 });
  assert.equal(info.version, '9.9.9');
  assert.equal(info.claudeFound, true);
});

test('el título de la terminal dice desde cuándo está quieto Claude (session:resting)', (t) => {
  const s = setup(t);
  const tab = s.tabs.ensure('t1');
  const before = Date.now();
  s.emit('session:resting', 't1', true);
  assert.ok(tab.restingAt >= before);
  s.emit('session:resting', 't1', 'sí'); // solo true cuenta
  assert.equal(tab.restingAt, null);
  s.emit('session:resting', 'otra', true); // una pestaña que no existe, nada
});

test('en una pregunta, Intro elige el botón pedido solo si existe; si no, el primero', async (t) => {
  const s = setup(t, { answers: { 'dialog.showMessageBox': async () => ({ response: 1 }) } });
  const buttons = ['Borrar', 'Dejarla'];
  assert.equal(await s.invoke('dialog:choose', { message: '¿Borrar?', buttons, defaultId: 1 }), 1);
  for (const defaultId of [undefined, -1, 2, 1.5, '1']) await s.invoke('dialog:choose', { message: 'x', buttons, defaultId });
  const asked = s.of('dialog.showMessageBox').map(([, o]) => o.defaultId);
  assert.deepEqual(asked, [1, 0, 0, 0, 0, 0]);
  const [, o] = s.of('dialog.showMessageBox')[0];
  assert.equal(o.cancelId, 1); // Esc, el último
});

// ── Abrir archivos: solo lo que no ejecuta nada ──────────────────────

test('desde la interfaz solo se abre lo que no ejecuta nada; lo demás se enseña en su carpeta', (t) => {
  const s = setup(t);
  const doc = path.join(s.dir, 'informe.pdf');
  const script = path.join(s.dir, 'instalar.bat');
  fs.writeFileSync(doc, '%PDF-1.4');
  fs.writeFileSync(script, 'echo hola');
  s.emit('shell:openPath', doc);
  s.emit('shell:openPath', script);
  s.emit('shell:openPath', 'https://example.com/a');
  s.emit('shell:openPath', { path: script }); // no es una ruta
  assert.deepEqual(s.of('shell.openPath'), [[doc]]);
  assert.deepEqual(s.of('shell.showItemInFolder'), [[script]]);
  assert.deepEqual(s.of('shell.openExternal'), [['https://example.com/a']]);
});

test('«abrir el Log»: el archivo de hoy si se puede abrir; si no, la carpeta de registros', (t) => {
  const logs = (dir) => path.join(dir, 'logs');
  const today = path.join(tempDir(t), 'log-hoy.txt');
  fs.writeFileSync(today, 'x');
  const withFile = setup(t, { answers: { 'netlog.todayFile': today } });
  withFile.emit('netlog:openFile');
  assert.deepEqual(withFile.of('shell.openPath'), [[today]]);
  const none = setup(t, { answers: { 'netlog.todayFile': null } });
  none.emit('netlog:openFile');
  assert.deepEqual(none.of('shell.openPath'), [[logs(none.dir)]]);
  assert.ok(fs.existsSync(logs(none.dir)), 'la carpeta se crea si no estaba');
});
