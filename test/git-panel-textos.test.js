// Lo que dice el panel «Git» (src/renderer/ui/git-words.js) en palabras: cómo está el proyecto, las
// etiquetas de cada commit y las fechas.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'git-words.js')).href);

test('lo de arriba: la rama, lo que lleva frente a main, los cambios pendientes, GitHub y la versión', async () => {
  const { chips } = await load();
  const text = (d) => chips(d).map((c) => c.text);
  const base = { branch: 'nueva', main: 'main', vsMain: { ahead: 3, behind: 1 }, pending: 2, version: 'v1.0.0', branches: [{ name: 'nueva', current: true, upstream: 'origin/nueva', ahead: 2, behind: 0, gone: false }] };
  assert.deepEqual(text(base), ['Estás en nueva', '3 por delante de main · 1 por detrás', '2 archivos con cambios pendientes', '2 por subir a origin/nueva', 'Última versión con etiqueta: v1.0.0']);
  assert.deepEqual(text({ ...base, vsMain: null, pending: 0, version: '', branches: [{ name: 'nueva', current: true, upstream: 'origin/nueva', ahead: 0, behind: 0 }] }), ['Estás en nueva', 'Sin cambios pendientes', 'Al día con origin/nueva']);
  assert.ok(text({ ...base, pending: 1 }).includes('1 archivo con cambios pendientes'));
  assert.ok(text({ ...base, pending: null, pendingWhy: 'programs' }).includes('Cambios pendientes: no se miran'));
  assert.ok(text({ ...base, branches: [{ name: 'nueva', current: true, upstream: '' }] }).includes('Sin rama remota enlazada'));
  assert.ok(text({ ...base, branches: [{ name: 'nueva', current: true, upstream: 'origin/nueva', gone: true }] }).includes('Su rama remota (origin/nueva) ya no existe'));
  assert.ok(text({ ...base, branch: '', detached: true }).includes('No estás en ninguna rama'));
  // «según la última sincronización»: ClaudHome no descarga nada para mirarlo. Y el servidor, por su nombre en git.
  assert.match(chips(base).find((c) => /origin/.test(c.text)).title, /última vez que se sincronizó/);
});

test('las etiquetas de un commit: tu rama, main, «también en origin» si coincide, lo remoto solo y las versiones', async () => {
  const { labels } = await load();
  const refs = [{ kind: 'head', name: 'HEAD' }, { kind: 'branch', name: 'nueva' }, { kind: 'remote', name: 'origin/nueva' }, { kind: 'branch', name: 'main' }, { kind: 'remote', name: 'origin/otra' }, { kind: 'tag', name: 'v1.1.0' }];
  assert.deepEqual(labels({ refs }, { branch: 'nueva', main: 'main' }), [
    { kind: 'here', text: 'nueva · estás aquí · también en origin' }, { kind: 'main', text: 'main' }, { kind: 'remote', text: 'origin/otra (remota)' }, { kind: 'tag', text: 'v1.1.0' },
  ]);
  assert.deepEqual(labels({ refs: [{ kind: 'head', name: 'HEAD' }] }, { branch: '' }), [{ kind: 'here', text: 'estás aquí (sin rama)' }]);
});

test('la tarjeta de una rama: qué trae, cuánto le falta y si ya está en main', async () => {
  const { branchCard } = await load();
  const now = new Date(2026, 11, 22, 12, 0).getTime();
  const b = { name: 'portada', local: true, at: now - 3600000, subject: 'Carrusel', ahead: 3, behind: 1, own: ['Carrusel', 'Botón'], gone: false };
  const open = branchCard(b, 'main', now);
  assert.equal(open.state, 'open');
  assert.equal(open.about, 'Trae: Carrusel y 2 commits más');
  assert.equal(open.facts, '3 commits por unir · le falta 1 de main · hace 1 h');
  assert.equal(branchCard({ ...b, ahead: 1, own: ['Carrusel'], behind: 0 }, 'main', now).about, 'Trae: Carrusel');
  const card = (x) => branchCard({ ...b, ...x }, 'main', now);
  assert.equal(card({ ahead: 0, own: [] }).state, 'merged');
  assert.equal(card({ ahead: 0, own: [], current: true }).state, 'open'); // la tuya no se esconde entre las unidas
  assert.match(card({ ahead: 0, behind: 0, own: [] }).about, /igual que main/);
  assert.equal(card({ ahead: null, behind: null, own: [] }).state, 'unknown'); // sin comparar, no se inventa
  assert.deepEqual(card({ at: now - 40 * 86400000 }).tags, [{ kind: 'still', text: 'parada' }]);
  assert.deepEqual(card({ name: 'origin/portada', local: false }).tags, [{ kind: 'remote', text: 'solo en origin' }]);
  assert.equal(card({ main: true }).state, 'main');
});

test('a dónde lleva cada rama: donde se separa de main o donde se unió, y sus propios commits', async () => {
  const { branchPlace, joinPoint } = await load();
  // main: a ← b ← m (une «arreglo»: x ← y) ← z ; «nueva» (n) sale de m. Lo más nuevo, arriba.
  const c = (hash, main, ...parents) => ({ hash, main, parents });
  const commits = [c('n', false, 'm'), c('z', true, 'm'), c('m', true, 'b', 'y'), c('y', false, 'x'), c('x', false, 'a'), c('b', true, 'a'), c('a', true)];
  const nueva = branchPlace({ name: 'nueva', hash: 'n', ahead: 1, base: 'm' }, commits, 'z');
  assert.deepEqual([nueva.target, [...nueva.own], nueva.text], ['m', ['n'], 'aquí se separa nueva']);
  const arreglo = branchPlace({ name: 'arreglo', hash: 'y', ahead: 0, base: 'y' }, commits, 'z');
  assert.deepEqual([arreglo.target, [...arreglo.own].sort(), arreglo.text], ['m', ['x', 'y'], 'aquí se unió arreglo']);
  assert.equal(branchPlace({ name: 'vieja', hash: 'b', ahead: 0, base: 'b' }, commits, 'z').target, 'b'); // main siguió desde ella
  assert.equal(branchPlace({ name: 'main', hash: 'z', main: true, ahead: null }, commits, 'z').target, 'z');
  // Si su sitio no se ha leído aún, se dice, para cargar más.
  assert.equal(branchPlace({ name: 'nueva', hash: 'n', ahead: 1, base: 'm' }, commits.slice(0, 2), 'z').target, '');
  assert.equal(joinPoint(commits.slice(0, 3), 'y'), '');
});

test('las fechas, en corto', async () => {
  const { when } = await load();
  const now = new Date(2026, 11, 21, 15, 0).getTime();
  assert.equal(when(now - 20 * 1000, now), 'ahora');
  assert.equal(when(now - 5 * 60000, now), 'hace 5 min');
  assert.equal(when(now - 3 * 3600000, now), 'hace 3 h');
  assert.equal(when(new Date(2026, 11, 20, 22, 0).getTime(), now), 'ayer');
  assert.equal(when(new Date(2026, 11, 13, 10, 0).getTime(), now), '13 dic');
  assert.equal(when(new Date(2025, 10, 2, 10, 0).getTime(), now), '2 nov 2025');
});

test('la rama en la que estás, sin commits suyos: si es nueva o si todo lo suyo ya está en la principal', async () => {
  const { startText } = await import('../src/renderer/ui/git-words.js');
  assert.equal(startText({ main: 'main', vsMain: { ahead: 0, behind: 0 } }), 'Rama nueva: aún sin commits, igual que main');
  assert.equal(startText({ main: 'main', vsMain: { ahead: 0, behind: 2 } }), 'Todo lo suyo ya está en main');
});
