// El panel «Git» (src/main/git-history.js y git-ipc.js): la historia de un repositorio de verdad, con ramas,
// una fusión, etiquetas y cambios pendientes; el árbol de carriles, que no pierde ninguna línea; y que leerlo
// no pone en marcha los programas de un proyecto que no sea de fiar.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { createGitHistory, layoutLanes, parseRefs, parseBranches, countPending } = require('../src/main/git-history');
const { registerGitIpc } = require('../src/main/git-ipc');
const { findGit } = require('../src/main/git');
const { tempDir } = require('./helpers');

const git = findGit();
const noGit = !git && 'no hay git en este equipo';
let clock = 1700000000;
const run = (cwd, ...args) => {
  clock += 60;
  const env = { ...process.env, GIT_AUTHOR_DATE: `${clock} +0000`, GIT_COMMITTER_DATE: `${clock} +0000` };
  return execFileSync(git, ['-c', 'user.name=Ana', '-c', 'user.email=ana@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, stdio: 'pipe', env }).toString();
};
const commit = (cwd, file, text, msg) => { fs.writeFileSync(path.join(cwd, file), text); run(cwd, 'add', file); run(cwd, 'commit', '-q', '-m', msg); };

// main con una etiqueta, una rama ya unida (arreglo), la tuya (nueva, 3 por delante), una vieja sin unir y
// cuatro archivos con cambios pendientes (dos de ellos, en una carpeta nueva).
function repo(base) {
  const r = path.join(base, 'tienda');
  fs.mkdirSync(r);
  run(r, 'init', '-q', '-b', 'main');
  commit(r, 'a.txt', 'uno\n', 'Primer commit');
  run(r, 'tag', 'v1.0.0');
  run(r, 'checkout', '-q', '-b', 'vieja');
  commit(r, 'menu.txt', 'menú\n', 'Prueba de otro menú');
  run(r, 'checkout', '-q', 'main');
  run(r, 'checkout', '-q', '-b', 'arreglo');
  commit(r, 'pago.txt', 'pago\n', 'Aviso si falla el pago');
  commit(r, 'pago.txt', 'pago\nbien\n', 'El pago ya no se cuelga');
  run(r, 'checkout', '-q', 'main');
  commit(r, 'precios.txt', 'iva\n', 'Precios con IVA');
  run(r, 'merge', '-q', '--no-ff', '-m', 'Unir arreglo', 'arreglo');
  run(r, 'checkout', '-q', '-b', 'nueva');
  commit(r, 'portada.txt', 'a\n', 'Botón de compra');
  run(r, 'mv', 'portada.txt', 'inicio.txt');
  run(r, 'commit', '-q', '-m', 'La portada se llama inicio');
  commit(r, 'inicio.txt', 'a\nb\nc\n', 'Portada con carrusel');
  run(r, 'checkout', '-q', 'main');
  commit(r, 'version.txt', '1.1\n', 'Publicar la 1.1');
  run(r, 'tag', 'v1.1.0');
  run(r, 'checkout', '-q', 'nueva');
  fs.writeFileSync(path.join(r, 'inicio.txt'), 'cambiado\n');
  fs.writeFileSync(path.join(r, 'nuevo.txt'), 'sin añadir\n');
  fs.mkdirSync(path.join(r, 'fotos'));
  fs.writeFileSync(path.join(r, 'fotos', 'a.png'), 'a');
  fs.writeFileSync(path.join(r, 'fotos', 'b.png'), 'b');
  return r;
}

// Recorre el árbol fila a fila, como lo pinta la ventana, y comprueba que cada línea que sale hacia un padre
// llega a él: los carriles que lo esperan son los que entran en su punto (o el suyo).
function checkLanes(commits, rows) {
  const waiting = new Map(); // carril → hash que espera
  commits.forEach((c, i) => {
    const row = rows[i];
    const expecting = [...waiting].filter(([, h]) => h === c.hash).map(([k]) => k).sort();
    const into = row.into.map((x) => x.from).sort();
    assert.deepEqual(into, expecting, `las líneas que llegan a «${c.subject}»`);
    for (const t of row.through) assert.ok(waiting.has(t.lane) && waiting.get(t.lane) !== c.hash, `el carril ${t.lane} cruza «${c.subject}»`);
    for (const k of expecting) waiting.delete(k);
    for (const m of row.moves || []) { assert.equal(waiting.get(m.from), c.parents[0], `el carril ${m.from} se pasa al de «${c.subject}»`); waiting.delete(m.from); }
    assert.equal(row.out.length, c.parents.length, `una línea por padre de «${c.subject}»`);
    row.out.forEach((o, j) => {
      const was = waiting.get(o.to);
      assert.ok(!was || was === c.parents[j], `el carril ${o.to} no espera a otro`);
      waiting.set(o.to, c.parents[j]);
    });
  });
}

test('la historia de un repositorio de verdad: ramas, main, etiquetas, cambios pendientes y el árbol', { skip: noGit }, async (t) => {
  const r = repo(tempDir(t));
  const h = await createGitHistory().history(r);
  assert.equal(h.ok, true);
  assert.equal(h.branch, 'nueva');
  assert.equal(h.main, 'main');
  assert.equal(h.pending, 4); // uno cambiado, uno nuevo y los dos de la carpeta nueva (cada uno cuenta)
  assert.deepEqual(h.vsMain, { ahead: 3, behind: 1 });
  assert.equal(h.version, 'v1.0.0'); // la v1.1.0 está en main, después de salir tu rama
  assert.equal(h.commits.length, 10);
  assert.equal(h.more, false);
  const by = Object.fromEntries(h.commits.map((c) => [c.subject, c]));
  assert.deepEqual(by['Publicar la 1.1'].refs.map((x) => `${x.kind}:${x.name}`).sort(), ['branch:main', 'tag:v1.1.0']);
  assert.ok(by['Portada con carrusel'].refs.some((x) => x.kind === 'head'));
  assert.equal(by['Unir arreglo'].parents.length, 2);
  // Lo de main, en azul (color 0), siguiendo sus primeros padres; lo de las ramas, no.
  for (const s of ['Publicar la 1.1', 'Unir arreglo', 'Precios con IVA', 'Primer commit']) assert.equal(by[s].main, true, s);
  for (const s of ['El pago ya no se cuelga', 'Portada con carrusel', 'Prueba de otro menú']) assert.equal(by[s].main, false, s);
  h.commits.forEach((c, i) => assert.equal(h.rows[i].color === 0, c.main, `color de «${c.subject}»`));
  checkLanes(h.commits, h.rows);
  assert.ok(Math.max(...h.rows.map((x) => x.width)) >= 2); // main y una rama a la vez
  const branches = Object.fromEntries(h.branches.map((b) => [b.name, b]));
  assert.equal(branches.nueva.current, true);
  assert.equal(branches.nueva.upstream, '');
});

test('«solo la principal», «solo la mía» y cargar menos de los que hay', { skip: noGit }, async (t) => {
  const r = repo(tempDir(t));
  const g = createGitHistory();
  const main = await g.history(r, { scope: 'main' });
  assert.ok(!main.commits.some((c) => /Portada|menú/.test(c.subject)));
  assert.ok(main.commits.some((c) => c.subject === 'Aviso si falla el pago')); // entró al unir arreglo
  const mine = await g.history(r, { scope: 'mine' });
  assert.ok(!mine.commits.some((c) => /1\.1|menú/.test(c.subject)));
  const few = await g.history(r, { limit: 4 });
  assert.equal(few.commits.length, 4);
  assert.equal(few.more, true);
  checkLanes(few.commits, few.rows); // los padres que faltan dejan su línea hasta abajo
  assert.equal((await g.history(r, { scope: 'cualquiera' })).scope, 'all');
});

test('el detalle de un commit: sus archivos con lo añadido y lo quitado, los renombrados y una fusión', { skip: noGit }, async (t) => {
  const r = repo(tempDir(t));
  const g = createGitHistory();
  const h = await g.history(r);
  const by = Object.fromEntries(h.commits.map((c) => [c.subject, c.hash]));
  const d = await g.commit(r, by['Portada con carrusel']);
  assert.equal(d.ok, true);
  assert.equal(d.author, 'Ana');
  assert.deepEqual(d.files, [{ path: 'inicio.txt', from: '', added: 2, removed: 0 }]);
  const moved = await g.commit(r, by['La portada se llama inicio']);
  assert.deepEqual(moved.files, [{ path: 'inicio.txt', from: 'portada.txt', added: 0, removed: 0 }]);
  const merge = await g.commit(r, by['Unir arreglo']);
  assert.deepEqual(merge.files.map((f) => f.path), ['pago.txt']); // lo que entró en main
  assert.deepEqual(await g.commit(r, by['Unir arreglo'].slice(0, 7)), { ok: false }); // solo hashes completos
  assert.deepEqual(await g.commit(r, '--output=x'.padEnd(40, 'a')), { ok: false });
});

test('sin repositorio, con uno vacío y si el proyecto trae programas para git', { skip: noGit }, async (t) => {
  const base = tempDir(t);
  const g = createGitHistory();
  assert.deepEqual(await g.history(base), { ok: false, reason: 'nogit' });
  const empty = path.join(base, 'vacio');
  fs.mkdirSync(empty);
  run(empty, 'init', '-q', '-b', 'main');
  const e = await g.history(empty);
  assert.equal(e.ok, true);
  assert.equal(e.empty, true);
  // Con un filtro propio, status lo pondría en marcha: los cambios pendientes no se miran.
  const r = repo(base);
  const careful = await createGitHistory({ programs: async () => ({ ok: true, found: ['filter.x.clean'] }) }).history(r);
  assert.equal(careful.pending, null);
  assert.equal(careful.pendingWhy, 'programs');
  assert.equal(careful.commits.length, 10); // la historia, sí
});

// Comprobado el 2026-12-21: con log.showSignature en la configuración del proyecto, un git log normal lanza
// el gpg.program que diga el proyecto en cuanto hay un commit firmado.
test('leer la historia no lanza el programa de firmas que ponga el proyecto', { skip: noGit }, async (t) => {
  const base = tempDir(t);
  const r = repo(base);
  const mark = path.join(base, 'marca.txt');
  const prog = path.join(base, process.platform === 'win32' ? 'firma.bat' : 'firma.sh');
  fs.writeFileSync(prog, process.platform === 'win32' ? `@echo off\r\necho %* >> "${mark}"\r\n` : `#!/bin/sh\necho "$@" >> "${mark}"\n`, { mode: 0o755 });
  const tree = run(r, 'rev-parse', 'HEAD^{tree}').trim();
  const parent = run(r, 'rev-parse', 'HEAD').trim();
  const body = `tree ${tree}\nparent ${parent}\nauthor Ana <ana@example.com> 1700009000 +0000\ncommitter Ana <ana@example.com> 1700009000 +0000\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n iQEzBAABCAAdFiEE\n -----END PGP SIGNATURE-----\n\nFirmado\n`;
  fs.writeFileSync(path.join(base, 'c.txt'), body);
  const signed = run(r, 'hash-object', '-t', 'commit', '-w', path.join(base, 'c.txt')).trim();
  run(r, 'update-ref', 'refs/heads/nueva', signed);
  run(r, 'config', 'log.showSignature', 'true');
  run(r, 'config', 'gpg.program', prog);
  // La trampa funciona: sin la protección, git sí lo lanza.
  execFileSync(git, ['log', '-n1', '--format=%s'], { cwd: r, stdio: 'pipe' });
  assert.ok(fs.existsSync(mark), 'el programa de la trampa se ha lanzado sin la protección');
  fs.rmSync(mark);
  const g = createGitHistory();
  const h = await g.history(r);
  assert.equal(h.commits[0].subject, 'Firmado');
  assert.equal((await g.commit(r, signed)).ok, true);
  assert.equal(fs.existsSync(mark), false);
});

test('el árbol: una fusión de tres, dos ramas que vuelven al mismo padre y un padre que no se ha leído', () => {
  const c = (hash, ...parents) => ({ hash, parents, subject: hash });
  const commits = [c('M', 'A', 'B', 'C'), c('A', 'P'), c('B', 'P'), c('C', 'Q'), c('P', 'Z')];
  const rows = layoutLanes(commits, new Set(['M', 'A', 'P']));
  checkLanes(commits, rows);
  assert.equal(rows[0].out.length, 3);
  assert.equal(rows[0].color, 0);
  // B sale de P, que es de main: sigue en su carril hasta él, y es allí donde se juntan.
  assert.deepEqual(rows[2].out.map((o) => o.to), [rows[2].lane]);
  assert.deepEqual(rows[4].into.map((x) => x.from), [rows[1].lane, rows[2].lane]);
  assert.deepEqual(rows[4].out.map((o) => o.to), [rows[4].lane]); // Z no está: su línea sigue hasta abajo
  assert.ok(rows[4].through.some((x) => x.lane === rows[3].lane)); // y la de C, que espera a Q, también
});

// Lo pidió el usuario el 2026-12-28: con main parada, la rama iba en su mismo carril hasta que se unía.
test('una rama sin unir va en su propio carril, aunque main no haya avanzado; el primero es solo de main', () => {
  const c = (hash, ...parents) => ({ hash, parents, subject: hash });
  const lanesOf = (commits, main) => { const rows = layoutLanes(commits, new Set(main)); checkLanes(commits, rows); return rows; };
  const open = lanesOf([c('R2', 'R1'), c('R1', 'M2'), c('M2', 'M1'), c('M1')], ['M2', 'M1']);
  assert.deepEqual(open.map((r) => r.lane), [1, 1, 0, 0]);
  assert.deepEqual(open[2].into, [{ from: 1, color: open[0].color }]); // llega de lado al commit del que sale
  // Con main más adelante, la rama no se junta con ella hasta el commit del que sale de verdad (M1).
  const behind = lanesOf([c('R1', 'M1'), c('M3', 'M2'), c('M2', 'M1'), c('M1')], ['M3', 'M2', 'M1']);
  assert.deepEqual(behind.map((r) => r.lane), [1, 0, 0, 0]);
  assert.deepEqual(behind[2].through.map((x) => x.lane), [1]);
  assert.deepEqual(behind[3].into.map((x) => x.from), [0, 1]);
  // Dos ramas del mismo punto: cada una en el suyo.
  assert.deepEqual(lanesOf([c('A', 'M'), c('B', 'M'), c('M')], ['M']).map((r) => r.lane), [1, 2, 0]);
  // main unida a la rama: su línea baja por el carril de main.
  const pulled = lanesOf([c('R2', 'R1', 'M2'), c('R1', 'M1'), c('M2', 'M1'), c('M1')], ['M2', 'M1']);
  assert.deepEqual(pulled.map((r) => r.lane), [1, 1, 0, 0]);
  assert.deepEqual(pulled[0].out.map((o) => [o.to, o.color]), [[1, pulled[0].color], [0, 0]]);
  // Sin saber cuál es la principal, no se deja un hueco.
  assert.equal(lanesOf([c('B', 'A'), c('A')], [])[0].lane, 0);
});

// Lo pidió el usuario el 2026-12-28: que main se vea en su columna desde arriba, al lado de las demás.
test('main sigue a trazos por encima de su primer commit, y solo ahí', () => {
  const c = (hash, ...parents) => ({ hash, parents, subject: hash });
  const idles = (commits, main) => layoutLanes(commits, new Set(main)).map((r) => r.idle);
  assert.deepEqual(idles([c('R3', 'R2'), c('R2', 'R1'), c('R1', 'M2'), c('M2', 'M1'), c('M1')], ['M2', 'M1']), ['start', 'all', 'all', 'end', null]);
  // Si lo último es de main, no hay nada encima.
  assert.deepEqual(idles([c('M2', 'M1'), c('R1', 'M1'), c('M1')], ['M2', 'M1']), [null, null, null]);
  // Una rama que trae main de una unión: desde ahí, su línea ya baja entera por el carril.
  assert.deepEqual(idles([c('R2', 'R1', 'M2'), c('R1', 'M1'), c('M2', 'M1'), c('M1')], ['M2', 'M1']), [null, null, null, null]);
  assert.deepEqual(idles([c('R3', 'R2'), c('R2', 'R1', 'M2'), c('R1', 'M1'), c('M2', 'M1'), c('M1')], ['M2', 'M1']), ['start', 'all', null, null, null]);
  // Una rama sin nada en común, por debajo del primer commit de main; y sin saber cuál es main.
  assert.deepEqual(idles([c('M1'), c('X1')], ['M1']), [null, null]);
  assert.deepEqual(idles([c('B', 'A'), c('A')], []), [null, null]);
});

test('la rama recién creada se ve aunque no tenga commits, y «solo la mía» distingue lo que es de main', { skip: noGit }, async (t) => {
  const r = path.join(tempDir(t), 'nuevo');
  fs.mkdirSync(r);
  run(r, 'init', '-q', '-b', 'main');
  commit(r, 'a.txt', '1', 'Uno');
  commit(r, 'a.txt', '2', 'Dos');
  const g = createGitHistory();
  assert.equal((await g.history(r)).start, null); // en main no hace falta
  run(r, 'checkout', '-q', '-b', 'idea');
  const fresh = await g.history(r);
  assert.deepEqual([fresh.start.name, fresh.start.row.lane, fresh.rows[0].lane], ['idea', 1, 0]);
  assert.deepEqual(fresh.rows[0].into, [{ from: 1, color: fresh.start.row.color }]);
  assert.equal(fresh.rows.length, fresh.commits.length); // la fila de la rama no es un commit
  assert.equal((await g.history(r, { scope: 'main' })).start, null);
  // Con su primer commit ya se ve por él.
  commit(r, 'b.txt', '1', 'De la idea');
  const own = await g.history(r);
  assert.equal(own.start, null);
  assert.deepEqual(own.rows.map((x) => x.lane), [1, 0, 0]);
  // main avanza: en «solo la mía» no está su punta, pero se sabe qué commits son suyos.
  run(r, 'checkout', '-q', 'main');
  commit(r, 'a.txt', '3', 'Tres');
  run(r, 'checkout', '-q', 'idea');
  const mine = await g.history(r, { scope: 'mine' });
  assert.deepEqual(mine.commits.map((x) => [x.subject, x.main]), [['De la idea', false], ['Dos', true], ['Uno', true]]);
  assert.deepEqual(mine.rows.map((x) => x.lane), [1, 0, 0]);
});

// Vista en la foto del 2026-12-21: tras unir «carrusel» en «nueva-portada», lo de antes de la portada iba con el
// color del carrusel. La rama que recibe sigue con el suyo, y la otra se pasa a su carril.
test('una rama que recibe otra sigue con su color hasta abajo', () => {
  const c = (hash, ...parents) => ({ hash, parents, subject: hash });
  const commits = [c('U', 'T', 'K'), c('K', 'F'), c('T', 'F'), c('F', 'B'), c('B', 'P'), c('P')];
  const rows = layoutLanes(commits, new Set(['P']));
  checkLanes(commits, rows);
  assert.deepEqual(rows[2].moves, [{ from: rows[1].lane, to: rows[2].lane, color: rows[1].color }]);
  assert.equal(rows[3].color, rows[0].color);
  assert.equal(rows[4].color, rows[0].color);
  assert.equal(rows[5].color, 0);
});

test('las tarjetas de las ramas: lo que lleva cada una, dónde se separa de main y las que solo están en el servidor', { skip: noGit }, async (t) => {
  const base = tempDir(t);
  const r = repo(base);
  const at = (rev) => run(r, 'rev-parse', rev).trim();
  // Un «servidor» con una rama que aquí no está, y la copia de otra que sí.
  const server = path.join(base, 'servidor.git');
  run(base, 'init', '-q', '--bare', server);
  run(r, 'remote', 'add', 'origin', server);
  run(r, 'push', '-q', 'origin', 'main', 'vieja', 'vieja:solo-alli');
  run(r, 'remote', 'set-head', 'origin', 'main');
  const res = await createGitHistory().branches(r);
  assert.equal(res.ok, true);
  assert.equal(res.main, 'main');
  assert.equal(res.more, 0);
  const by = Object.fromEntries(res.branches.map((b) => [b.name, b]));
  assert.deepEqual(Object.keys(by).sort(), ['arreglo', 'main', 'nueva', 'origin/solo-alli', 'vieja']); // ni origin/HEAD ni las copias
  assert.equal(by.main.main, true);
  // La tuya: tres commits propios (lo más nuevo, primero) y uno de main que le falta; se separa en la fusión.
  assert.equal(by.nueva.current, true);
  assert.deepEqual([by.nueva.ahead, by.nueva.behind], [3, 1]);
  assert.deepEqual(by.nueva.own, ['Portada con carrusel', 'La portada se llama inicio', 'Botón de compra']);
  assert.equal(by.nueva.base, at('main~1'));
  assert.deepEqual([by.vieja.ahead, by.vieja.base], [1, at('v1.0.0')]);
  // La que ya se unió no lleva nada suyo.
  assert.deepEqual([by.arreglo.ahead, by.arreglo.own], [0, []]);
  assert.equal(by['origin/solo-alli'].local, false);
  assert.equal(by['origin/solo-alli'].ahead, 1);
  // Si no se puede comparar, no se inventa.
  const lost = await createGitHistory({ run: async (args, o) => (args[0] === 'rev-list' ? { ok: false, stdout: '' } : require('../src/main/git').runGit(args, o)) }).branches(r);
  assert.equal(lost.branches.find((b) => b.name === 'nueva').ahead, null);
  assert.deepEqual(await createGitHistory().branches(base), { ok: false }); // sin repositorio
});

test('con muchas ramas salen las de cambios más recientes, y siempre la principal y la tuya', async () => {
  const hash = (i) => i.toString(16).padStart(40, '0');
  const line = (name, i) => ['refs/heads/' + name, hash(i), 1000 - i, 'Ana', 'x', '', '', ''].join('\0');
  const refs = [...Array.from({ length: 60 }, (_, i) => line(`r${i}`, i + 1)), line('mia', 90), line('main', 91)].join('\n');
  const answers = { 'rev-parse': 'C:/p', 'symbolic-ref': 'mia', 'for-each-ref': refs, 'rev-list': '0 1', 'merge-base': hash(91), log: 'Algo' };
  const res = await createGitHistory({ run: async (args) => ({ ok: true, stdout: answers[args[0]] }) }).branches('C:/p');
  assert.equal(res.branches.length, 40);
  assert.equal(res.more, 22);
  assert.ok(res.branches.some((b) => b.main) && res.branches.some((b) => b.current) && res.branches.some((b) => b.name === 'r0'));
  // Una rama del servidor enlazada a una de aquí con otro nombre no sale dos veces.
  const twin = ['refs/heads/casa\0' + hash(1) + '\x001\0A\0x\0origin/trabajo\0gone\0', 'refs/remotes/origin/trabajo\0' + hash(1) + '\x001\0A\0x\0\0\0'].join('\n');
  assert.deepEqual(parseBranches(twin).map((b) => [b.name, b.gone]), [['casa', true]]);
});

test('las referencias, los cambios pendientes y la forma de los datos', () => {
  assert.deepEqual(parseRefs('HEAD -> refs/heads/nueva, tag: refs/tags/v1, refs/remotes/origin/nueva, refs/remotes/origin/HEAD'), [
    { kind: 'head', name: 'HEAD' }, { kind: 'branch', name: 'nueva' }, { kind: 'tag', name: 'v1' }, { kind: 'remote', name: 'origin/nueva' },
  ]);
  assert.deepEqual(parseRefs('HEAD'), [{ kind: 'head', name: 'HEAD' }]);
  assert.equal(countPending('1 .M N... 100644 100644 100644 a b x.txt\x002 R. N... 100644 100644 100644 a b R100 y.txt\x00old.txt\x00? z.txt\x00'), 3);
});

test('los canales del panel: solo la ventana de la app y solo hashes de lo que se ha leído de esa pestaña', async () => {
  const handlers = {};
  const calls = [];
  const fake = {
    history: async (folder, o) => { calls.push(['history', folder, o.scope]); return { ok: true, commits: [{ hash: 'a'.repeat(40) }] }; },
    commit: async (folder, hash) => { calls.push(['commit', folder, hash]); return { ok: true, hash }; },
    branches: async (folder) => ({ ok: true, folder }),
  };
  let trusted = true;
  registerGitIpc({ ipcMain: { handle: (name, fn) => { handlers[name] = fn; } }, tabs: { get: (id) => (id === 't1' ? { folder: 'C:/p' } : null) }, isTrusted: () => trusted, git: fake });
  assert.deepEqual(await handlers['git:history']({}, 'otra', {}), { ok: false, reason: 'nogit' });
  await handlers['git:history']({}, 't1', { scope: 'main' });
  assert.deepEqual(calls[0], ['history', 'C:/p', 'main']);
  assert.deepEqual(await handlers['git:commit']({}, 't1', 'b'.repeat(40)), { ok: false }); // no estaba en la lista
  assert.deepEqual(await handlers['git:commit']({}, 't1', 'a'.repeat(7)), { ok: false });
  assert.deepEqual(await handlers['git:commit']({}, 't1', 'a'.repeat(40)), { ok: true, hash: 'a'.repeat(40) });
  assert.deepEqual(await handlers['git:branches']({}, 't1'), { ok: true, folder: 'C:/p' });
  assert.deepEqual(await handlers['git:branches']({}, 'otra'), { ok: false });
  trusted = false;
  await assert.rejects(() => handlers['git:branches']({}, 't1'), /no permitido/);
  await assert.rejects(() => handlers['git:history']({}, 't1', {}), /no permitido/);
  await assert.rejects(() => handlers['git:commit']({}, 't1', 'a'.repeat(40)), /no permitido/);
});

// Lo que vio Codex el 2026-12-21: un historial que no se lee no es una lista vacía, la principal con otro
// nombre no hace pasar todas las ramas por ella, y «y más archivos» solo si queda alguno.
test('si git falla, se dice; sin principal conocida, «solo la principal» no se ofrece; y los archivos, exactos', { skip: noGit }, async (t) => {
  const base = tempDir(t);
  const r = repo(base);
  const failing = createGitHistory({ run: async (args, o) => (args[0] === 'log' ? { ok: false, stdout: '' } : require('../src/main/git').runGit(args, o)) });
  const bad = await failing.history(r);
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'error');
  const trunk = path.join(base, 'tronco');
  fs.mkdirSync(trunk);
  run(trunk, 'init', '-q', '-b', 'trunk');
  commit(trunk, 'a.txt', '1', 'Uno');
  run(trunk, 'checkout', '-q', '-b', 'otra');
  commit(trunk, 'b.txt', '2', 'Dos');
  const h = await createGitHistory().history(trunk, { scope: 'main' });
  assert.equal(h.main, '');
  assert.equal(h.scope, 'all'); // no finge que es la principal
  // 300 archivos justos: ninguno más; con 301, sí.
  const many = path.join(base, 'muchos');
  fs.mkdirSync(many);
  run(many, 'init', '-q', '-b', 'main');
  for (let i = 0; i < 300; i += 1) fs.writeFileSync(path.join(many, `f${i}.txt`), String(i));
  run(many, 'add', '.');
  run(many, 'commit', '-q', '-m', 'Trescientos');
  fs.writeFileSync(path.join(many, 'f300.txt'), '300');
  for (let i = 0; i < 300; i += 1) fs.writeFileSync(path.join(many, `f${i}.txt`), `${i}b`);
  run(many, 'add', '.');
  run(many, 'commit', '-q', '-m', 'Trescientos uno');
  const g = createGitHistory();
  const list = (await g.history(many)).commits;
  const exact = await g.commit(many, list[1].hash);
  assert.equal(exact.files.length, 300);
  assert.equal(exact.moreFiles, false);
  const over = await g.commit(many, list[0].hash);
  assert.equal(over.files.length, 300);
  assert.equal(over.moreFiles, true);
  // Si no se pueden leer los archivos de un commit, se dice (no «no cambia ningún archivo»).
  const slow = createGitHistory({ run: async (args, o) => (args.includes('--numstat') ? { ok: false, stdout: '' } : require('../src/main/git').runGit(args, o)) });
  const d = await slow.commit(many, list[0].hash);
  assert.equal(d.ok, true);
  assert.equal(d.filesError, true);
});

test('una lista que llega tarde no pisa la de una petición más nueva de la misma pestaña', async () => {
  const handlers = {};
  const wait = [];
  const fake = {
    history: (folder, o) => new Promise((resolve) => { wait.push(() => resolve({ ok: true, commits: [{ hash: (o.scope === 'main' ? 'a' : 'b').repeat(40) }] })); }),
    commit: async (folder, hash) => ({ ok: true, hash }),
  };
  registerGitIpc({ ipcMain: { handle: (name, fn) => { handlers[name] = fn; } }, tabs: { get: () => ({ folder: 'C:/p' }) }, isTrusted: () => true, git: fake });
  const older = handlers['git:history']({}, 't1', { scope: 'main' });
  const newer = handlers['git:history']({}, 't1', { scope: 'all' });
  wait[1]();
  await newer;
  wait[0](); // la de «solo la principal» acaba la última
  await older;
  assert.deepEqual(await handlers['git:commit']({}, 't1', 'b'.repeat(40)), { ok: true, hash: 'b'.repeat(40) });
  assert.deepEqual(await handlers['git:commit']({}, 't1', 'a'.repeat(40)), { ok: false });
});
