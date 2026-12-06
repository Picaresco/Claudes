// «Codex no puede revisar aquí»: la tarjeta que sale cuando una revisión se salta porque el
// proyecto no tiene git, y lo que hace cada respuesta (src/main/review-git.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { createReviewGit, LATER, MAX_PROJECTS } = require('../src/main/review-git');
const { Tabs } = require('../src/main/tabs');

const T0 = Date.UTC(2026, 11, 6);
const DAY = 24 * 3600 * 1000;
function setup({ usable = true, repo = false, unsuitable = null, created = { state: 'created', reason: '', excluded: 0, unchecked: 0, repo: true } } = {}) {
  const data = {};
  const store = { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => { data[k] = JSON.parse(JSON.stringify(v)); } };
  const tabs = new Tabs();
  const folder = path.resolve('C:/proyectos/tienda');
  Object.assign(tabs.ensure('t1'), { name: 'Tienda', folder });
  Object.assign(tabs.ensure('t2'), { name: 'Tienda (otra)', folder: folder.toUpperCase() });
  Object.assign(tabs.ensure('t3'), { name: 'Otro proyecto', folder: path.resolve('C:/proyectos/otro') });
  const s = { data, tabs, folder, usable, repo, unsuitable, created, made: [], logs: [], clock: T0, working: new Set(), hold: null };
  s.git = createReviewGit({
    store, tabs, usable: () => s.usable, isRepo: () => s.repo, unsuitable: () => s.unsuitable, busy: (id) => s.working.has(id),
    create: async (dir) => { s.made.push(dir); if (s.hold) await s.hold; if (s.created.repo) s.repo = true; return s.created; },
    log: (x) => s.logs.push(x), now: () => s.clock,
  });
  return s;
}

test('sin git y con Codex, se ofrece crear uno; con git, sin Codex o sin carpeta, no', async () => {
  const s = setup();
  assert.deepEqual(await s.git.offer('t1'), { show: true });
  s.repo = true;
  assert.deepEqual(await s.git.offer('t1'), { show: false });
  s.repo = false;
  s.usable = false;
  assert.deepEqual(await s.git.offer('t1'), { show: false });
  s.usable = true;
  assert.deepEqual(await s.git.offer('no-existe'), { show: false });
});

test('donde no se debe crear git (OneDrive, una carpeta de red…) no se ofrece: se dice por qué', async () => {
  const s = setup({ unsuitable: 'está sincronizada con OneDrive (git dentro de OneDrive puede estropearse)' });
  assert.deepEqual(await s.git.offer('t1'), { show: false, reason: 'está sincronizada con OneDrive (git dentro de OneDrive puede estropearse)' });
});

test('«Crear git aquí» lo crea en la carpeta de la pestaña y ya no se vuelve a ofrecer', async () => {
  const s = setup();
  await s.git.offer('t1');
  const res = await s.git.answer('t1', 'crear');
  assert.deepEqual([res.state, res.repo], ['created', true]);
  assert.deepEqual(s.made, [s.folder]);
  assert.deepEqual(await s.git.offer('t1'), { show: false });
  assert.equal(s.data.reviewGit, undefined, 'no queda nada apuntado de un proyecto que ya tiene git');
});

test('sin una tarjeta ofrecida antes en ese proyecto, no se crea nada', async () => {
  const s = setup();
  const cold = await s.git.answer('t1', 'crear');
  assert.equal(cold.state, 'failed');
  assert.match(cold.reason, /no se ha ofrecido/);
  await s.git.offer('t3'); // ofrecida en otro proyecto: no vale para este
  assert.equal((await s.git.answer('t1', 'crear')).state, 'failed');
  assert.deepEqual(s.made, []);
  // Donde no se debe crear tampoco se ofrece, así que tampoco se puede pedir.
  s.unsuitable = 'es una carpeta de red';
  await s.git.offer('t1');
  assert.equal((await s.git.answer('t1', 'crear')).state, 'failed');
  assert.deepEqual(s.made, []);
});

test('con Claude trabajando en esa pestaña o en otra de la misma carpeta no se crea: la foto se llevaría cambios a medias', async () => {
  const s = setup();
  await s.git.offer('t1');
  s.working.add('t1');
  const mine = await s.git.answer('t1', 'crear');
  assert.deepEqual([mine.state, mine.again], ['failed', true]);
  assert.match(mine.reason, /cuando Claude termine/);
  s.working = new Set(['t2']); // la otra pestaña de la misma carpeta (escrita con otras mayúsculas)
  assert.equal((await s.git.answer('t1', 'crear')).state, 'failed');
  s.working = new Set(['t3']); // otro proyecto: no estorba
  assert.equal((await s.git.answer('t1', 'crear')).state, 'created');
  assert.deepEqual(s.made, [s.folder]);
});

test('dos clics seguidos (o desde dos pestañas de la carpeta) hacen una sola foto', async () => {
  const s = setup();
  await s.git.offer('t1');
  await s.git.offer('t2');
  let release;
  s.hold = new Promise((r) => { release = r; });
  const first = s.git.answer('t1', 'crear');
  const second = await s.git.answer('t2', 'crear');
  assert.deepEqual([second.state, second.again], ['failed', true]);
  release();
  assert.equal((await first).state, 'created');
  assert.equal(s.made.length, 1);
});

test('«Ahora no» calla una semana; «No avisar aquí», para siempre; valen para todas las pestañas de la carpeta', async () => {
  const s = setup();
  assert.deepEqual(await s.git.answer('t1', 'luego'), { state: 'later' });
  assert.deepEqual(await s.git.offer('t2'), { show: false, quiet: true });
  s.clock += LATER - 1000;
  assert.deepEqual(await s.git.offer('t1'), { show: false, quiet: true });
  s.clock += 2000;
  assert.deepEqual(await s.git.offer('t1'), { show: true });
  assert.deepEqual(await s.git.answer('t2', 'nunca'), { state: 'never' });
  s.clock += 400 * DAY;
  assert.deepEqual(await s.git.offer('t1'), { show: false, quiet: true });
  await s.git.answer('t1', 'luego'); // un «Ahora no» posterior (otra tarjeta que seguía abierta) no lo rebaja
  s.clock += 400 * DAY;
  assert.deepEqual(await s.git.offer('t1'), { show: false, quiet: true });
  assert.deepEqual(s.made, []);
});

test('si no se puede crear, se dice por qué y no se insiste hasta la semana siguiente', async () => {
  const s = setup({ created: { state: 'skipped', reason: 'es una unidad de red', excluded: 0, unchecked: 0, repo: false } });
  await s.git.offer('t1');
  const res = await s.git.answer('t1', 'crear');
  assert.deepEqual([res.state, res.reason, res.repo], ['skipped', 'es una unidad de red', false]);
  assert.deepEqual(await s.git.offer('t1'), { show: false, quiet: true });
  s.clock += LATER + 1000;
  assert.deepEqual(await s.git.offer('t1'), { show: true });
});

test('«No avisar aquí» mientras se crea, y la creación falla: sigue siendo «nunca»', async () => {
  const s = setup({ created: { state: 'failed', reason: 'git no contesta', excluded: 0, unchecked: 0, repo: false } });
  await s.git.offer('t1');
  let release;
  s.hold = new Promise((r) => { release = r; });
  const making = s.git.answer('t1', 'crear');
  await s.git.answer('t1', 'nunca');
  release();
  assert.equal((await making).state, 'failed');
  s.clock += 400 * DAY;
  assert.deepEqual(await s.git.offer('t1'), { show: false, quiet: true });
});

test('si crear lanza un error, no se queda «creando» para siempre', async () => {
  const s = setup();
  await s.git.offer('t1');
  const real = s.created;
  s.created = null;
  const git = s.git;
  s.hold = Promise.reject(new Error('disco lleno'));
  s.hold.catch(() => {});
  const res = await git.answer('t1', 'crear');
  assert.deepEqual([res.state, res.reason], ['failed', 'disco lleno']);
  s.hold = null;
  s.created = real;
  s.clock += LATER + 1000;
  await s.git.offer('t1');
  assert.equal((await s.git.answer('t1', 'crear')).state, 'created');
});

test('una respuesta que no se conoce, sin Codex o de una pestaña que ya no está: no hace nada', async () => {
  const s = setup();
  await s.git.offer('t1');
  assert.equal((await s.git.answer('t1', 'borrar')).state, 'failed');
  assert.equal((await s.git.answer('no-existe', 'crear')).state, 'failed');
  s.usable = false;
  assert.equal((await s.git.answer('t1', 'crear')).state, 'failed');
  assert.deepEqual(s.made, []);
});

test('solo se recuerdan los últimos proyectos; un «No avisar aquí» es lo último que se olvida', async () => {
  const s = setup();
  await s.git.answer('t1', 'nunca'); // el más antiguo de todos
  for (let i = 0; i < MAX_PROJECTS + 10; i += 1) {
    Object.assign(s.tabs.ensure(`x${i}`), { name: `P${i}`, folder: path.resolve(`C:/proyectos/p${i}`) });
    s.clock += 1000;
    await s.git.answer(`x${i}`, 'luego');
  }
  assert.equal(Object.keys(s.data.reviewGit).length, MAX_PROJECTS);
  assert.deepEqual(await s.git.offer('t1'), { show: false, quiet: true }, 'el «nunca» sigue ahí aunque sea el más antiguo');
  assert.deepEqual(await s.git.offer('x0'), { show: true }, 'el aplazado más antiguo se ha olvidado');
  // Pasada la semana, los aplazados ya no ocupan sitio.
  s.clock += LATER + 1000;
  Object.assign(s.tabs.ensure('y'), { name: 'Y', folder: path.resolve('C:/proyectos/y') });
  await s.git.answer('y', 'luego');
  assert.deepEqual(Object.keys(s.data.reviewGit).length, 2);
});

test('la tarjeta de otra pestaña, cuando la carpeta ya tiene git: «ya lo tiene», sin crear otro', async () => {
  const s = setup();
  await s.git.offer('t1');
  await s.git.offer('t2');
  assert.equal((await s.git.answer('t1', 'crear')).state, 'created');
  const stale = await s.git.answer('t2', 'crear'); // la tarjeta que seguía a la vista en la otra pestaña
  assert.deepEqual([stale.state, stale.repo], ['exists', true]);
  assert.equal(s.made.length, 1);
});

test('si Claude empieza a trabajar en la carpeta mientras se hace la foto, se avisa', async () => {
  const s = setup();
  await s.git.offer('t1');
  let release;
  s.hold = new Promise((r) => { release = r; });
  const making = s.git.answer('t1', 'crear');
  s.working.add('t2'); // otro mensaje, en la otra pestaña de la carpeta, con la foto a medias
  release();
  const res = await making;
  assert.deepEqual([res.state, res.repo, res.raced], ['created', true, true]);
  // Sin nadie trabajando, no se dice nada.
  const calm = setup();
  await calm.git.offer('t1');
  assert.equal((await calm.git.answer('t1', 'crear')).raced, undefined);
});

test('la comprobación de dónde se puede crear puede tardar (unidades de red): se espera antes de ofrecer', async () => {
  const s = setup();
  s.unsuitable = new Promise((r) => { setTimeout(() => r('es una unidad de red'), 20); });
  assert.deepEqual(await s.git.offer('t1'), { show: false, reason: 'es una unidad de red' });
  assert.equal((await s.git.answer('t1', 'crear')).state, 'failed', 'y sin oferta no se crea');
});
