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

// ── El dueño que apunta Claude Code en cada conversación ──
// Claude Code (2.1.339) apunta en cada conversación guardada de qué cuenta es (líneas «session-owner») y
// solo pregunta al retomarla si ese dueño está fijado (dice cómo entró: «via») y es otra cuenta. Las
// conversaciones de antes llevan la marca sin fijar: las deja seguir con cualquiera. ClaudHome pregunta
// solo cuando Claude Code va a preguntar (visto en la prueba real del 2026-12-08).

const CONV = '11111111-1111-4111-8111-111111111111';
const mark = (account, via) => ({ type: 'session-owner', accountUuid: account, organizationUuid: `org-${account}`, ...(via ? { via } : {}), sessionId: CONV });
const said = (text) => ({ type: 'user', message: { role: 'user', content: text } });

// Una conversación guardada de mentira con esas líneas (objetos, o texto tal cual).
function transcript(t, lines) {
  const cfg = tempDir(t);
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfg;
  t.after(() => { if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before; });
  const cwd = path.join(cfg, 'proyecto');
  const dir = path.join(cfg, 'projects', path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const write = (rows) => fs.writeFileSync(path.join(dir, `${CONV}.jsonl`), `${rows.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n')}\n`);
  write(lines);
  return { cwd, write };
}

test('el dueño de una conversación es la última marca de Claude Code, y está fijado si dice cómo entró', (t) => {
  const { cwd, write } = transcript(t, [mark('A'), said('hola'), mark('A'), said('sigo'), mark('A', 'login'), said('y más')]);
  assert.deepEqual(sessions.owner(cwd, CONV), { account: 'A', org: 'org-A', settled: true });
  // Una conversación de antes: la marca está, pero sin fijar.
  write([mark('A'), said('hola'), mark('A')]);
  assert.deepEqual(sessions.owner(cwd, CONV), { account: 'A', org: 'org-A', settled: false });
  // Tras copiarla, la última marca manda.
  write([mark('A', 'login'), said('hola'), mark('B', 'login')]);
  assert.equal(sessions.owner(cwd, CONV).account, 'B');
});

test('lo que se diga en la conversación no cambia su dueño; con la última marca a medias o sin cuenta, no se sabe', (t) => {
  const fake = JSON.stringify(mark('Z', 'login'));
  const { cwd, write } = transcript(t, [mark('A'), said(`mira esta línea: ${fake}`), { type: 'assistant', message: { content: [{ type: 'text', text: fake }] } }]);
  assert.deepEqual(sessions.owner(cwd, CONV), { account: 'A', org: 'org-A', settled: false });
  // La última marca, a medio escribir (Claude Code está guardando): la anterior puede ser ya vieja.
  write([mark('A', 'login'), said('hola'), '{"type":"session-owner","accountUuid":"B","via":"lo']);
  assert.equal(sessions.owner(cwd, CONV), null);
  // Una marca sin cuenta (otra forma de entrar): tampoco se sabe.
  write([mark('A', 'login'), { type: 'session-owner', sessionId: CONV, via: 'otra-cosa' }]);
  assert.equal(sessions.owner(cwd, CONV), null);
  // Letras de varios bytes partidas entre dos trozos de lectura no estropean nada.
  write([mark('A', 'login'), said('ñ'.repeat(300000)), said('€'.repeat(200000))]);
  assert.equal(sessions.owner(cwd, CONV).account, 'A');
});

test('una conversación cuya carpeta es un enlace a otro sitio no se lee', (t) => {
  const { cwd } = transcript(t, [mark('A', 'login')]);
  const projects = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects');
  const real = path.join(projects, path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-'));
  const outside = path.join(tempDir(t), 'fuera');
  fs.renameSync(real, outside);
  fs.symlinkSync(outside, real, 'junction');
  assert.equal(sessions.owner(cwd, CONV), null);
});

test('si no se sabe el dueño (sin marcas, sin archivo, otra cosa por nombre, o muy atrás), no se inventa', (t) => {
  const { cwd, write } = transcript(t, [said('hola'), said('adiós')]);
  assert.equal(sessions.owner(cwd, CONV), null);
  assert.equal(sessions.owner(cwd, '22222222-2222-4222-8222-222222222222'), null); // no existe
  assert.equal(sessions.owner(cwd, '..\\..\\otra'), null);
  assert.equal(sessions.owner(cwd, null), null);
  assert.equal(sessions.owner(path.join(cwd, 'no-existe'), CONV), null);
  // La marca se repite con cada turno, así que se busca por el final. Detrás de mucho texto, aún se encuentra…
  const filler = Array.from({ length: 40 }, (_, n) => said(`${n} ${'x'.repeat(20000)}`)); // unos 800 kB
  write([mark('A', 'login'), ...filler]);
  assert.equal(sessions.owner(cwd, CONV).account, 'A');
  // …pero no se lee el archivo entero: más atrás del tope, no se sabe.
  assert.equal(sessions.owner(cwd, CONV, { tail: 100000 }), null);
});

test('con cada cuenta: Claude Code preguntará (dueño fijado y es otra), la deja seguir, o no se sabe', () => {
  const { verdict } = sessions;
  assert.equal(verdict({ account: 'A', settled: true }, 'B'), 'ask');
  assert.equal(verdict({ account: 'A', settled: true }, 'A'), 'free'); // la suya
  assert.equal(verdict({ account: 'A', settled: false }, 'B'), 'free'); // de antes: la deja seguir
  assert.equal(verdict(null, 'B'), null); // no se sabe: ni se pregunta ni se da por buena
  assert.equal(verdict({ account: 'A', settled: true }, null), null); // no se sabe qué cuenta es la elegida
});

test('de las pestañas que pide la ventana solo se miran las de la app, una vez cada una', (t) => {
  const { cwd } = transcript(t, [mark('A', 'login')]);
  const tab = { id: 't1', cwd, sessionId: CONV };
  const looked = [];
  const known = (x) => { looked.push(x.id); return x.id !== 'intrusa'; };
  assert.deepEqual(sessions.standing([tab], 'B', known), { ask: ['t1'], free: [] });
  assert.deepEqual(sessions.standing([tab], 'A', known), { ask: [], free: ['t1'] });
  // Una que no es de la app, una repetida y lo que no es una pestaña: fuera, sin leer nada.
  looked.length = 0;
  const odd = [{ ...tab, id: 'intrusa' }, tab, tab, null, { id: 't2', cwd: 5, sessionId: CONV }, { id: 't3', cwd, sessionId: '22222222-2222-4222-8222-222222222222' }];
  assert.deepEqual(sessions.standing(odd, 'B', known), { ask: ['t1'], free: [] });
  assert.deepEqual(looked, ['intrusa', 't1', 't3']);
  // Sin cuenta, o con algo que no es una lista: nada.
  assert.deepEqual(sessions.standing([tab], null, known), { ask: [], free: [] });
  assert.deepEqual(sessions.standing('x', 'B', known), { ask: [], free: [] });
  // Y como mucho unas pocas: no se leen cientos de archivos de una vez.
  const many = Array.from({ length: 100 }, (_, n) => ({ ...tab, id: `p${n}` }));
  assert.equal(sessions.standing(many, 'B').ask.length, sessions.STANDING_MAX);
  assert.ok(sessions.STANDING_MAX <= 24);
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
  const tab = { id: 't1', sessionId: 'c1' };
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

test('al pasar la pestaña a otra conversación, la marca de «empezar otra» de la anterior se quita', async () => {
  const { seen } = await ui('lifecycle.js');
  const tab = { id: 't1', sessionId: 'c2', fresh: { session: 'c2', profile: 'principal' } };
  assert.equal(seen({ tab }, { event: 'Stop', sessionId: 'c2' }), false); // la misma: nada que guardar
  assert.deepEqual(tab.fresh, { session: 'c2', profile: 'principal' });
  assert.equal(seen({ tab }, { event: 'UserPromptSubmit', sessionId: 'c3' }), true);
  assert.equal(tab.fresh, undefined);
  // ClaudHome no lleva su propia cuenta de quién es cada conversación: la que vale es la de Claude Code.
  assert.equal(tab.owner, undefined);
});

test('una tarjeta repetida que se quita: lo de «empezar otra» con ella vale para la que se queda', async () => {
  const { adopt, freshFor } = await ui('account-switch.js');
  const tabs = [
    { id: 't1', name: 'web', sessionId: 'c1' },
    { id: 't2', name: 'api', sessionId: 'c2', fresh: { session: 'c2', profile: 'cuenta-3' } },
  ];
  assert.equal(adopt(tabs, 'cuenta-3', 'principal'), true);
  assert.equal(freshFor(tabs[1]), 'principal');
  assert.equal(adopt(tabs, 'cuenta-3', 'principal'), false); // ya no queda nada que pasar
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

test('al cambiar de cuenta se mira qué conversaciones no dejará seguir Claude Code, se pregunta y después se cambia', () => {
  const accounts = read('renderer/ui/accounts.js');
  const activate = /async function activate\([\s\S]*?\n\}/.exec(accounts)[0];
  const at = (text) => activate.indexOf(text);
  assert.ok(at('api.profilesCrossing(') > 0 && at('api.profilesCrossing(') < at('switchQuestion(') && at('switchQuestion(') < at('api.profilesUse('), 'mirar, preguntar y cambiar, en ese orden');
  assert.match(activate, /if \(choice === 'cancel'\) return \{ ok: false, cancelled: true/);
  // Si no se puede mirar, no se pregunta (y si Claude Code avisa, la pestaña lo dice).
  assert.match(activate, /\.catch\(\(\) => \(\{ ask: \[\], free: \[\] \}\)\)/);
  // La interfaz ya no decide por su cuenta de quién es cada conversación.
  assert.doesNotMatch(accounts, /ownerOf|crossed\(|view\.profile/);
  // Quitar una tarjeta repetida pasa a la misma cuenta.
  assert.match(accounts, /activate\(other, \{ same: true \}\)/);
  // Una pestaña parada en el aviso de Claude Code no está trabajando: se reinicia al cambiar otra vez.
  assert.match(accounts, /view\.accountPrompt \|\| !isBusy\(view\)/);
});

test('el proceso principal contesta con las pestañas, sin sacar a la interfaz ninguna cuenta', () => {
  const ipc = read('main/ipc.js');
  const handler = /ipcMain\.handle\('profiles:crossing'[\s\S]*?\n {2}\}\);/.exec(ipc)[0];
  assert.match(handler, /sessions\.standing\(list, profiles\.accountOf\(profileId\(id\)\), known\)/);
  // Solo las pestañas que la app conoce: las guardadas (también las dormidas) y las que tienen sesión.
  assert.match(handler, /store\.get\('ui', null\)/);
  assert.match(handler, /tabs\.map/);
  assert.match(read('preload/preload.js'), /profilesCrossing: \(id, tabs\) => ipcRenderer\.invoke\('profiles:crossing', String\(id\), tabs\)/);
});

test('la sesión arranca diciendo si toca conversación nueva, y se mira si sale el aviso', () => {
  const ui = read('renderer/ui/sessions.js');
  assert.match(ui, /fresh: freshFor\(tab\)/);
  assert.match(ui, /promptWatch\.start\(tab\.id\)/);
  // Contestar al aviso no es contestar a un permiso: Claude no se pone a trabajar.
  assert.match(ui, /view\.status !== 'needs' \|\| view\.accountPrompt \|\|/);
  const main = read('main/main.js') + read('main/launch.js');
  assert.match(main, /sessions\.plan\(\{ cwd: o\.cwd, sessionId: o\.sessionId, mode: o\.mode, exclude: o\.exclude, fresh: o\.fresh, profile \}\)/);
  assert.match(main, /tab\.profile = profile;/);
  assert.match(main, /profiles\.envFor\(profile\)/);
});

test('las pestañas, las cabeceras y la tarjeta del proyecto usan la etiqueta con el aviso', () => {
  assert.equal((read('renderer/ui/render.js').match(/statusOf\(view\)/g) || []).length, 2);
  assert.match(read('renderer/ui/tabcard.js'), /statusOf\(view\)/);
});

// ── Lo apuntado dura entre aperturas ──

test('al abrir ClaudHome se recupera la marca de «nueva», bien comprobada', async () => {
  const { savedMark } = await ui('account-switch.js');
  assert.deepEqual(savedMark({ session: 'c1', profile: 'cuenta-2', otra: 'cosa' }), { session: 'c1', profile: 'cuenta-2' });
  for (const bad of [null, undefined, 'c1', {}, { session: 'c1' }, { session: 5, profile: 'principal' }, { session: 'c1', profile: '../x' }, { session: 'a b', profile: 'principal' }]) {
    assert.equal(savedMark(bad), null);
  }
  // Las pestañas y las cerradas hace poco la llevan al guardarse y al cargarse (una pestaña cerrada sin
  // escribir conserva lo elegido). De quién es cada conversación ya no se guarda: lo dice Claude Code.
  const renderer = read('renderer/renderer.js');
  assert.equal((renderer.match(/fresh: savedMark\(raw\.fresh\)/g) || []).length, 2);
  assert.doesNotMatch(renderer, /raw\.owner/);
  const tabs = read('renderer/ui/tabs.js');
  assert.match(tabs, /fresh: fields\.fresh \|\| null/);
  assert.match(tabs, /sessionId: tab\.sessionId, fresh: tab\.fresh \|\| null,/);
  assert.doesNotMatch(tabs, /owner/);
});

test('tras la respuesta: lo elegido va a las conversaciones por las que se preguntó; una marca vieja solo se quita si se sabe que sobra', async () => {
  const { settle, freshFor } = await ui('account-switch.js');
  const make = () => [
    { id: 't1', sessionId: 'c1' }, // por la que se pregunta
    { id: 't2', sessionId: 'c2', fresh: { session: 'c2', profile: 'cuenta-2' } }, // marca de otro cambio: ahora Claude Code la deja seguir
    { id: 't3', sessionId: 'c3', fresh: { session: 'c3', profile: 'cuenta-9' } }, // de otra cuenta: no se toca
    { id: 't4', sessionId: 'c4', fresh: { session: 'c4', profile: 'cuenta-2' } }, // no se sabe (no se ha podido leer): se queda
  ];
  const conv = (tabs) => new Map(tabs.map((tab) => [tab.id, tab.sessionId]));
  let tabs = make();
  assert.equal(settle(tabs, { ask: ['t1'], free: ['t2', 't3'] }, 'new', 'cuenta-2', conv(tabs)), true);
  assert.deepEqual(tabs.map(freshFor), ['cuenta-2', null, 'cuenta-9', 'cuenta-2']);
  // «Copia»: se retoma (y Claude Code pregunta).
  assert.equal(settle(tabs, { ask: ['t1'], free: [] }, 'copy', 'cuenta-2', conv(tabs)), true);
  assert.equal(freshFor(tabs[0]), null);
  // Si no se ha podido mirar nada, no se toca nada: lo elegido antes sigue valiendo.
  tabs = make();
  assert.equal(settle(tabs, { ask: [], free: [] }, null, 'cuenta-2', conv(tabs)), false);
  assert.deepEqual(tabs.map(freshFor), [null, 'cuenta-2', 'cuenta-9', 'cuenta-2']);
  // La pestaña ha pasado a otra conversación mientras se preguntaba (/clear, una copia): lo elegido era
  // para la anterior y no se le aplica.
  tabs = make();
  const asked = conv(tabs);
  tabs[0].sessionId = 'otra';
  tabs[1].sessionId = 'otra-2';
  assert.equal(settle(tabs, { ask: ['t1'], free: ['t2'] }, 'new', 'cuenta-2', asked), false);
  assert.equal(tabs[0].fresh, undefined);
  assert.deepEqual(tabs[1].fresh, { session: 'c2', profile: 'cuenta-2' });
});
