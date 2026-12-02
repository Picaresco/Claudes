// «Optimiza»: cómo está el proyecto (git, rama y cambios sin confirmar). Lo usan la preparación
// de una mejora (el último commit de su rama, main.js) y «Aplicar» (optimize-apply.js), que
// solo une la mejora si nada ha cambiado. El resto de «Optimiza» está en optimize-hint.js.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { findGit, gitNearBash, runGit, projectPrograms } = require('./git');
const { ensureRepo, unsuitable, leftOut, secretName, scanBlobs, networkDrives, MAX_FILES, MAX_TOTAL } = require('./git-init');

const GIT_MS = 8000;

// Cómo está el proyecto: { ok, git, dirty, branch } o { ok: false, error }.
async function checkProject(folder, { gitBash = null } = {}) {
  let isDir = false;
  try { isDir = Boolean(folder) && fs.statSync(folder).isDirectory(); } catch { /* no existe */ }
  if (!isDir) return { ok: false, error: 'La carpeta de este proyecto ya no existe.' };
  // Junto a su bash o en el PATH; nunca un «git» que haya en la carpeta del proyecto (git.js).
  const options = { cwd: folder, exe: gitNearBash(gitBash) || findGit(), timeout: GIT_MS };
  const inside = await runGit(['rev-parse', '--is-inside-work-tree'], options);
  if (inside.missing) return { ok: false, error: 'Optimiza necesita git. Instala Git for Windows (git-scm.com).' };
  if (!inside.ok || inside.stdout.trim() !== 'true') return { ok: true, git: false, dirty: false, branch: null };
  // Si el proyecto define programas que git ejecutaría al comparar, no se mira si hay cambios: se
  // da por hecho que los hay (y entonces no se aplica nada).
  const own = await projectPrograms(folder, { exe: options.exe, timeout: GIT_MS });
  const [status, head] = await Promise.all([
    own.ok && !own.found.length ? runGit(['status', '--porcelain'], options) : { ok: false },
    runGit(['rev-parse', '--abbrev-ref', 'HEAD'], options),
  ]);
  const branch = head.ok ? head.stdout.trim() : '';
  return { ok: true, git: true, dirty: status.ok ? status.stdout.trim() !== '' : true, branch: branch && branch !== 'HEAD' ? branch : null };
}

// El proyecto para preparar una mejora: su rama y su último commit.
// → { ok, folder, branch, sha } o { ok: false, error }.
async function projectHead(folder, { gitBash = null } = {}) {
  const project = await checkProject(folder, { gitBash });
  if (!project.ok) return { ok: false, error: project.error };
  if (!project.git) return { ok: false, error: 'el proyecto no usa git' };
  const head = await runGit(['rev-parse', '--verify', '-q', 'HEAD'], { cwd: folder, exe: gitNearBash(gitBash) || findGit(), timeout: GIT_MS });
  if (!head.ok) return { ok: false, error: 'el proyecto no tiene ningún commit' };
  if (!project.branch) return { ok: false, error: 'el proyecto no está en ninguna rama' };
  return { ok: true, folder, branch: project.branch, sha: head.stdout.trim() };
}

// ── ¿Se puede preparar una mejora aquí? ──
// Antes de gastar nada (ni preguntar a Haiku), y otra vez justo antes de preparar.
// → { state, reason?, branch?, files?, first? }
//   'ready'   su rama, con su último commit y sin cambios sin guardar: se prepara tal cual;
//   'save'    hay `files` cambios sin guardar en la rama `branch` (first: aún sin ningún commit):
//             con un clic, ClaudHome los guarda en un commit (saveState) y prepara desde ahí;
//   'git'     no usa git y la carpeta es apta: con un clic, se activa (git-init.js);
//   'blocked' no se puede, por `reason` (que se puede arreglar o no): sin git en el equipo,
//             carpeta de red, sin git en una carpeta general o de OneDrive (ahí no se crea un
//             repositorio; si el usuario ya tiene uno, se usa), dentro de otro repositorio, un
//             repositorio que git no puede leer, sin rama, vacío, una operación de git a medias,
//             cambios a medio preparar o filtros de git. Si algo no se puede comprobar, tampoco.
const IN_PROGRESS = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'sequencer', 'rebase-merge', 'rebase-apply', 'BISECT_LOG'];
const STATUS_MS = 30000;
const C_LOCALE = { LANGUAGE: 'C', LC_ALL: 'C' }; // los mensajes de git, en inglés, para reconocerlos
const sameDir = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const realDir = (p) => { try { return fs.realpathSync.native(path.resolve(p)); } catch { return path.resolve(p); } };
// El git de la app: junto a su bash o en el PATH; nunca uno que haya en la carpeta del proyecto.
const gitExe = (gitBash) => gitNearBash(gitBash) || findGit();

// ¿Está en la red? Una carpeta compartida (\\servidor\…) o una unidad conectada a una.
async function onNetwork(folder, drives) {
  const full = path.resolve(folder);
  if ([full, realDir(folder)].some((p) => p.startsWith('\\\\') || p.startsWith('//'))) return true;
  const drive = path.parse(full).root.slice(0, 2).toUpperCase();
  return /^[A-Z]:$/.test(drive) && (await drives()).includes(drive);
}

// ¿Hay una operación de git a medias (una fusión, un rebase, un cherry-pick o un revert de varios
// commits, un bisect)? run(args): git en el proyecto. → true / false, o null si no se sabe.
async function midOperation(run) {
  const gitDir = await run(['rev-parse', '--absolute-git-dir']);
  if (!gitDir.ok) return null;
  const dir = gitDir.stdout.trim();
  return IN_PROGRESS.some((name) => fs.existsSync(path.join(dir, name)));
}

// Los cambios sin guardar: [{ code, rel }] (sin los preparados con git add, que se comprueban antes).
// Otro repositorio dentro sale como «carpeta/»: se quita la barra, como lo nombra git al guardarlo.
async function changes(folder, opts) {
  const status = await runGit(['status', '--porcelain=v1', '-z', '--untracked-files=all'], { ...opts, timeout: STATUS_MS, maxBuffer: 64 * 1024 * 1024 });
  if (!status.ok) return null;
  return status.stdout.split('\0').filter(Boolean).map((entry) => ({ code: entry.slice(0, 2), rel: entry.slice(3).replace(/\/$/, '') }));
}

async function prepState(folder, { gitBash = null, drives = networkDrives } = {}) {
  const blocked = (reason) => ({ state: 'blocked', reason });
  let isDir = false;
  try { isDir = Boolean(folder) && fs.statSync(folder).isDirectory(); } catch { /* no existe */ }
  if (!isDir) return blocked('la carpeta de este proyecto ya no existe');
  const exe = gitExe(gitBash);
  if (!exe) return blocked('git no está instalado en este equipo (Git for Windows, git-scm.com)');
  // En la red, git y las pruebas irían muy lentos (y la copia sería enorme): ni con git ni sin él.
  if (await onNetwork(folder, drives)) return blocked('la carpeta está en la red (una carpeta compartida o una unidad conectada)');
  const opts = { cwd: folder, exe, timeout: GIT_MS };
  const run = (args) => runGit(args, opts);
  const top = await runGit(['rev-parse', '--show-toplevel'], { ...opts, env: C_LOCALE });
  if (!top.ok) {
    // Solo «no es un repositorio» lleva a activar git; cualquier otra cosa (un repositorio sin
    // carpeta de trabajo, de otro propietario, roto…) se dice y no se toca.
    const first = top.stderr.trim().split(/\r?\n/)[0].slice(0, 120);
    if (!/not a git repository/i.test(top.stderr)) return blocked(`git no puede leer el repositorio de esta carpeta (${first || 'sin respuesta'})`);
    const why = unsuitable(realDir(folder)) || unsuitable(path.resolve(folder));
    if (why) return blocked(`la carpeta ${why}`);
    if (fs.existsSync(path.join(folder, '.git'))) return blocked(`git no puede leer el repositorio de esta carpeta (${first})`);
    return { state: 'git' };
  }
  if (!sameDir(realDir(top.stdout.trim()), realDir(folder))) return blocked('la carpeta está dentro de otro proyecto de git: abre la carpeta principal');
  const mid = await midOperation(run);
  if (mid === null) return blocked('git no ha podido leer el repositorio');
  if (mid) return blocked('hay una operación de git a medias (una fusión, un rebase, un revert…): termínala primero');
  const own = await projectPrograms(folder, { exe, timeout: GIT_MS });
  if (!own.ok || own.found.length) return blocked('el proyecto usa filtros de git (por ejemplo, Git LFS) que no se pueden reproducir en una copia');
  const branch = (await run(['symbolic-ref', '--short', '-q', 'HEAD'])).stdout.trim();
  if (!branch) return blocked('el proyecto no está en ninguna rama');
  const head = await run(['rev-parse', '--verify', '-q', 'HEAD']);
  // Lo preparado a medias con git add es una decisión del usuario: no se mezcla con nada. Si no se
  // puede saber, tampoco se sigue.
  let staged;
  if (head.ok) {
    const diff = await run(['diff', '--cached', '--quiet']);
    if (!diff.ok && diff.code !== 1) return blocked('git no ha podido ver los cambios del proyecto');
    staged = !diff.ok;
  } else {
    const listed = await run(['ls-files', '-z']);
    if (!listed.ok) return blocked('git no ha podido ver los cambios del proyecto');
    staged = listed.stdout.length > 0;
  }
  if (staged) return blocked('hay cambios preparados a medias (git add): guárdalos o quítalos tú primero');
  const list = await changes(folder, opts);
  if (!list) return blocked('git no ha podido ver los cambios del proyecto');
  if (!head.ok) return list.length ? { state: 'save', first: true, branch, files: list.length } : blocked('el proyecto está vacío: aún no hay nada que mejorar');
  if (list.length) return { state: 'save', first: false, branch, files: list.length };
  return { state: 'ready', branch };
}

// ── Guardar el estado actual (con el clic del usuario) ──
// Un commit «Estado antes de optimizar» en su rama, con todos los cambios sin guardar (también los
// archivos nuevos que git no ignora). Se hace aparte, para que sea exactamente lo revisado:
//   1. se prepara en un índice temporal (el del usuario no se toca) y se fija en un árbol;
//   2. de ese árbol se comprueba que solo cambia lo que se vio, y cada archivo tal como ha quedado
//      dentro: nada con pinta de clave (secrets.js) ni con nombre de llevarlas (.env, *.pem…),
//      nada nuevo de lo que se regenera (node_modules…), ningún otro repositorio dentro, ni
//      textos demasiado grandes para revisarlos. Si algo no cuadra, no se guarda nada y se dice;
//   3. el commit es ese árbol, y la rama avanza solo si sigue en la misma rama y en el mismo
//      commit de partida (si no, no se guarda nada);
//   4. el índice del usuario se pone al día solo en esos archivos (no en los que haya preparado
//      él mientras tanto).
// Con la identidad de git del usuario (lo que falte, de ClaudHome), sin firmar y sin ganchos.
// branch: la rama que el usuario ha visto en la tarjeta. → { ok, sha, files } o { ok: false, reason }
const SAVE_MESSAGE = 'Estado antes de optimizar (ClaudHome)';
const WHO = ['user.name=ClaudHome', 'user.email=claudhome@localhost'];

// La identidad para un commit de ClaudHome: la del usuario; lo que le falte, de ClaudHome.
// run(args): git en el proyecto. → opciones «clave=valor» para runGit.
async function identity(run) {
  const [name, email] = await Promise.all([run(['config', 'user.name']), run(['config', 'user.email'])]);
  return [name.ok && name.stdout.trim() ? null : WHO[0], email.ok && email.stdout.trim() ? null : WHO[1]].filter(Boolean);
}

// Lo que cambia del commit `base` (o de nada) al árbol `tree`, sin buscar renombrados:
// [{ status: 'A' | 'M' | 'T' | 'D', mode, sha, rel }] o null si git no ha podido decirlo.
async function treeChanges(run, base, tree) {
  if (!base) {
    const listed = await run(['ls-tree', '-r', '-z', '--full-tree', tree]);
    if (!listed.ok) return null;
    return listed.stdout.split('\0').filter(Boolean).map((line) => {
      const tab = line.indexOf('\t');
      const [mode, , sha] = line.slice(0, tab).split(' ');
      return { status: 'A', mode, sha, rel: line.slice(tab + 1) };
    });
  }
  const diff = await run(['diff-tree', '-r', '-z', '--no-renames', base, tree]);
  if (!diff.ok) return null;
  const parts = diff.stdout.split('\0');
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    // «:<modo antes> <modo después> <sha antes> <sha después> <estado>», y la ruta.
    const meta = parts[i].startsWith(':') ? parts[i].slice(1).split(' ') : [];
    if (meta.length !== 5) return null;
    out.push({ status: meta[4][0], mode: meta[1], sha: meta[3], rel: parts[i + 1] });
  }
  return out;
}

const SCAN_PROBLEM = {
  secret: (rel) => `${rel} parece llevar una clave: no se guarda nada (añádelo a .gitignore o guárdalo tú)`,
  big: (rel) => `${rel} es demasiado grande para revisarlo: no se guarda nada (guárdalo tú)`,
  total: () => `los cambios son demasiado grandes para guardarlos de una vez (más de ${Math.round(MAX_TOTAL / 1048576)} MB)`,
  unreadable: () => 'git no ha podido leer lo preparado: no se guarda nada',
};

async function saveState(folder, { gitBash = null, log = () => {}, branch = null, drives = networkDrives } = {}) {
  const no = (reason) => ({ ok: false, reason });
  const st = await prepState(folder, { gitBash, drives });
  if (st.state === 'ready') return { ok: true, sha: null, files: 0 };
  if (st.state !== 'save') return no(st.reason || 'aquí no se puede guardar el estado');
  if (branch && st.branch !== branch) return no(`el proyecto ha pasado a la rama «${st.branch}»`);
  const opts = { cwd: folder, exe: gitExe(gitBash), timeout: 60000 };
  const run = (args, more = {}) => runGit(args, { ...opts, ...more });
  const head = await run(['rev-parse', '--verify', '-q', 'HEAD']);
  const base = head.ok ? head.stdout.trim() : null;
  if (Boolean(base) === st.first) return no('el proyecto ha cambiado mientras se guardaba');
  const list = await changes(folder, opts);
  if (!list) return no('git no ha podido ver los cambios del proyecto');
  if (!list.length) return { ok: true, sha: null, files: 0 };
  if (list.length > MAX_FILES) return no(`hay demasiados cambios para guardarlos de una vez (más de ${MAX_FILES})`);
  const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'claudhome-guardar-'));
  const apart = (args, more = {}) => run(args, { env: { GIT_INDEX_FILE: path.join(tmp, 'index') }, ...more });
  try {
    // 1. En un índice aparte, desde el último commit: lo de ahora en esos archivos, y fijado.
    if (base && !(await apart(['read-tree', base])).ok) return no('git no ha podido preparar el guardado');
    const add = await apart(['--literal-pathspecs', 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: list.map((c) => c.rel).join('\0'), timeout: 120000 });
    if (!add.ok) return no(`git add ha fallado: ${add.stderr.trim().split(/\r?\n/)[0].slice(0, 160)}`);
    const written = await apart(['write-tree']);
    if (!written.ok) return no('git no ha podido preparar el guardado');
    const tree = written.stdout.trim();
    // 2. Lo que de verdad cambia en ese árbol: solo lo visto, y revisado tal como está dentro.
    const entries = await treeChanges(run, base, tree);
    if (!entries) return no(SCAN_PROBLEM.unreadable());
    const seen = new Set(list.map((c) => c.rel));
    if (entries.some((e) => !seen.has(e.rel))) return no('lo preparado no coincide con los cambios revisados: no se guarda nada');
    if (!entries.length) return { ok: true, sha: null, files: 0 };
    const kept = entries.filter((e) => e.status !== 'D');
    for (const e of kept) {
      if (e.mode === '160000') return no(`${e.rel} es otro repositorio de git (un submódulo): guárdalo tú primero`);
      if (secretName(e.rel) || (e.status === 'A' && leftOut(e.rel))) return no(`${e.rel} suele llevar claves o no debe guardarse: añádelo a .gitignore o guárdalo tú`);
    }
    const wrong = await scanBlobs(run, kept, { maxTotal: MAX_TOTAL });
    if (wrong) return no(SCAN_PROBLEM[wrong.problem](wrong.rel));
    // 3. El commit, con ese árbol; la rama avanza solo si nada se ha movido.
    const commit = await run(['commit-tree', tree, ...(base ? ['-p', base] : []), '--no-gpg-sign', '-m', SAVE_MESSAGE], { config: await identity(run) });
    if (!commit.ok) return no(`git no ha podido hacer el commit: ${commit.stderr.trim().split(/\r?\n/)[0].slice(0, 160)}`);
    const sha = commit.stdout.trim();
    const ref = `refs/heads/${st.branch}`;
    if ((await run(['symbolic-ref', '-q', 'HEAD'])).stdout.trim() !== ref) return no('el proyecto ha cambiado de rama mientras se guardaba: no se ha guardado nada');
    const moved = await run(['update-ref', '-m', 'ClaudHome: estado antes de optimizar', ref, sha, base || '']);
    if (!moved.ok) return no('el proyecto ha cambiado mientras se guardaba: no se ha guardado nada');
    // 4. El índice del usuario, al día en esos archivos; lo que él haya preparado mientras, no.
    const mine = base ? await run(['diff-index', '--cached', '--name-only', '-z', '--no-renames', base]) : await run(['ls-files', '-z']);
    const his = new Set(mine.ok ? mine.stdout.split('\0').filter(Boolean) : entries.map((e) => e.rel));
    const reset = entries.map((e) => e.rel).filter((rel) => !his.has(rel));
    const synced = reset.length ? await run(['--literal-pathspecs', 'reset', '-q', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: reset.join('\0'), timeout: 120000 }) : { ok: true };
    log(`Optimiza: estado guardado en «${st.branch}» antes de preparar una mejora (${entries.length} archivo${entries.length === 1 ? '' : 's'}, ${sha.slice(0, 8)})${synced.ok ? '' : '; el índice de git no se ha podido poner al día (git status lo verá distinto hasta un git reset)'}`);
    return { ok: true, sha, files: entries.length };
  } finally {
    await fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

// Activar git en un proyecto que no lo usa (con el clic del usuario): git-init.js, con su foto
// del estado actual (sin lo que parece llevar claves), un mensaje propio y el git de la app.
// → { ok, reason, excluded }
async function startGit(folder, { gitBash = null, log = () => {}, ensure = ensureRepo } = {}) {
  const exe = gitExe(gitBash);
  const made = await ensure(folder, { log, message: SAVE_MESSAGE, label: 'Optimiza', ...(exe ? { git: exe } : {}) });
  if (made.state === 'created' || made.state === 'exists') return { ok: true, reason: null, excluded: made.excluded || [] };
  return { ok: false, reason: made.reason || 'no se ha podido activar git' };
}

module.exports = { checkProject, projectHead, prepState, saveState, startGit, identity, midOperation, gitExe, SAVE_MESSAGE, WHO, C_LOCALE };
