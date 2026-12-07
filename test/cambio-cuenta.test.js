// Cambiar de cuenta con conversaciones abiertas (src/renderer/ui/account-switch.js): Claude Code no
// deja seguir con una cuenta una conversación empezada con otra, y lo pregunta en inglés en cada
// terminal («This session belongs to another account»). ClaudHome pregunta antes, una vez y en
// español, y mientras ese aviso está en pantalla la pestaña dice que te necesita.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const sessions = require('../src/main/sessions');
const { tempDir } = require('./helpers');

const ui = (name) => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', name)).href);
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', 'src', rel), 'utf8').replace(/\r\n/g, '\n');

// Pestañas de prueba: «web» con su conversación de la principal y la sesión abierta; «api», dormida,
// con la suya de la segunda cuenta; «nueva», abierta y sin estrenar; «vieja», de antes de apuntar de
// quién es cada conversación, abierta (retomada con la principal) y «olvidada», igual pero dormida.
function sample() {
  const tabs = [
    { id: 't1', name: 'web', sessionId: 'c1', owner: { session: 'c1', profile: 'principal' } },
    { id: 't2', name: 'api', sessionId: 'c2', owner: { session: 'c2', profile: 'cuenta-2' } },
    { id: 't3', name: 'nueva', sessionId: null },
    { id: 't4', name: 'vieja', sessionId: 'c4' },
    { id: 't5', name: 'olvidada', sessionId: 'c5' },
  ];
  const views = new Map([
    ['t1', { tab: tabs[0], started: true, resumed: true, profile: 'principal' }],
    ['t2', { tab: tabs[1], started: false }],
    ['t3', { tab: tabs[2], started: true, resumed: false, profile: 'principal' }],
    ['t4', { tab: tabs[3], started: true, resumed: true, profile: 'principal' }],
    ['t5', { tab: tabs[4], started: false }],
  ]);
  return { tabs, views };
}

test('solo se pregunta por las conversaciones que son de otra cuenta que la elegida', async () => {
  const { crossed, ownerOf } = await ui('account-switch.js');
  const { tabs, views } = sample();
  const names = (target) => crossed(tabs, views, target).map((tab) => tab.name);
  // A la segunda cuenta: las de la principal (la apuntada y la retomada con ella). La que ya es de la
  // segunda, la que no tiene conversación y la que no se sabe de quién es, no.
  assert.deepEqual(names('cuenta-2'), ['web', 'vieja']);
  // De vuelta a la principal: solo la que es de la segunda.
  assert.deepEqual(names('principal'), ['api']);
  // Lo apuntado vale para la conversación que era: si la pestaña ya tiene otra, no se sabe.
  tabs[0].sessionId = 'otra';
  assert.equal(ownerOf(tabs[0], { tab: tabs[0], started: false }), null);
  assert.equal(ownerOf(tabs[0], views.get('t1')), 'principal'); // abierta y retomada con la principal
});

test('la pregunta: nuevas por defecto, una copia o cancelar, y dice qué pasa con cada una', async () => {
  const { switchQuestion } = await ui('account-switch.js');
  const one = switchQuestion(['web'], 'ana@ejemplo.invalid');
  assert.deepEqual(one.buttons, ['Empezar conversaciones nuevas', 'Seguir con una copia', 'Cancelar']);
  assert.deepEqual(one.answers, ['new', 'copy', 'cancel']); // el primero es el que se elige con Intro
  assert.match(one.message, /la conversación abierta .*ana@ejemplo\.invalid/);
  assert.match(one.detail, /no se borra/);
  assert.match(one.detail, /«Copy to … and continue» y después «Continue»/); // lo que hay que elegir en el aviso de Claude Code
  assert.match(one.detail, /«web»/);
  const many = switchQuestion(['a', 'b', 'c', 'd', 'e', 'f', 'g'], 'la cuenta principal');
  assert.match(many.message, /las 7 conversaciones abiertas/);
  assert.match(many.detail, /«a», «b», «c», «d», «e» y 2 más/);
});

test('«nuevas»: la pestaña sigue unida a su conversación, pero con esa cuenta empieza otra; «copia» lo deshace', async () => {
  const { decide, freshFor } = await ui('account-switch.js');
  const tab = { id: 't1', sessionId: 'c1', owner: { session: 'c1', profile: 'principal' } };
  decide(tab, 'new', 'cuenta-2');
  assert.equal(tab.sessionId, 'c1'); // no se pierde: al volver a la principal sin escribir, se retoma
  assert.equal(freshFor(tab), 'cuenta-2');
  // En cuanto escribe con la otra cuenta, la pestaña pasa a esa conversación y la marca ya no vale.
  tab.sessionId = 'c9';
  assert.equal(freshFor(tab), null);
  tab.sessionId = 'c1';
  decide(tab, 'copy', 'cuenta-2');
  assert.equal(freshFor(tab), null);
});

test('el arranque: con la marca de «nueva» para la cuenta en uso no se retoma; con otra cuenta, sí', (t) => {
  const cfg = tempDir(t);
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfg;
  t.after(() => { if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before; });
  const cwd = path.join(cfg, 'proyecto');
  const id = '11111111-1111-4111-8111-111111111111';
  const dir = path.join(cfg, 'projects', path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), '{}\n');
  const plan = (extra) => sessions.plan({ cwd, sessionId: id, mode: 'resume', ...extra });
  assert.equal(plan({}).resumed, true);
  assert.equal(plan({ fresh: 'cuenta-2', profile: 'principal' }).resumed, true); // de vuelta a su cuenta
  const fresh = plan({ fresh: 'cuenta-2', profile: 'cuenta-2' });
  assert.equal(fresh.resumed, false);
  assert.notEqual(fresh.sessionId, id);
  assert.equal(fresh.fresh, true); // para el registro
});

test('con cada mensaje se apunta de qué cuenta es la conversación (la de la sesión, no la que esté en uso)', async () => {
  const { seen } = await ui('lifecycle.js');
  const { ownerOf } = await ui('account-switch.js');
  const tab = { id: 't1', sessionId: 'c1' };
  const view = { tab, profile: 'cuenta-2', started: true };
  assert.equal(seen(view, { event: 'UserPromptSubmit', sessionId: 'c1' }), true); // hay algo que guardar
  assert.deepEqual(tab.owner, { session: 'c1', profile: 'cuenta-2' });
  assert.equal(seen(view, { event: 'Stop', sessionId: 'c1' }), false); // ya estaba apuntado
  // La copia que hace Claude Code es otra conversación, de la cuenta nueva.
  assert.equal(seen(view, { event: 'UserPromptSubmit', sessionId: 'c2' }), true);
  assert.deepEqual(tab.owner, { session: 'c2', profile: 'cuenta-2' });
  assert.equal(ownerOf(tab, view), 'cuenta-2');
  // Y la marca de «empezar otra», que era para la conversación anterior, se quita.
  tab.fresh = { session: 'c2', profile: 'principal' };
  assert.equal(seen({ tab, profile: 'principal' }, { event: 'UserPromptSubmit', sessionId: 'c3' }), true);
  assert.equal(tab.fresh, undefined);
});

test('una tarjeta repetida que se quita: sus conversaciones pasan a ser de la que se queda', async () => {
  const { adopt, crossed } = await ui('account-switch.js');
  const tabs = [{ id: 't1', name: 'web', sessionId: 'c1', owner: { session: 'c1', profile: 'cuenta-3' } }];
  const views = new Map([['t1', { tab: tabs[0], started: true, resumed: true, profile: 'cuenta-3' }]]);
  assert.equal(adopt(tabs, views, 'cuenta-3', 'principal'), true);
  assert.deepEqual(crossed(tabs, views, 'principal'), []); // es la misma cuenta: nada que preguntar
  // Y lo de «empezar otra» con la repetida vale para la que se queda (no se pierde lo elegido).
  const { freshFor } = await ui('account-switch.js');
  const other = [{ id: 't2', name: 'api', sessionId: 'c2', owner: { session: 'c2', profile: 'cuenta-2' }, fresh: { session: 'c2', profile: 'cuenta-3' } }];
  assert.equal(adopt(other, new Map(), 'cuenta-3', 'principal'), true);
  assert.equal(freshFor(other[0]), 'principal');
  assert.deepEqual(other[0].owner, { session: 'c2', profile: 'cuenta-2' });
});

// ── El aviso de Claude Code en la terminal ──

// Las dos pantallas del aviso, tal como las pinta Claude Code 2.1.339 (vistas en la prueba real).
const PROMPT = [
  '> Lee README.md y dime solo su titulo',
  '',
  ' This session belongs to another account',
  '',
  ' Started as    another account',
  ' Logged in as  ana@ejemplo.invalid',
  '',
  ' ❯ Exit Claude Code',
  '   Change login',
  '   Copy to ana@ejemplo.invalid and continue',
  '',
  '',
  ' Enter to confirm · Esc to exit',
  '',
];
const CONFIRM = [
  ' Copy this session to ana@ejemplo.invalid?',
  '',
  ' Continuing this conversation in a new account shares its history, including the files that Claude',
  ' read, with that account.',
  '',
  '   Continue',
  ' ❯ Go Back',
  '',
  ' Enter to confirm · Esc to cancel',
];

test('el aviso se reconoce en la pantalla de la terminal, aunque venga partido en dos filas', async () => {
  const { promptOn } = await ui('account-switch.js');
  assert.equal(promptOn(PROMPT), true);
  assert.equal(promptOn(CONFIRM), true); // tras «Copy to … and continue» aún falta confirmar
  assert.equal(promptOn(['> hola', '', '? for shortcuts']), false);
  assert.equal(promptOn([' This session belongs to', ' another account', ' ❯ Exit Claude Code', '   Change login', ' Enter to confirm · Esc to exit']), true); // terminal estrecha
  // Una conversación retomada que habla del aviso (esta misma, por ejemplo) no es el aviso: debajo
  // está la caja para escribir, no «Enter to confirm».
  assert.equal(promptOn(['● El aviso «This session belongs to another account» sale al retomar.', '', '❯ ', '  ▸▸ auto mode on (shift+tab to cycle)']), false);
  // Ni otra pregunta de Claude Code que acabe igual, sin ese título.
  assert.equal(promptOn([' Do you trust the files in this folder?', ' ❯ Yes', '   No', ' Enter to confirm · Esc to cancel']), false);
  // Ni esa otra pregunta debajo de una conversación que cita el título: faltan las opciones del aviso.
  assert.equal(promptOn(['● El aviso «This session belongs to another account» sale al retomar.', '', ' Do you trust the files in this folder?', ' ❯ Yes', '   No', ' Enter to confirm · Esc to cancel']), false);
  assert.equal(promptOn(['● Y después «Copy this session to ana@ejemplo.invalid?».', '', ' Do you want to proceed?', ' ❯ Yes', '   No', ' Enter to confirm · Esc to cancel']), false);
  // Ni las opciones citadas antes del título.
  assert.equal(promptOn([' ❯ Exit Claude Code', '   Change login', ' This session belongs to another account', ' Enter to confirm · Esc to exit']), false);
  assert.equal(promptOn([]), false);
  assert.equal(promptOn(null), false);
});

// Una terminal de mentira: lo que hay en pantalla y quién escucha lo que se escribe en ella.
function fakeScreen() {
  const lines = new Map();
  const listeners = new Map();
  return {
    screenOf: (id) => lines.get(id) || [],
    onWrite: (id, fn) => { listeners.set(id, fn); return () => listeners.delete(id); },
    show: (id, rows) => { lines.set(id, rows); if (listeners.has(id)) listeners.get(id)(); },
    listening: (id) => listeners.has(id),
  };
}

test('mientras el aviso está en pantalla la pestaña te necesita; al contestar, deja de necesitarte', async () => {
  const { createPromptWatch } = await ui('account-switch.js');
  const screen = fakeScreen();
  const said = [];
  const watch = createPromptWatch({ screenOf: screen.screenOf, onWrite: screen.onWrite, changed: (id, on) => said.push(`${id} ${on ? 'te necesita' : 'ya no'}`) });
  watch.start('t1');
  assert.equal(watch.on('t1'), false);
  screen.show('t1', ['Resuming conversation…']);
  assert.deepEqual(said, []);
  screen.show('t1', PROMPT);
  screen.show('t1', PROMPT); // repintado: no se repite
  screen.show('t1', CONFIRM); // eliges «Copy to…»: la confirmación sigue siendo el aviso
  assert.deepEqual(said, ['t1 te necesita']);
  assert.equal(watch.on('t1'), true);
  screen.show('t1', ['> ', '? for shortcuts']); // has elegido «Copy to…» y Claude Code sigue
  assert.deepEqual(said, ['t1 te necesita', 't1 ya no']);
  // Con el primer mensaje de la sesión ya no hace falta mirar (ni gastar en ello).
  watch.stop('t1');
  assert.equal(screen.listening('t1'), false);
  screen.show('t1', PROMPT);
  assert.equal(watch.on('t1'), false);
});

test('si la sesión se cierra o se reinicia con el aviso en pantalla, deja de marcarse', async () => {
  const { createPromptWatch } = await ui('account-switch.js');
  const screen = fakeScreen();
  const said = [];
  const watch = createPromptWatch({ screenOf: screen.screenOf, onWrite: screen.onWrite, changed: (id, on) => said.push(on) });
  screen.show('t1', PROMPT); // ya estaba en pantalla al empezar a mirar
  watch.start('t1');
  assert.deepEqual(said, [true]);
  watch.stop('t1'); // «Exit Claude Code», o un reinicio
  assert.deepEqual(said, [true, false]);
  watch.stop('t1'); // dos veces no pasa nada
  assert.deepEqual(said, [true, false]);
});

test('la etiqueta de la pestaña dice qué hacer con el aviso', async () => {
  const { statusOf } = await ui('account-switch.js');
  const { STATUS } = await ui('constants.js');
  assert.equal(statusOf({ status: 'needs' }), STATUS.needs); // un permiso corriente: como siempre
  assert.equal(statusOf(null), STATUS.asleep);
  const other = statusOf({ status: 'needs', accountPrompt: true });
  assert.equal(other.label, 'Te necesita: la conversación es de otra cuenta. Elige en la terminal');
  assert.equal(other.tone, 'alert');
  assert.equal(statusOf({ status: 'needs', accountPrompt: true, copyAsked: true }).label, 'Te necesita: confirma la copia en la terminal');
  assert.equal(statusOf({ status: 'idle', accountPrompt: true }), STATUS.idle);
});

// ── Cómo se conecta ──

test('al cambiar de cuenta se pregunta antes de cambiar, y cancelar no cambia nada', () => {
  const accounts = read('renderer/ui/accounts.js');
  const activate = /async function activate\([\s\S]*?\n\}/.exec(accounts)[0];
  assert.ok(activate.indexOf('switchQuestion(') > 0 && activate.indexOf('switchQuestion(') < activate.indexOf('api.profilesUse('), 'la pregunta va antes de cambiar');
  assert.match(activate, /if \(choice === 'cancel'\) return \{ ok: false, cancelled: true/);
  // Lo elegido se aplica a las que haya al contestar (una que arrancaba mientras se preguntaba también).
  assert.match(activate, /for \(const tab of crossed\(S\.tabs, views, acc\.id\)\) \{/);
  // Quitar una tarjeta repetida pasa a la misma cuenta: sin pregunta.
  assert.match(accounts, /activate\(other, \{ same: true \}\)/);
  // Una pestaña parada en el aviso de Claude Code no está trabajando: se reinicia al cambiar otra vez.
  assert.match(accounts, /view\.accountPrompt \|\| !isBusy\(view\)/);
});

test('la sesión arranca diciendo si toca conversación nueva y apunta con qué cuenta trabaja', () => {
  const ui = read('renderer/ui/sessions.js');
  assert.match(ui, /fresh: freshFor\(tab\)/);
  assert.match(ui, /view\.profile = res\.profile \|\| null/);
  assert.match(ui, /promptWatch\.start\(tab\.id\)/);
  // Contestar al aviso no es contestar a un permiso: Claude no se pone a trabajar.
  assert.match(ui, /view\.status !== 'needs' \|\| view\.accountPrompt \|\|/);
  const main = read('main/main.js');
  assert.match(main, /sessions\.plan\(\{ cwd: o\.cwd, sessionId: o\.sessionId, mode: o\.mode, exclude: o\.exclude, fresh: o\.fresh, profile \}\)/);
  assert.match(main, /tab\.profile = profile;/);
  assert.match(main, /profiles\.envFor\(profile\)/);
  assert.match(main, /resumed: chosen\.resumed, profile,/);
});

test('las pestañas, las cabeceras y la tarjeta del proyecto usan la etiqueta con el aviso', () => {
  assert.equal((read('renderer/ui/render.js').match(/statusOf\(view\)/g) || []).length, 2);
  assert.match(read('renderer/ui/tabcard.js'), /statusOf\(view\)/);
});

// ── Lo apuntado dura entre aperturas ──

test('al abrir ClaudHome se recupera de quién es cada conversación y la marca de «nueva», bien comprobadas', async () => {
  const { savedMark } = await ui('account-switch.js');
  assert.deepEqual(savedMark({ session: 'c1', profile: 'cuenta-2', otra: 'cosa' }), { session: 'c1', profile: 'cuenta-2' });
  for (const bad of [null, undefined, 'c1', {}, { session: 'c1' }, { session: 5, profile: 'principal' }, { session: 'c1', profile: '../x' }, { session: 'a b', profile: 'principal' }]) {
    assert.equal(savedMark(bad), null);
  }
  // Las pestañas y las cerradas hace poco la llevan al guardarse y al cargarse.
  const renderer = read('renderer/renderer.js');
  assert.match(renderer, /owner: savedMark\(raw\.owner\)/);
  assert.match(renderer, /fresh: savedMark\(raw\.fresh\)/);
  assert.equal((renderer.match(/owner: savedMark\(raw\.owner\)/g) || []).length, 2); // pestañas y recientes
  const tabs = read('renderer/ui/tabs.js');
  assert.match(tabs, /owner: fields\.owner \|\| null/);
  assert.match(tabs, /fresh: fields\.fresh \|\| null/);
  assert.match(tabs, /sessionId: tab\.sessionId, owner: tab\.owner \|\| null, fresh: tab\.fresh \|\| null,/);
  assert.equal((renderer.match(/fresh: savedMark\(raw\.fresh\)/g) || []).length, 2); // una pestaña cerrada sin escribir conserva lo elegido
});
