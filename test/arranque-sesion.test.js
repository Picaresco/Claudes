// El arranque de la sesión de una pestaña (src/main/launch.js) por lo que hace, con piezas de mentira
// (test/fakes.js) y un Claude Code de mentira: no se lanza nada ni se leen ajustes o tareas reales.
// Sustituye a comprobaciones que leían main.js y launch.js como texto.
const test = require('node:test');
const assert = require('node:assert/strict');
const sessions = require('../src/main/sessions');
const { createLauncher } = require('../src/main/launch');
const { Tabs } = require('../src/main/tabs');
const { fakes } = require('./fakes');
const { tempDir } = require('./helpers');

// Variables de entorno de la prueba, devueltas como estaban al terminar (borradas si no existían).
function setEnv(t, values) {
  const before = {};
  for (const [name, value] of Object.entries(values)) {
    before[name] = Object.prototype.hasOwnProperty.call(process.env, name) ? process.env[name] : undefined;
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  t.after(() => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

const PLAIN_ENV = { MCP_TOOL_TIMEOUT: undefined, CLAUDE_CODE_ENABLE_TODO_TOOLS: undefined, CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: undefined };

function setup(t, { answers = {}, props = {}, env = {} } = {}) {
  setEnv(t, { ...PLAIN_ENV, ...env });
  const dir = tempDir(t);
  const planned = [];
  t.mock.method(sessions, 'findClaude', () => 'C:/falso/claude.exe');
  t.mock.method(sessions, 'plan', (o) => { planned.push(o); return { sessionId: 'conv1', args: ['--session-id', 'conv1'], resumed: false, fresh: false }; });
  const f = fakes(['ptys', 'style', 'codexState', 'logger', 'autoBackground', 'profiles', 'contexts', 'hookServer'], {
    'ptys.claim': true, 'ptys.holder': null, 'ptys.release': null,
    'style.sessionPlugins': () => [], 'style.superpowersPlugin': null, 'style.planPlugin': null,
    'codexState.usable': false,
    'profiles.active': 'p1', 'profiles.has': true, 'profiles.envFor': (id) => ({ CLAUDE_CONFIG_DIR: `C:/perfiles/${id}` }),
    'contexts.prepare': async () => ({ promptFile: null, allow: [] }),
    'hookServer.settingsFile': 'C:/falso/settings.json',
    ...answers,
  }, {
    'codexState.state': { checkedAt: 1, installed: false, enabled: false },
    'logger.enabled': false,
    'hookServer.interruptHook': false,
    ...props,
  });
  const tabs = new Tabs();
  const p = f.parts;
  const launcher = createLauncher({
    DEV: false, tabs, appLog: () => {}, tabLabel: (id) => id, logsDir: () => dir, capturesDir: () => dir,
    checkClaudeVersion: async () => {}, sessionSettings: () => ({}), powerGit: async () => null, CODEX_SERVER: 'srv',
    ptys: p.ptys, style: p.style, codexState: p.codexState, logger: p.logger, autoBackground: p.autoBackground,
    profiles: p.profiles, contexts: p.contexts, hookServer: p.hookServer,
    models: null, review: null, superpowers: null, planTracker: null, optimizeHints: null, handoff: null,
  });
  const open = (o = {}) => launcher.createPty({ id: 't1', cwd: dir, cols: 80, rows: 24, ...o });
  const spawned = () => f.of('ptys.spawn');
  return { ...f, ...launcher, dir, tabs, planned, open, spawned };
}

test('arranca con la cuenta activa: la conversación se elige con ella y la sesión lleva su entorno', async (t) => {
  const s = setup(t);
  const res = await s.open({ sessionId: 's0', mode: 'resume', exclude: ['x'], fresh: false });
  assert.equal(res.ok, true);
  assert.equal(res.sessionId, 'conv1');
  assert.deepEqual(s.planned, [{ cwd: s.dir, sessionId: 's0', mode: 'resume', exclude: ['x'], fresh: false, profile: 'p1' }]);
  const [[id, file, , opts]] = s.spawned();
  assert.equal(id, 't1');
  assert.equal(file, 'C:/falso/claude.exe');
  assert.equal(opts.env.CLAUDE_CONFIG_DIR, 'C:/perfiles/p1');
  assert.equal(opts.env.CLAUDES_TAB_ID, 't1');
  assert.equal(opts.env.CLAUDE_CODE_ENABLE_TODO_TOOLS, '1'); // el plan del panel
  // MCP_TOOL_TIMEOUT valdría para todos los servidores del usuario (sin ella, pueden tardar horas).
  assert.ok(!('MCP_TOOL_TIMEOUT' in opts.env));
  const tab = s.tabs.get('t1');
  assert.equal(tab.profile, 'p1');
  assert.equal(tab.session, 'conv1');
  assert.equal(tab.folder, s.dir);
  // Las protecciones miran la conversación elegida (no la pedida) y la pestaña que arranca.
  assert.deepEqual(s.of('ptys.claim'), [['conv1', 't1']]);
  assert.deepEqual(s.of('ptys.holder'), [['conv1', 't1'], ['conv1', 't1']]); // antes y justo antes de lanzar
  assert.deepEqual(s.of('ptys.release'), [['conv1', 't1']]);
});

test('lo que el usuario tiene puesto en su entorno manda', async (t) => {
  const s = setup(t, { env: { MCP_TOOL_TIMEOUT: '999', CLAUDE_CODE_ENABLE_TODO_TOOLS: '0', CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '70' } });
  const res = await s.open({ compact: 50 });
  const [[, , , opts]] = s.spawned();
  assert.equal(opts.env.MCP_TOOL_TIMEOUT, '999');
  assert.equal(opts.env.CLAUDE_CODE_ENABLE_TODO_TOOLS, '0');
  assert.equal(opts.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE, '70');
  assert.equal(res.compact, null); // manda la variable del usuario
});

test('cada arranque lleva su número, y el proceso sabe de quién es aunque cambie la conversación o la cuenta', async (t) => {
  const s = setup(t);
  await s.open();
  const tab = s.tabs.get('t1');
  assert.equal(tab.launch, 1);
  const [[, , , opts]] = s.spawned();
  assert.deepEqual(opts.tag(), { session: 'conv1', profile: 'p1' });
  tab.session = 'conv2'; // con /clear
  s.props['profiles.active'] = () => 'p2'; // otra cuenta activa
  assert.deepEqual(opts.tag(), { session: 'conv2', profile: 'p1' }); // la cuenta, la del arranque
  await s.open();
  assert.equal(tab.launch, 2);
});

test('una conversación que se está abriendo, o ya abierta, en otra pestaña no se abre dos veces', async (t) => {
  const busy = setup(t, { answers: { 'ptys.claim': false } });
  assert.match((await busy.open()).error, /se está abriendo ahora mismo en otra pestaña/);
  assert.deepEqual(busy.spawned(), []);
  const open = setup(t, { answers: { 'ptys.holder': 't2' } });
  assert.match((await open.open()).error, /ya está abierta en otra pestaña/);
  assert.deepEqual(open.spawned(), []);
  // Y otra vez justo antes de lanzar: otra pestaña la abre mientras esta prepara su contexto.
  let taken = false;
  const late = setup(t, {
    answers: {
      'ptys.holder': () => (taken ? 't2' : null),
      'contexts.prepare': async () => { taken = true; return { promptFile: null, allow: [] }; },
    },
  });
  assert.match((await late.open()).error, /ya está abierta en otra pestaña/);
  assert.deepEqual(late.spawned(), []);
  assert.equal(late.tabs.get('t1').session, null); // no cuenta como suya
});

test('si la conversación la tiene aún un Claude que no salió, no se abre otro encima', async (t) => {
  const s = setup(t, { answers: { 'ptys.release': async () => ({ pid: 4321 }) } });
  const res = await s.open();
  assert.equal(res.ok, false);
  assert.match(res.error, /proceso 4321/);
  assert.deepEqual(s.spawned(), []);
});

test('mientras arranca, su cuenta cuenta como en uso; al acabar se suelta, y el tamaño solo se olvida si no arrancó', async (t) => {
  let ready;
  let preparing;
  const reached = new Promise((resolve) => { preparing = resolve; }); // ya espera a su contexto
  const s = setup(t, { answers: { 'contexts.prepare': () => { preparing(); return new Promise((resolve) => { ready = resolve; }); } } });
  const starting = s.open();
  await reached;
  assert.equal(s.startingWith.get('t1'), 'p1');
  ready({ promptFile: null, allow: [] });
  assert.equal((await starting).ok, true);
  assert.equal(s.startingWith.has('t1'), false);
  assert.deepEqual(s.of('ptys.unclaim'), [['t1']]);
  assert.deepEqual(s.of('ptys.dropSize'), []);
  // Si falla a mitad (el proceso no se puede lanzar), se suelta igual.
  const broken = setup(t, { answers: { 'ptys.spawn': () => { throw new Error('sin terminal'); } } });
  await assert.rejects(broken.open(), /sin terminal/);
  assert.equal(broken.startingWith.has('t1'), false);
  assert.deepEqual(broken.of('ptys.unclaim'), [['t1']]);
  assert.deepEqual(broken.of('ptys.dropSize'), [['t1']]);
});

test('si la cuenta con la que iba a arrancar ya no está, no arranca con otra', async (t) => {
  const s = setup(t, { answers: { 'profiles.has': false } });
  const res = await s.open();
  assert.match(res.error, /ya no está/);
  assert.deepEqual(s.spawned(), []);
  assert.equal(s.tabs.get('t1').profile, undefined);
});
