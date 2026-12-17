// Las piezas que main.js crea y une, por lo que hacen: el git local de SuperPowers (git-here.js), el
// entorno de los ayudantes y el uso de una cuenta (account-env.js), lo que llega a varias piezas a la vez
// (session-events.js), el cierre (shutdown.js) y cuándo se actualiza Codex (codex-update.js). Sustituyen
// a comprobaciones que leían main.js como texto; lo que es forma de main.js está en main-forma.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createGitHere } = require('../src/main/git-here');
const { createHelperEnv, createInUse, PAID } = require('../src/main/account-env');
const { ptyEvents, shellFound, reviewEvents } = require('../src/main/session-events');
const { quitApp, afterCrash } = require('../src/main/shutdown');
const { updateEnabled } = require('../src/main/codex-update');
const { describeLeft } = require('../src/main/git-init');
const { Tabs } = require('../src/main/tabs');
const { fakes } = require('./fakes');
const { tempDir } = require('./helpers');

// ── El git local de SuperPowers (git-here.js) ────────────────────────

function gitSetup({ usable = true, reviewOn = false, outside = null, made = { state: 'created' } } = {}) {
  const tabs = new Tabs();
  const sent = [];
  const logs = [];
  const calls = [];
  const git = {
    ensureRepo: async (folder, opts) => { calls.push(['ensureRepo', folder, opts.label]); return made; },
    describeLeft,
    isGitRepo: (folder) => { calls.push(['isGitRepo', folder]); return true; },
    outsidePhoto: async (file) => { calls.push(['outsidePhoto', file]); return outside; },
    unsuitable: () => null,
    networkDrives: async () => [],
  };
  const tools = createGitHere({ tabs, codexState: { usable: () => usable }, review: () => ({ enabled: reviewOn }), log: (s) => logs.push(s), send: (...a) => sent.push(a), label: (id) => `«${id}»`, git });
  return { tabs, sent, logs, calls, tools };
}

test('crear el git local dice con palabras sencillas qué carpetas se quedan fuera y si ya es un repositorio', async () => {
  const g = gitSetup({ made: { state: 'created', excluded: ['a', 'b'], unchecked: ['c'], left: ['dist'] } });
  const res = await g.tools.powerGit('C:/p', 'Codex asesora');
  assert.deepEqual(res, { state: 'created', reason: '', excluded: 2, unchecked: 1, left: describeLeft(['dist']), repo: true });
  assert.deepEqual(g.calls.slice(0, 2), [['ensureRepo', 'C:/p', 'Codex asesora'], ['isGitRepo', 'C:/p']]);
  // Si no se crea, se apunta por qué.
  const no = gitSetup({ made: { state: 'skipped', reason: 'es una unidad de red' } });
  assert.equal((await no.tools.powerGit('C:/q')).left, '');
  assert.match(no.logs[0], /git local de SuperPowers en C:\/q: no se crea \(es una unidad de red\)/);
});

test('«Crear git aquí» solo con SuperPowers encendido en la pestaña y Codex disponible', async () => {
  const g = gitSetup();
  assert.equal((await g.tools.gitHere('t1')).state, 'failed'); // no hay pestaña
  Object.assign(g.tabs.ensure('t1'), { folder: 'C:/p' });
  assert.match((await g.tools.gitHere('t1')).reason, /SuperPowers/);
  g.tabs.get('t1').superpowers = true;
  assert.equal((await g.tools.gitHere('t1')).state, 'created');
  assert.deepEqual(g.calls[0], ['ensureRepo', 'C:/p', 'SuperPowers']);
  const off = gitSetup({ usable: false });
  Object.assign(off.tabs.ensure('t1'), { folder: 'C:/p', superpowers: true });
  assert.match((await off.tools.gitHere('t1')).reason, /Codex no está disponible/);
});

test('un cambio en una carpeta que quedó fuera del git se dice una vez por pestaña y carpeta, y solo si Codex revisa', async () => {
  const g = gitSetup({ outside: { folder: 'dist' } });
  Object.assign(g.tabs.ensure('t1'), { folder: 'C:/p', superpowers: true });
  await g.tools.tellLeftOut('t1', 'dist/a.js', 'C:/p');
  await g.tools.tellLeftOut('t1', 'dist/b.js', 'C:/p');
  assert.deepEqual(g.sent, [['git:left', 't1', { folder: 'dist' }]]);
  assert.deepEqual(g.calls[0], ['outsidePhoto', path.resolve('C:/p', 'dist/a.js')]);
  // Otra pestaña, otra vez.
  Object.assign(g.tabs.ensure('t2'), { folder: 'C:/p', superpowers: true });
  await g.tools.tellLeftOut('t2', 'dist/a.js');
  assert.equal(g.sent.length, 2);
  // Sin SuperPowers ni «Codex asesora», o sin Codex, ni se mira.
  const quiet = gitSetup({ outside: { folder: 'dist' } });
  Object.assign(quiet.tabs.ensure('t1'), { folder: 'C:/p' });
  assert.equal(quiet.tools.tellLeftOut('t1', 'dist/a.js'), undefined);
  const advised = gitSetup({ outside: { folder: 'dist' }, reviewOn: true });
  Object.assign(advised.tabs.ensure('t1'), { folder: 'C:/p' });
  await advised.tools.tellLeftOut('t1', 'dist/a.js');
  assert.equal(advised.sent.length, 1, 'con «Codex asesora» sí');
  const noCodex = gitSetup({ usable: false, outside: { folder: 'dist' } });
  Object.assign(noCodex.tabs.ensure('t1'), { folder: 'C:/p', superpowers: true });
  assert.equal(noCodex.tools.tellLeftOut('t1', 'dist/a.js'), undefined);
});

test('crear git aquí no se ofrece en una carpeta que no se puede leer', async (t) => {
  const g = gitSetup();
  assert.equal(await g.tools.gitUnsuitable(path.join(tempDir(t), 'no-existe')), 'no se puede leer la carpeta');
  assert.equal(await g.tools.gitUnsuitable(tempDir(t)), null);
});

// ── El entorno de los ayudantes y el uso de una cuenta (account-env.js) ──

test('los ayudantes preguntan con la cuenta que se les dice, sin claves de API; si esa cuenta ya no está, no preguntan', () => {
  const asked = [];
  const profiles = { envOf: (id) => { asked.push(id); return id === 'quitada' ? null : { CLAUDE_CONFIG_DIR: `C:/cuentas/${id}` }; } };
  const childEnv = (extra) => ({ PATH: 'C:/bin', ANTHROPIC_API_KEY: 'x', CLAUDE_CODE_USE_BEDROCK: '1', ...extra });
  const env = createHelperEnv({ profiles: () => profiles, childEnv });
  const own = env('cuenta-2');
  assert.equal(own.CLAUDE_CONFIG_DIR, 'C:/cuentas/cuenta-2');
  assert.equal(own.NoDefaultCurrentDirectoryInExePath, '1');
  for (const name of PAID) assert.equal(name in own, false, name);
  assert.equal(env('quitada'), null);
  assert.deepEqual(asked, ['cuenta-2', 'quitada']);
  // Antes de crear los perfiles, la cuenta de siempre.
  const early = createHelperEnv({ profiles: () => null, childEnv })();
  assert.equal(early.PATH, 'C:/bin');
  assert.equal('CLAUDE_CONFIG_DIR' in early, false);
});

test('una cuenta sigue en uso mientras arranca, mientras tiene una pestaña con proceso y mientras un proceso no ha salido', () => {
  const tabs = new Tabs();
  const startingWith = new Map();
  const running = new Set();
  const lingering = [];
  const inUse = createInUse({ startingWith, tabs, ptys: { has: (id) => running.has(id), lingering: () => lingering } });
  assert.equal(inUse('cuenta-2'), false);
  startingWith.set('t1', 'cuenta-2');
  assert.equal(inUse('cuenta-2'), true);
  startingWith.clear();
  tabs.ensure('t2').profile = 'cuenta-2';
  assert.equal(inUse('cuenta-2'), false, 'una pestaña sin proceso no la usa');
  running.add('t2');
  assert.equal(inUse('cuenta-2'), true);
  running.clear();
  lingering.push({ profile: 'cuenta-2' });
  assert.equal(inUse('cuenta-2'), true, 'la de una pestaña ya cerrada cuyo proceso no ha salido');
  assert.equal(inUse('cuenta-3'), false);
});

// ── Lo que llega a varias piezas a la vez (session-events.js) ────────

test('si sale el proceso de Claude de una pestaña, lo saben el panel, el plan (con el turno abierto o no) y los demás', () => {
  const f = fakes(['narrator', 'planTracker', 'autoBackground', 'shellChanges']);
  const sent = [];
  const turnsOpen = new Set(['t1']);
  const onPty = ptyEvents({ send: (...a) => sent.push(a), turnsOpen, parts: () => f.parts });
  onPty('pty:exit', 't1', 0);
  assert.deepEqual(f.order(), ['narrator.exited', 'planTracker.exited', 'autoBackground.forget', 'shellChanges.forget']);
  for (const key of ['narrator.exited', 'autoBackground.forget', 'shellChanges.forget']) assert.deepEqual(f.of(key), [['t1']], key);
  assert.deepEqual(f.of('planTracker.exited'), [['t1', true]]); // con el turno abierto: quedó a medias
  assert.equal(turnsOpen.has('t1'), false);
  // Con el turno ya cerrado, el plan no queda a medias.
  onPty('pty:exit', 't1', 0);
  assert.deepEqual(f.of('planTracker.exited')[1], ['t1', false]);
  // La terminal extra y los demás canales solo pasan a la interfaz.
  onPty('pty:exit', 't1:sh', 0);
  onPty('pty:data', 't1', 'hola');
  assert.equal(f.of('narrator.exited').length, 2);
  assert.deepEqual(sent.map((a) => a[0]), ['pty:exit', 'pty:exit', 'pty:exit', 'pty:data']);
  // Antes de crear el panel, también llega a la interfaz.
  const early = [];
  ptyEvents({ send: (...a) => early.push(a), turnsOpen, parts: () => ({}) })('pty:exit', 't1', 0);
  assert.equal(early.length, 1);
});

test('lo que cambian las órdenes: lo revisa Codex sin darlo por escrito, cuenta para las pruebas salvo con pruebas por medio, y llega al panel', () => {
  const tabs = new Tabs();
  tabs.ensure('t1').folder = 'C:/p';
  const mine = [{ file: 'a.js' }, { file: 'b.js' }];
  const f = fakes(['superpowers', 'review', 'testcheck', 'narrator'], { 'superpowers.shellChanged': mine });
  const found = shellFound({ tabs, parts: () => f.parts });
  found('t1', ['a.js', 'b.js', 'notas.md'], { 'a.js': 1 });
  assert.deepEqual(f.of('superpowers.shellChanged'), [['t1', ['a.js', 'b.js', 'notas.md'], { 'a.js': 1 }]]);
  assert.deepEqual(f.of('review.toolUsed'), [['t1', 'Edit', 'a.js', 'C:/p', { inferred: true }], ['t1', 'Edit', 'b.js', 'C:/p', { inferred: true }]]);
  assert.deepEqual(f.of('testcheck.toolUsed'), [['t1', 'Edit', { file: 'a.js' }, { cwd: 'C:/p' }], ['t1', 'Edit', { file: 'b.js' }, { cwd: 'C:/p' }]]);
  assert.deepEqual(f.of('narrator.shellChanged'), [['t1', mine]]);
  found('t1', ['a.js'], {}, { tests: true });
  assert.equal(f.of('testcheck.toolUsed').length, 2, 'con unas pruebas por medio, no se piden otra vez');
  assert.equal(f.of('review.toolUsed').length, 4);
  // Nada que cuente, o sin carpeta: nada.
  const none = fakes(['superpowers', 'review', 'testcheck', 'narrator'], { 'superpowers.shellChanged': [] });
  shellFound({ tabs, parts: () => none.parts })('t1', ['notas.md'], {});
  assert.equal(none.of('review.toolUsed').length, 0);
});

test('el resultado de una revisión de Codex llega a stop-flow al momento y al panel después, en orden con los avisos', async () => {
  const f = fakes(['narrator', 'stopFlow']);
  const sent = [];
  const onReview = reviewEvents({ send: (...a) => sent.push(a), parts: () => f.parts });
  onReview('review:result', 't1', { findings: 1 });
  assert.deepEqual(f.of('stopFlow.reviewResult'), [['t1', { findings: 1 }]]);
  assert.equal(f.of('narrator.review').length, 0, 'el panel, en el turno siguiente');
  await new Promise((r) => { setImmediate(r); });
  assert.deepEqual(f.of('narrator.review'), [['t1', { findings: 1 }]]);
  onReview('review:busy', 't1');
  assert.equal(f.of('stopFlow.reviewResult').length, 1);
  assert.deepEqual(sent.map((a) => a[0]), ['review:result', 'review:busy']);
});

// ── El cierre (shutdown.js) ──────────────────────────────────────────

const PARTS = ['app', 'ptys', 'profiles', 'codex', 'codexState', 'codexUpdate', 'optimizeChecker', 'optimizePrep', 'optimizeGuard', 'ideas',
  'narrator', 'workflow', 'hookServer', 'limits', 'systemUsage', 'updater', 'store'];

test('al cerrar se para todo, se deja lista la versión nueva, se guarda y se sale, en ese orden', () => {
  const f = fakes(PARTS, { 'updater.installOnQuit': { version: '9.9.9' } });
  let cards = 0;
  quitApp(() => ({ ...f.parts, stopCards: () => { cards += 1; } }));
  assert.equal(cards, 1);
  const order = f.order();
  assert.deepEqual(order.slice(0, 2), ['ptys.killAll', 'profiles.cancelAll']);
  for (const key of ['codex.stopReviews', 'codexState.stop', 'codexUpdate.stop', 'optimizeChecker.stop', 'optimizePrep.stop', 'optimizeGuard.stop', 'ideas.stop', 'narrator.stop', 'workflow.stop', 'hookServer.stop', 'limits.stop', 'systemUsage.stop']) {
    assert.ok(order.includes(key), key);
  }
  assert.deepEqual(order.slice(-4), ['updater.installOnQuit', 'store.set', 'store.flush', 'app.quit']);
  assert.deepEqual(f.of('store.set'), [['updateAttempt', { version: '9.9.9' }]]);
});

test('cerrar mientras la app aún arranca no falla con lo que no se ha creado', () => {
  const f = fakes(['app', 'ptys', 'codex', 'codexState']);
  quitApp(() => ({ ...f.parts, stopCards: () => {}, profiles: null, codexUpdate: null, optimizeChecker: null, optimizePrep: null, optimizeGuard: null, ideas: null, narrator: null, workflow: null, hookServer: null, limits: null, systemUsage: null, updater: null, store: null }));
  assert.equal(f.of('app.quit').length, 1);
});

test('si se cae la interfaz, se cierran sus mapas y el inicio de sesión en marcha, y se espera a cerrar las sesiones', async () => {
  const f = fakes(['workflow', 'profiles', 'ptys'], { 'ptys.closeAll': Promise.resolve('cerradas') });
  assert.equal(await afterCrash(() => f.parts), 'cerradas');
  assert.deepEqual(f.order(), ['workflow.closeAll', 'profiles.cancelAll', 'ptys.closeAll']);
  const bare = fakes(['ptys']);
  afterCrash(() => ({ ...bare.parts, workflow: null, profiles: null }));
  assert.equal(bare.of('ptys.closeAll').length, 1);
});

// ── Cuándo se actualiza Codex (codex-update.js) ──────────────────────

test('Codex se actualiza en la app instalada salvo que se apague; desde el código, solo si se pide', () => {
  assert.equal(updateEnabled({ isPackaged: true }, {}), true);
  assert.equal(updateEnabled({ isPackaged: true }, { CLAUDES_NO_CODEX_UPDATE: '1' }), false);
  assert.equal(updateEnabled({ isPackaged: false }, {}), false);
  assert.equal(updateEnabled({ isPackaged: false }, { CLAUDES_CODEX_UPDATE: '1' }), true);
  assert.equal(updateEnabled({ isPackaged: false }, { CLAUDES_CODEX_UPDATE: 'si' }), false);
});
