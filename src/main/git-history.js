// La historia de git del proyecto de una pestaña, para el panel «Git» (ui/git-panel.js): solo la lee.
// Lo pidió el usuario el 2026-12-21: ver de un vistazo main, sus ramas y sus commits; unir, crear una
// pull request o borrar una rama se lo pide él al agente, así que aquí no hay nada que cambie el
// repositorio.
//
// Git va siempre por git.js (sin hooks ni fsmonitor y sin descargar nada), y además, como el proyecto
// puede no ser de fiar (lo revisó Codex):
//   - log y show, sin firmas (log.showSignature lanzaría el programa que las comprueba), sin mailmap,
//     sin notas, sin comparadores externos ni conversores (--no-ext-diff, --no-textconv);
//   - los cambios pendientes (status) solo si el proyecto no trae programas propios (projectPrograms):
//     status puede pasar los archivos por sus filtros;
//   - los campos, separados por NUL (un mensaje puede llevar cualquier otro carácter);
//   - el detalle, solo de un hash completo que esté en lo último que se ha leído de esa pestaña.
// Lo que viene de git son datos: la ventana lo pone como texto, nunca como HTML.
// @ts-check
const { runGit, projectPrograms } = require('./git');

const LIMIT = 200; // commits que se leen de una vez
const MAX_LIMIT = 2000; // con «Cargar anteriores», como mucho
const MAX_MAIN = 20000; // hasta dónde se sigue la principal hacia atrás (solo sus hashes)
const MAX_FILES = 300; // archivos del detalle de un commit
const MAX_BODY = 2000; // caracteres del mensaje largo
const MAX_BRANCHES = 40; // tarjetas de ramas: las de cambios más recientes (cada una son hasta tres órdenes de git)
const SCOPES = new Set(['all', 'main', 'mine']); // todas las ramas, solo main, solo la tuya
const QUIET = ['--no-show-signature', '--no-use-mailmap', '--no-notes', '--no-color'];
const FULL_HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

// Las referencias de un commit, como las da %D con --decorate=full. Los nombres de las ramas no
// pueden llevar espacios ni comas seguidas de espacio, así que «, » las separa.
function parseRefs(text) {
  const out = [];
  for (let part of String(text || '').split(', ').filter(Boolean)) {
    if (part === 'HEAD') { out.push({ kind: 'head', name: 'HEAD' }); continue; }
    if (part.startsWith('HEAD -> ')) { out.push({ kind: 'head', name: 'HEAD' }); part = part.slice(8); }
    if (part.startsWith('tag: refs/tags/')) out.push({ kind: 'tag', name: part.slice(15) });
    else if (part.startsWith('refs/heads/')) out.push({ kind: 'branch', name: part.slice(11) });
    else if (part.startsWith('refs/remotes/') && !part.endsWith('/HEAD')) out.push({ kind: 'remote', name: part.slice(13) });
  }
  return out;
}

// La salida de log con -z y seis campos separados por NUL. → [{ hash, parents, author, at, subject, refs }]
function parseLog(stdout) {
  const parts = String(stdout || '').split('\0');
  const out = [];
  for (let i = 0; i + 5 < parts.length; i += 6) {
    const hash = parts[i].replace(/^\n/, ''); // tras el NUL que cierra el anterior puede venir un salto
    if (!FULL_HASH.test(hash)) break;
    out.push({ hash, parents: parts[i + 1].split(' ').filter((p) => FULL_HASH.test(p)), author: parts[i + 2].slice(0, 120), at: Number(parts[i + 3]) * 1000 || 0, subject: parts[i + 4].slice(0, 300), refs: parseRefs(parts[i + 5]) });
  }
  return out;
}

// Cuántos archivos tienen cambios pendientes (porcelain v2 con -z: los «2» llevan detrás el nombre de antes).
function countPending(stdout) {
  const parts = String(stdout || '').split('\0');
  let n = 0;
  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i];
    if (/^[1u?] /.test(p)) n += 1;
    else if (p.startsWith('2 ')) { n += 1; i += 1; }
  }
  return n;
}

// «ahead 3, behind 1», «ahead 2», «gone» o '' (al día) → { ahead, behind, gone }.
function parseTrack(text) {
  const t = String(text || '');
  return { ahead: Number((t.match(/ahead (\d+)/) || [])[1] || 0), behind: Number((t.match(/behind (\d+)/) || [])[1] || 0), gone: t === 'gone' };
}

// La salida de for-each-ref para las tarjetas (una línea por rama, campos separados por NUL): las de este
// equipo y las del servidor que no tienen copia aquí. Fuera, «origin/HEAD» (solo apunta a otra) y la
// principal del servidor. → [{ name, local, hash, at, author, subject, upstream, gone }]
function parseBranches(stdout, main = '') {
  const all = String(stdout || '').split('\n').filter(Boolean).map((line) => {
    const [ref, hash, at, author, subject, upstream, track, symref] = line.split('\0');
    const local = ref.startsWith('refs/heads/');
    return { name: ref.replace(/^refs\/(?:heads|remotes)\//, ''), local, hash: hash || '', at: Number(at) * 1000 || 0, author: (author || '').slice(0, 120), subject: (subject || '').slice(0, 300), upstream: upstream || '', gone: parseTrack(track).gone, points: Boolean(symref) };
  }).filter((b) => FULL_HASH.test(b.hash) && !b.points);
  const here = all.filter((b) => b.local);
  const names = new Set([main, ...here.map((b) => b.name)].filter(Boolean));
  const linked = new Set(here.map((b) => b.upstream).filter(Boolean));
  return all.filter((b) => b.local || (!linked.has(b.name) && !names.has(b.name.replace(/^[^/]+\//, ''))));
}

// Los carriles del árbol, de arriba abajo (lo más nuevo, arriba). Cada fila dice en qué carril va su
// punto (lane), su color (0: main, lo publicado, siguiendo sus primeros padres; los demás, uno por rama),
// las líneas que la cruzan sin parar (through), las que llegan a su punto desde arriba (into), las que
// salen de él hacia abajo, a cada padre (out), y las de un carril que se pasa al suyo (moves). Los carriles
// no se mueven de sitio mientras siguen: así las líneas que cruzan van rectas. Un padre que no está entre los
// leídos deja su línea hasta abajo.
// El primer carril es solo de main, y cada rama va en el suyo hasta el commit de main del que sale (lo pidió
// el usuario el 2026-12-28: con main parada, la rama iba en su mismo carril y no se notaba hasta unirla).
// Por encima de su primer commit de la lista, main no tiene puntos, pero sigue ahí: idle dice qué trozo de su
// carril va a trazos ('start', de media fila abajo; 'all', entera; 'end', hasta su punto; null, ninguno).
// No hay tope de carriles (uno pondría uniones que no existen): la ventana deja desplazarse de lado.
function layoutLanes(commits, mainSet = new Set()) {
  const lanes = []; // en cada carril, el hash que espera
  const colorOf = []; // el color de cada carril
  const reserved = mainSet.size ? 1 : 0; // el carril de main, aunque arriba aún no haya nada suyo
  const mainTip = (commits.find((c) => mainSet.has(c.hash)) || { hash: '' }).hash;
  let mainSeen = !reserved; // si ya ha salido algún commit de main
  let next = 1;
  const newColor = () => { const c = next; next = next >= 6 ? 1 : next + 1; return c; };
  const free = () => { let i = reserved; while (lanes[i]) i += 1; return i; };
  const rows = [];
  for (const c of commits) {
    const before = lanes.slice();
    const into = [];
    before.forEach((h, j) => { if (h === c.hash) into.push({ from: j, color: colorOf[j] }); });
    let lane = mainSet.has(c.hash) ? 0 : lanes.indexOf(c.hash);
    if (lane < 0) { lane = free(); colorOf[lane] = newColor(); }
    const color = mainSet.has(c.hash) ? 0 : colorOf[lane];
    lanes[lane] = c.hash;
    colorOf[lane] = color;
    for (let j = 0; j < lanes.length; j += 1) if (j !== lane && lanes[j] === c.hash) lanes[j] = null;
    const out = [];
    const moves = []; // carriles que, en esta fila, se pasan a otro (de arriba de uno a abajo del otro)
    const [first, ...rest] = c.parents;
    if (first) {
      // Un commit de main lo esperan todas las ramas que salen de él, cada una en su carril.
      const k = mainSet.has(first) ? -1 : lanes.indexOf(first);
      // Si otro carril ya espera a su padre, se queda el de la izquierda (con su color): así una rama que
      // recibe otra sigue con el suyo (vista el 2026-12-21: tras unir «carrusel», «nueva-portada» seguía naranja).
      if (k >= 0 && k < lane) { lanes[lane] = null; out.push({ to: k, color }); }
      else if (k > lane) { lanes[k] = null; lanes[lane] = first; out.push({ to: lane, color }); moves.push({ from: k, to: lane, color: colorOf[k] }); }
      else { lanes[lane] = first; out.push({ to: lane, color }); }
    } else lanes[lane] = null; // el primero de la historia
    for (const p of rest) {
      let k = p === mainTip ? 0 : lanes.indexOf(p); // lo último de main, unido a una rama: por su carril
      if (k === 0) { lanes[0] = p; colorOf[0] = mainSet.has(p) ? 0 : colorOf[0]; }
      if (k < 0) { k = free(); lanes[k] = p; colorOf[k] = mainSet.has(p) ? 0 : newColor(); }
      out.push({ to: k, color: colorOf[k] });
    }
    while (lanes.length > reserved && !lanes[lanes.length - 1]) lanes.pop();
    const through = [];
    before.forEach((h, j) => { if (h && h !== c.hash && lanes[j] === h) through.push({ lane: j, color: colorOf[j] }); });
    // Si una rama trae main de una unión, su línea ya viene por este carril: ahí no hacen falta los trazos.
    let idle = /** @type {'start' | 'all' | 'end' | null} */ (null);
    if (!mainSeen && !before[0]) {
      if (lane === 0) idle = rows.length ? 'end' : null;
      else if (rows.length) idle = 'all';
      else idle = lanes[0] ? null : 'start';
    }
    if (lane === 0) mainSeen = true;
    const width = Math.max(before.length, lanes.length, lane + 1);
    rows.push({ lane, color, into, out, through, moves, idle, width });
  }
  return rows;
}

/**
 * run y programs: los de git.js (en las pruebas, de mentira); exe: el git de la app (main.js, el de junto a
 * Git Bash si no está en el PATH), el mismo para leer y para mirar los programas del proyecto.
 * @param {{ exe?: string | null, run?: (args: string[], o: { cwd: string, timeout: number }) => Promise<{ ok: boolean, stdout: string, missing?: boolean }>, programs?: (cwd: string, o?: object) => Promise<{ ok: boolean, found: string[] }> }} [o]
 */
function createGitHistory({ exe = null, run = /** @type {any} */ (runGit), programs = projectPrograms } = {}) {
  const withExe = exe ? { exe } : {};
  const git = (args, cwd, timeout = 10000) => run(args, { cwd, timeout, ...withExe });

  // La rama que hace de main: main, master o la que GitHub tiene por principal (origin/HEAD).
  async function mainBranch(top, heads) {
    for (const name of ['main', 'master']) if (heads.some((b) => b.name === name)) return name;
    const r = await git(['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'], top);
    const remote = r.ok ? r.stdout.trim().replace(/^origin\//, '') : '';
    return heads.some((b) => b.name === remote) ? remote : '';
  }

  /**
   * @param {string} folder la carpeta de la pestaña
   * @param {{ scope?: string, limit?: number }} [o]
   */
  async function history(folder, { scope = 'all', limit = LIMIT } = {}) {
    if (!folder) return { ok: false, reason: 'nogit' };
    let wanted = SCOPES.has(scope) ? scope : 'all';
    const max = Math.max(1, Math.min(MAX_LIMIT, Math.floor(Number(limit) || LIMIT)));
    const topRun = await git(['rev-parse', '--show-toplevel'], folder);
    if (!topRun.ok) return { ok: false, reason: topRun.missing ? 'nogitprogram' : 'nogit' };
    const top = topRun.stdout.trim();
    const [sym, headRun, refsRun] = await Promise.all([
      git(['symbolic-ref', '-q', '--short', 'HEAD'], top),
      git(['rev-parse', '-q', '--verify', 'HEAD^{commit}'], top),
      git(['for-each-ref', '--format=%(refname)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(objectname)', 'refs/heads'], top),
    ]);
    const headHash = headRun.ok ? headRun.stdout.trim() : '';
    const heads = (refsRun.ok ? refsRun.stdout.split('\n') : []).filter(Boolean).map((line) => {
      const [ref, upstream, track, hash] = line.split('\0');
      return { name: ref.replace(/^refs\/heads\//, ''), upstream: upstream || '', ...parseTrack(track), hash: hash || '' };
    }).slice(0, 500);
    const current = sym.ok ? sym.stdout.trim() : '';
    const main = await mainBranch(top, heads);
    if (wanted === 'main' && !main) wanted = 'all'; // sin saber cuál es la principal, la ventana no ofrece ese filtro
    const base = { ok: true, top, scope: wanted, branch: current, detached: !current && Boolean(headHash), head: headHash, main, branches: heads.map((b) => ({ ...b, current: b.name === current })) };
    if (!headHash && !heads.length) return { ...base, empty: true, commits: [], rows: [], more: false, pending: null, version: '' };

    const refs = wanted === 'main' ? [`refs/heads/${main}`] : wanted === 'mine' || !heads.length ? ['HEAD'] : ['--branches', '--remotes', '--tags', ...(headHash ? ['HEAD'] : [])];
    const logRun = await git(['log', ...QUIET, '--decorate=full', '--topo-order', '-z', `-n${max + 1}`, '--format=%H%x00%P%x00%an%x00%at%x00%s%x00%D', ...refs, '--'], top, 15000);
    if (!logRun.ok) return { ...base, ok: false, reason: 'error' }; // ni se ha podido leer (o ha tardado demasiado)
    const all = parseLog(logRun.stdout);
    const commits = all.slice(0, max);

    // main sigue sus primeros padres desde su punta (lo que se publicó, y en ese orden). Se le pregunta a git
    // porque su punta puede no estar entre los leídos («solo la tuya», con main más adelante).
    const lineRun = main ? await git(['rev-list', '--first-parent', `-n${MAX_MAIN}`, `refs/heads/${main}`, '--'], top) : { ok: false, stdout: '' };
    const line = new Set(lineRun.ok ? lineRun.stdout.split('\n') : []);
    const mainSet = new Set(commits.map((c) => c.hash).filter((h) => line.has(h)));
    // Una rama recién creada no tiene ningún commit suyo, así que en el árbol no se vería: va arriba, en su
    // carril, con la línea hasta el commit de main en el que está (start; no es un commit).
    const starts = Boolean(current) && current !== main && wanted !== 'main' && mainSet.has(headHash);
    const rows = layoutLanes(starts ? [{ hash: 'start', parents: [headHash] }, ...commits] : commits, mainSet);
    const start = starts ? { name: current, row: rows.shift() } : null;

    // Cambios pendientes: solo si el proyecto no trae programas que git lanzaría al mirarlos.
    /** @type {number | null} */
    let pending = null;
    let pendingWhy = '';
    const progs = await programs(top, withExe).catch(() => ({ ok: false, found: [] }));
    if (progs.ok && !progs.found.length) {
      const st = await git(['status', '--porcelain=v2', '-z', '--untracked-files=all'], top, 8000);
      if (st.ok) pending = countPending(st.stdout); else pendingWhy = 'error';
    } else pendingWhy = progs.ok ? 'programs' : 'error';
    const tag = headHash ? await git(['describe', '--tags', '--abbrev=0', 'HEAD'], top) : { ok: false, stdout: '' };
    // Lo que lleva la rama en la que estás frente a la principal (lo que entraría al unirla).
    /** @type {{ ahead: number, behind: number } | null} */
    let vsMain = null;
    if (headHash && main && current !== main) {
      const lr = await git(['rev-list', '--left-right', '--count', `refs/heads/${main}...HEAD`], top);
      const [behind, ahead] = lr.ok ? lr.stdout.trim().split(/\s+/).map(Number) : [];
      if (Number.isFinite(ahead) && Number.isFinite(behind)) vsMain = { ahead, behind };
    }

    return {
      ...base,
      empty: false,
      commits: commits.map((c) => ({ ...c, main: mainSet.has(c.hash) })),
      rows,
      start,
      more: all.length > max && max < MAX_LIMIT,
      limit: max,
      pending,
      pendingWhy,
      vsMain,
      version: tag.ok ? tag.stdout.trim().slice(0, 80) : '',
    };
  }

  // Las ramas, para las tarjetas del lateral: cuánto lleva cada una que la principal no tenga (ahead) y al
  // revés (behind), los mensajes de lo suyo (own) y el último commit que comparten (base: donde se separan).
  // Va aparte de history: son varias órdenes por rama, y la lista de commits no tiene que esperarlas.
  async function branches(folder) {
    if (!folder) return { ok: false };
    const topRun = await git(['rev-parse', '--show-toplevel'], folder);
    if (!topRun.ok) return { ok: false };
    const top = topRun.stdout.trim();
    const [sym, refsRun] = await Promise.all([
      git(['symbolic-ref', '-q', '--short', 'HEAD'], top),
      git(['for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(objectname)%00%(committerdate:unix)%00%(authorname)%00%(contents:subject)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(symref)', 'refs/heads', 'refs/remotes'], top),
    ]);
    if (!refsRun.ok) return { ok: false };
    const current = sym.ok ? sym.stdout.trim() : '';
    const main = await mainBranch(top, parseBranches(refsRun.stdout).filter((b) => b.local));
    const all = parseBranches(refsRun.stdout, main);
    // La tuya y la principal, siempre y las primeras.
    const rank = (b) => (b.local && b.name === current ? 0 : b.local && b.name === main ? 1 : 2);
    const list = [0, 1, 2].flatMap((n) => all.filter((b) => rank(b) === n)).slice(0, MAX_BRANCHES);
    const tip = (all.find((b) => b.local && b.name === main) || { hash: '' }).hash;

    const measure = async (b) => {
      const card = { ...b, current: b.local && b.name === current, main: b.local && b.name === main, ahead: /** @type {number | null} */ (null), behind: /** @type {number | null} */ (null), base: '', own: /** @type {string[]} */ ([]) };
      if (!tip || card.main) return card;
      const count = await git(['rev-list', '--left-right', '--count', `${tip}...${b.hash}`, '--'], top);
      const [behind, ahead] = count.ok ? count.stdout.trim().split(/\s+/).map(Number) : [];
      if (!Number.isFinite(ahead) || !Number.isFinite(behind)) return card; // no se sabe: la tarjeta no inventa nada
      const [base, own] = await Promise.all([
        ahead ? git(['merge-base', tip, b.hash], top) : { ok: true, stdout: b.hash }, // ya está toda en la principal
        ahead ? git(['log', ...QUIET, '--no-merges', '-z', '-n3', '--format=%s', `${tip}..${b.hash}`, '--'], top) : { ok: true, stdout: '' },
      ]);
      return { ...card, ahead, behind, base: base.ok ? base.stdout.trim() : '', own: own.ok ? own.stdout.split('\0').map((s) => s.trim().slice(0, 200)).filter(Boolean) : [] };
    };
    // De seis en seis: en Windows cada orden es un programa que se abre.
    const cards = [];
    for (let i = 0; i < list.length; i += 6) cards.push(...await Promise.all(list.slice(i, i + 6).map(measure)));
    return { ok: true, main, branches: cards, more: all.length - list.length };
  }

  // El detalle de un commit: lo que dice y los archivos que cambió (con una fusión, frente a su primer
  // padre: lo que entró en la rama). hash: completo y comprobado por quien llama.
  async function commit(folder, hash) {
    if (!folder || !FULL_HASH.test(String(hash || ''))) return { ok: false };
    const topRun = await git(['rev-parse', '--show-toplevel'], folder);
    if (!topRun.ok) return { ok: false };
    const top = topRun.stdout.trim();
    const [head, files] = await Promise.all([
      git(['show', ...QUIET, '-s', '--format=%H%x00%an%x00%at%x00%s%x00%b', hash, '--'], top),
      git(['show', ...QUIET, '--no-ext-diff', '--no-textconv', '--format=', '--numstat', '-z', '--diff-merges=first-parent', hash, '--'], top, 15000),
    ]);
    if (!head.ok) return { ok: false };
    const [h, author, at, subject, ...body] = head.stdout.split('\0');
    if (h.trim() !== hash) return { ok: false };
    const list = [];
    let total = 0;
    const parts = files.ok ? files.stdout.split('\0') : [];
    for (let i = 0; i < parts.length; i += 1) {
      const m = parts[i].replace(/^\n/, '').match(/^(-|\d+)\t(-|\d+)\t(.*)$/s);
      if (!m) continue;
      let file = m[3];
      let from = '';
      if (!file) { from = parts[i + 1] || ''; file = parts[i + 2] || ''; i += 2; } // renombrado: antes y después
      total += 1;
      if (list.length < MAX_FILES) list.push({ path: file.slice(0, 400), from: from.slice(0, 400), added: m[1] === '-' ? null : Number(m[1]), removed: m[2] === '-' ? null : Number(m[2]) });
    }
    return { ok: true, hash, author: author.slice(0, 120), at: Number(at) * 1000 || 0, subject: subject.slice(0, 300), body: body.join('\0').trim().slice(0, MAX_BODY), files: list, moreFiles: total > list.length, filesError: !files.ok };
  }

  return { history, branches, commit };
}

module.exports = { createGitHistory, layoutLanes, parseRefs, parseBranches, countPending, FULL_HASH, LIMIT };
