// ── SuperPowers con Codex: un git local si la carpeta no tiene ─────
// La revisión de Codex (review.js) compara lo que cambia Claude con lo confirmado en git: sin
// repositorio no revisa nada. Al encender SuperPowers con Codex (al pulsar el botón, nunca al
// abrir una pestaña), si la carpeta del proyecto no tiene git se crea uno local con una foto
// del estado actual (un primer commit de «ClaudHome»). Sin remoto: nada sale del equipo.
// - No se crea en carpetas generales (la raíz de un disco, la del usuario, Escritorio,
//   Documentos, Descargas…), del sistema o de programas, de red (UNC o unidad conectada) ni
//   sincronizadas con OneDrive; tampoco si git no puede decir si ya es un repositorio
//   (permisos, propietario dudoso…), si dentro hay otro repositorio o si la foto sería muy
//   grande (más de 5 000 archivos o 200 MB).
// - Los archivos se eligen aquí, uno a uno: fuera lo pesado y lo que suele llevar claves
//   (node_modules, .env, *.pem…), los que llevan algo con pinta de clave (secrets.js) y los que no
//   se pueden revisar (textos de más de 2 MB o que no se dejan leer). También se apuntan en
//   .git/info/exclude para que no salgan como nuevos (no se crea ningún .gitignore en el
//   proyecto), pero eso no basta: un «!» en el .gitignore del proyecto manda más.
// - Lo que se guarda es exactamente lo revisado: se comprueba la lista de lo preparado y el
//   contenido que git tiene dentro (un editor puede cambiar un archivo mientras tanto). Si algo
//   no cuadra, no se guarda nada. Y si alguien hace un commit a la vez, se respeta.
// - git va como siempre en la app (git.js) y además sin plantilla y con la identidad ClaudHome
//   solo para ese commit. Si algo falla, se borra el .git creado (solo si lleva la marca de
//   ClaudHome), con todo lo que tuviera dentro, y se dice por qué.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { findGit, runGit } = require('./git');
const { scanText, decodeText } = require('./secrets');
const { repoRoot } = require('./review');
const { removeTree } = require('./fs-tree');

const MAX_FILES = 5000;
const MAX_TOTAL = 200 * 1024 * 1024;
const MAX_SCAN = 2 * 1024 * 1024; // un texto mayor no se revisa, así que tampoco entra
const MAX_BATCH = 16 * 1024 * 1024; // lo que se lee de una vez al comprobar lo guardado
const MARK = 'claudhome-init'; // dentro de .git: lo ha creado ClaudHome (solo entonces se borra)
const MESSAGE = 'ClaudHome: punto de partida para que Codex revise los cambios';
// Fuera de la foto: lo pesado que se regenera y lo que suele llevar claves.
const EXCLUDE = [
  'node_modules/', '.venv/', 'venv/', '__pycache__/', 'dist/', 'build/', '.next/', '.nuxt/', '.cache/', 'coverage/',
  '*.log', '.env', '.env.*', '*.pem', '*.key', '*.pfx', '*.p12', '.npmrc', '.pypirc', '.netrc', '.ssh/', '.aws/',
  'credentials*.json', 'service-account*.json', '.DS_Store', 'Thumbs.db', 'desktop.ini',
];

// Lo mismo que EXCLUDE, para mirarlo aquí: una carpeta de la ruta o el nombre del archivo.
const OUT_DIRS = new Set(EXCLUDE.filter((p) => p.endsWith('/')).map((p) => p.slice(0, -1).toLowerCase()));
const OUT_NAMES = EXCLUDE.filter((p) => !p.endsWith('/'))
  .map((p) => new RegExp(`^${p.replace(/[.+^$()|[\]{}\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i'));
function leftOut(rel) {
  const parts = rel.split('/');
  const name = parts.pop();
  return parts.some((dir) => OUT_DIRS.has(dir.toLowerCase())) || OUT_NAMES.some((re) => re.test(name));
}

// De esas carpetas, las que no siempre son lo que parecen: «dist», «build» y «coverage» suelen ser
// resultados generados, pero a veces son código (scripts/build/…). Si alguna con archivos se queda
// fuera se dice, porque Codex no revisará lo que cambie en ella. Las de dependencias y cachés
// (node_modules, .venv…) nunca se revisan: no se nombran.
const TELL_DIRS = new Set(['dist', 'build', 'coverage']);

// Las carpetas de TELL_DIRS que se quedan fuera de la foto por estas reglas: ['dist', 'scripts/build'].
// Las que el propio proyecto ya ignora (su .gitignore) no cuentan: no es cosa de la foto.
async function leftFolders(run) {
  const list = async (args) => {
    const out = await run(['ls-files', '--others', '--ignored', '--directory', '-z', ...args]);
    return out.ok ? out.stdout.split('\0').filter((rel) => rel.endsWith('/')).map((rel) => rel.slice(0, -1)) : [];
  };
  const ours = (await list(['--exclude-from=.git/info/exclude'])).filter((rel) => TELL_DIRS.has(rel.split('/').pop().toLowerCase()));
  if (!ours.length) return [];
  const theirs = await list(['--exclude-per-directory=.gitignore']);
  return ours.filter((rel) => !theirs.some((own) => rel === own || rel.startsWith(`${own}/`))).sort();
}

// Después de creado: ¿está ese archivo (ruta completa) en una carpeta que quedó fuera de la foto por
// su nombre? → { root, folder } (folder: «scripts/build») o null. Solo en un git creado por ClaudHome
// (su marca en .git) y solo si git lo ignora por las reglas de la foto (.git/info/exclude): lo que el
// proyecto ya ignora por su cuenta, o lo que alguien ha metido después en git, no es cosa de esto.
async function outsidePhoto(file, { run = runGit, git = findGit() } = {}) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || !git) return null;
  const found = repoRoot(path.dirname(file));
  if (!found || !fs.existsSync(path.join(found, '.git', MARK))) return null;
  let root;
  try { root = fs.realpathSync.native(found); } catch { return null; }
  const rel = path.relative(found, file).split(path.sep).join('/');
  const dirs = rel.split('/').slice(0, -1);
  const at = dirs.findIndex((dir) => TELL_DIRS.has(dir.toLowerCase()));
  if (at < 0 || rel.startsWith('..')) return null;
  // «<de dónde sale la regla>:<línea>:<regla>	<archivo>»; de un archivo que git ya sigue no dice nada.
  const out = await run(['check-ignore', '-v', '--', rel], { cwd: root, exe: git, config: ['core.quotepath=off'], timeout: 5000 });
  if (!out.ok || !/^\.git[\\/]info[\\/]exclude:\d+:/.test(out.stdout)) return null;
  return { root, folder: dirs.slice(0, at + 1).join('/') };
}

// Para decírselo al usuario: una frase (o nada).
function describeLeft(left) {
  if (!Array.isArray(left) || !left.length) return '';
  const names = left.slice(0, 3).map((rel) => `«${rel}»`);
  const more = left.length - names.length;
  const listed = more ? `${names.join(', ')} y ${more} más` : names.length > 1 ? `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}` : names[0];
  return left.length === 1
    ? `La carpeta ${listed} se ha quedado fuera porque por su nombre parece de resultados generados: Codex no revisará lo que cambie en ella.`
    : `Las carpetas ${listed} se han quedado fuera porque por su nombre parecen de resultados generados: Codex no revisará lo que cambie en ellas.`;
}

// Lo que por su nombre suele llevar claves (de EXCLUDE): ni siquiera un archivo que git ya sigue
// se guarda con ese nombre. Las plantillas (.env.example…) no las llevan.
const SECRET_DIRS = new Set(['.ssh', '.aws']);
const SECRET_NAMES = ['.env', '.env.*', '*.pem', '*.key', '*.pfx', '*.p12', '.npmrc', '.pypirc', '.netrc', 'credentials*.json', 'service-account*.json']
  .map((p) => new RegExp(`^${p.replace(/[.+^$()|[\]{}\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i'));
const TEMPLATE = /^\.env\.(example|sample|template|dist)$/i;
function secretName(rel) {
  const parts = rel.split('/');
  const name = parts.pop();
  return parts.some((dir) => SECRET_DIRS.has(dir.toLowerCase())) || (!TEMPLATE.test(name) && SECRET_NAMES.some((re) => re.test(name)));
}

const win = process.platform === 'win32';
const same = (a, b) => (win ? a.toLowerCase() === b.toLowerCase() : a === b);
// ¿Está `child` dentro de `parent` (o es la misma)? Por componentes, sin distinguir mayúsculas en Windows.
function inside(child, parent) {
  if (!parent) return false;
  const rel = path.relative(win ? parent.toLowerCase() : parent, win ? child.toLowerCase() : child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// Por qué no se debe convertir esta carpeta en un repositorio (null si se puede).
function unsuitable(dir, env = process.env, home = os.homedir()) {
  if (dir.startsWith('\\\\') || dir.startsWith('//')) return 'es una carpeta de red';
  if (same(path.parse(dir).root.replace(/[\\/]+$/, ''), dir.replace(/[\\/]+$/, ''))) return 'es la raíz de un disco';
  if (same(dir, home)) return 'es tu carpeta de usuario';
  const general = ['Desktop', 'Escritorio', 'Documents', 'Documentos', 'Downloads', 'Descargas', 'Pictures', 'Imágenes', 'Music', 'Música', 'Videos', 'Vídeos', 'Favorites', 'Links', 'Saved Games', 'Contacts', 'Searches'];
  if (general.some((name) => same(dir, path.join(home, name)))) return 'es una carpeta general del usuario (Escritorio, Documentos, Descargas…)';
  for (const key of ['OneDrive', 'OneDriveCommercial', 'OneDriveConsumer']) {
    if (env[key] && inside(dir, path.resolve(env[key]))) return 'está sincronizada con OneDrive (git dentro de OneDrive puede estropearse)';
  }
  if (inside(dir, path.join(home, 'OneDrive'))) return 'está sincronizada con OneDrive (git dentro de OneDrive puede estropearse)';
  for (const key of ['SystemRoot', 'windir', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'ProgramData', 'APPDATA', 'LOCALAPPDATA']) {
    if (env[key] && inside(dir, path.resolve(env[key]))) return 'es una carpeta del sistema o de programas';
  }
  return null;
}

// Unidades de Windows conectadas a carpetas de red («net use»): 'Z:' …
function networkDrives() {
  if (!win) return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'net.exe'), ['use'], { windowsHide: true, timeout: 5000, encoding: 'utf8' },
      (err, stdout) => resolve(err ? [] : [...String(stdout).matchAll(/\s([A-Z]:)\s+\\\\/gi)].map((m) => m[1].toUpperCase())));
  });
}

// Un patrón de .git/info/exclude que nombra exactamente ese archivo (desde la raíz).
const literal = (rel) => `/${rel.replace(/\\/g, '/').replace(/[*?[\]!#\\ ]/g, (c) => `\\${c}`)}`;

const HEAD = 8192; // lo que se lee de un archivo demasiado grande, para saber si es binario
const isBinary = (buf) => buf.length > 0 && decodeText(buf) === null;
const hasKey = (buf, rel) => { const text = decodeText(buf); return text !== null && scanText(text, rel).length > 0; };

// Un archivo antes de elegirlo: { state: 'ok' | 'secret' | 'unchecked', size }. Un enlace solo
// guarda a dónde apunta. De uno muy grande solo se lee el principio: si es binario, entra.
async function inspect(full, rel) {
  try {
    const st = await fs.promises.lstat(full);
    if (st.isSymbolicLink()) return { state: 'ok', size: 0 };
    if (!st.isFile()) return { state: 'unchecked', size: 0 };
    if (st.size <= MAX_SCAN) return { state: hasKey(await fs.promises.readFile(full), rel) ? 'secret' : 'ok', size: st.size };
    const handle = await fs.promises.open(full, 'r');
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEAD), 0, HEAD, 0);
      return { state: isBinary(buffer.subarray(0, bytesRead)) ? 'ok' : 'unchecked', size: st.size };
    } finally { await handle.close(); }
  } catch { return { state: 'unchecked', size: 0 }; }
}

// Revisa el contenido de esos blobs tal como los tiene git (no los archivos, que pueden haber
// cambiado): ninguno con claves ni demasiado grande para revisarlo (los binarios, sí), y entre
// todos no más de maxTotal. Se leen por tandas de MAX_BATCH. entries: [{ sha, rel }].
// → null si está bien, o { problem: 'unreadable' | 'secret' | 'big' | 'total', rel }.
async function scanBlobs(git, entries, { maxTotal = Infinity } = {}) {
  if (!entries.length) return null;
  const unreadable = { problem: 'unreadable', rel: null };
  const sizes = await git(['cat-file', '--batch-check=%(objecttype) %(objectsize)'], { input: entries.map((e) => `${e.sha}\n`).join('') });
  const lines = sizes.stdout.trim().split('\n').map((line) => line.split(' '));
  if (!sizes.ok || lines.length !== entries.length || lines.some(([type, n]) => type !== 'blob' || !Number.isFinite(Number(n)))) return unreadable;
  const lengths = lines.map(([, n]) => Number(n));
  if (lengths.reduce((a, b) => a + b, 0) > maxTotal) return { problem: 'total', rel: null };
  let batch = [];
  let total = 0;
  const review = async () => {
    if (!batch.length) return null;
    const out = await git(['cat-file', '--batch'], { input: batch.map((e) => `${e.sha}\n`).join(''), encoding: 'buffer', maxBuffer: MAX_BATCH * 2 });
    if (!out.ok) return unreadable;
    let at = 0;
    for (const entry of batch) {
      const start = out.stdout.indexOf(10, at) + 1; // «<sha> blob <tamaño>\n», el contenido y otro «\n»
      if (!start || out.stdout.subarray(at, start - 1).toString() !== `${entry.sha} blob ${entry.length}`) return unreadable;
      if (hasKey(out.stdout.subarray(start, start + entry.length), entry.rel)) return { problem: 'secret', rel: entry.rel };
      at = start + entry.length + 1;
    }
    batch = [];
    total = 0;
    return null;
  };
  for (const [i, entry] of entries.entries()) {
    const length = lengths[i];
    if (length > MAX_SCAN) {
      // Lo que git tiene dentro: se corta tras el principio, para saber si es binario.
      const head = await git(['cat-file', 'blob', entry.sha], { encoding: 'buffer', maxBuffer: HEAD });
      if (isBinary(head.stdout.subarray(0, HEAD))) continue;
      return { problem: 'big', rel: entry.rel };
    }
    if (total + length > MAX_BATCH) { const wrong = await review(); if (wrong) return wrong; }
    batch.push({ ...entry, length });
    total += length + 100;
  }
  return review();
}

// Comprueba lo que hay dentro del árbol ya guardado: exactamente los archivos elegidos (chosen) y
// su contenido revisado (scanBlobs). Devuelve null si está bien, o qué no cuadra.
async function checkTree(git, tree, chosen) {
  const listed = await git(['ls-tree', '-r', '-z', tree]);
  if (!listed.ok) return 'git no ha podido listar lo preparado';
  const entries = listed.stdout.split('\0').filter(Boolean).map((line) => {
    const tab = line.indexOf('\t');
    const [mode, type, sha] = line.slice(0, tab).split(' ');
    return { mode, type, sha, rel: line.slice(tab + 1) };
  });
  if (entries.length !== chosen.size || entries.some((e) => e.type !== 'blob' || !chosen.has(e.rel))) {
    return 'lo preparado no coincide con los archivos elegidos';
  }
  const wrong = await scanBlobs(git, entries);
  if (!wrong) return null;
  if (wrong.problem === 'secret') return `${wrong.rel} ha cambiado mientras se preparaba y ahora parece llevar una clave`;
  if (wrong.problem === 'big') return `${wrong.rel} ha cambiado mientras se preparaba y ahora es demasiado grande para revisarlo`;
  return 'git no ha podido leer lo preparado';
}

const busy = new Map(); // una sola vez a la vez por carpeta

// Crea el repositorio si hace falta. Devuelve { state, reason?, files?, excluded?, unchecked?, left? }:
// 'exists' (ya lo era), 'created', 'skipped' (no se debe: reason) o 'failed' (reason). excluded:
// los que parecen llevar una clave; unchecked: los que no se han podido revisar; left: las carpetas
// que se quedan fuera por llamarse dist, build o coverage (leftFolders). run: runGit.
// message y label: el mensaje del commit y quién lo pide en el registro (por defecto, SuperPowers).
/** @param {string} folder @param {{ run?: Function, log?: (text: string) => void, env?: object, home?: string, git?: string | null, drives?: Function, maxFiles?: number, maxTotal?: number, message?: string, label?: string }} [options] */
function ensureRepo(folder, { run = runGit, log = () => {}, env = process.env, home = os.homedir(), git = findGit(), drives = networkDrives, maxFiles = MAX_FILES, maxTotal = MAX_TOTAL, message = MESSAGE, label = 'SuperPowers' } = {}) {
  const key = win ? String(folder).toLowerCase() : String(folder);
  const prev = busy.get(key) || Promise.resolve();
  const next = prev.then(() => create(folder, { run, log, env, home, git, drives, maxFiles, maxTotal, message, label }));
  busy.set(key, next.catch(() => {}));
  return next;
}

async function create(folder, { run: launch, log, env, home, git, drives, maxFiles, maxTotal, message = MESSAGE, label = 'SuperPowers' }) {
  if (typeof folder !== 'string' || !folder) return { state: 'failed', reason: 'la carpeta no es válida' };
  if (repoRoot(folder)) return { state: 'exists' };
  if (!git) return { state: 'skipped', reason: 'git no está instalado en este equipo' };
  let dir;
  try { dir = fs.realpathSync.native(path.resolve(folder)); } catch { return { state: 'failed', reason: 'no se puede leer la carpeta' }; }
  const why = unsuitable(dir, env, home) || unsuitable(path.resolve(folder), env, home);
  if (why) return { state: 'skipped', reason: why };
  const drive = path.parse(path.resolve(folder)).root.slice(0, 2).toUpperCase();
  if (/^[A-Z]:$/.test(drive) && (await drives()).includes(drive)) return { state: 'skipped', reason: 'es una unidad de red' };
  const run = (args, options = {}) => launch(args, {
    cwd: dir, exe: git, config: ['core.quotepath=off', 'init.defaultBranch=main'], timeout: 60000, maxBuffer: 64 * 1024 * 1024, ...options,
  });
  // ¿Es ya un repositorio para git (un .git que no se ve, otra forma)? Solo se sigue si git dice que no.
  const probe = await run(['rev-parse', '--is-inside-work-tree'], { env: { LC_ALL: 'C' } }); // en inglés
  if (probe.ok) return { state: 'exists' };
  if (!/not a git repository/i.test(probe.stderr)) {
    const first = probe.stderr.split(/\r?\n/).find((l) => l.trim()) || 'sin respuesta';
    return { state: 'skipped', reason: `git no puede decir si ya es un repositorio (${first.trim().slice(0, 160)})` };
  }
  const gitDir = path.join(dir, '.git');
  if (fs.existsSync(gitDir)) return { state: 'exists' };
  // Al fallar, se quita el .git creado; pero si ya tiene un commit (que no es el de la foto: ese se
  // guarda al final), alguien lo está usando y no se toca.
  const undo = async (reason) => {
    if ((await run(['rev-parse', '--verify', '--quiet', 'HEAD'])).ok) {
      log(`git local de ${label} en ${dir}: no se ha hecho la foto (${reason}), pero ya hay un commit de otro programa y no se toca`);
      return { state: 'exists' };
    }
    try { if (fs.existsSync(path.join(gitDir, MARK))) removeTree(gitDir); } catch (err) { log(`git local de ${label} en ${dir}: no se ha podido quitar el .git a medias (${err.message})`); }
    return { state: 'failed', reason };
  };
  const skip = async (reason) => {
    const undone = await undo(reason);
    return undone.state === 'failed' ? { ...undone, state: 'skipped' } : undone;
  };
  const init = await run(['init', '-q', '--template=']);
  if (!init.ok || !fs.existsSync(gitDir)) return undo(`git init ha fallado: ${init.stderr.trim().slice(0, 160)}`);
  try {
    fs.writeFileSync(path.join(gitDir, MARK), `${new Date().toISOString()}\n`);
    fs.mkdirSync(path.join(gitDir, 'info'), { recursive: true });
    fs.writeFileSync(path.join(gitDir, 'info', 'exclude'), `# ClaudHome (SuperPowers): fuera de la foto\n${EXCLUDE.join('\n')}\n`);
  } catch (err) { return undo(`no se puede escribir en .git (${err.message})`); }
  // Lo que entraría en la foto, según el propio git.
  const listed = await run(['ls-files', '--others', '--exclude-standard', '-z']);
  if (!listed.ok) return undo('git no ha podido listar los archivos');
  const files = listed.stdout.split('\0').filter(Boolean);
  const nested = files.find((rel) => rel.endsWith('/'));
  if (nested) return skip(`dentro hay otro repositorio git (${nested.replace(/\/$/, '')})`);
  if (files.length > maxFiles) return skip(`el proyecto tiene demasiados archivos para la foto (más de ${maxFiles})`);
  const left = await leftFolders(run); // las carpetas que se quedan fuera solo por llamarse dist, build o coverage
  let total = 0;
  const chosen = new Set();
  const excluded = [];
  const unchecked = [];
  for (const rel of files) {
    if (leftOut(rel)) continue; // aunque un «!» del .gitignore lo vuelva a incluir
    const { state, size } = await inspect(path.join(dir, rel), rel);
    if (state === 'secret') excluded.push(rel);
    else if (state === 'unchecked') unchecked.push(rel);
    else { chosen.add(rel); total += size; }
    if (total > maxTotal) return skip(`el proyecto es demasiado grande para la foto (más de ${Math.round(maxTotal / 1048576)} MB)`);
  }
  const out = [...excluded, ...unchecked];
  if (out.length) {
    try { fs.appendFileSync(path.join(gitDir, 'info', 'exclude'), `# Parecen llevar una clave o no se han podido revisar\n${out.map(literal).join('\n')}\n`); } catch (err) { return undo(`no se puede escribir en .git (${err.message})`); }
  }
  const fail = (what, result) => undo(`${what} ha fallado: ${result.stderr.trim().slice(0, 160)}`);
  if (chosen.size) {
    // Solo los elegidos, por su nombre exacto (sin comodines).
    const add = await run(['--literal-pathspecs', 'add', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: [...chosen].join('\0'), timeout: 120000 });
    if (!add.ok) return fail('git add', add);
  }
  // Lo preparado se fija en un árbol, se comprueba ese árbol y se guarda ese mismo, no otro.
  const tree = await run(['write-tree']);
  if (!tree.ok) return fail('git write-tree', tree);
  const wrong = await checkTree(run, tree.stdout.trim(), chosen);
  if (wrong) return undo(wrong);
  const who = ['user.name=ClaudHome', 'user.email=claudhome@localhost', 'core.quotepath=off'];
  const commit = await run(['commit-tree', tree.stdout.trim(), '-m', message], { config: who });
  if (!commit.ok) return fail('git commit-tree', commit);
  // Solo si la rama sigue sin ningún commit (los ceros): no se pisa uno hecho mientras tanto.
  const sha = commit.stdout.trim();
  const update = await run(['update-ref', 'HEAD', sha, '0'.repeat(sha.length)], { config: who });
  if (!update.ok) return fail('git update-ref', update);
  const notes = [
    excluded.length ? `${excluded.length} fuera por parecer llevar una clave` : '',
    unchecked.length ? `${unchecked.length} fuera por no poder revisarse` : '',
    left.length ? `${left.length} carpeta${left.length === 1 ? '' : 's'} fuera por su nombre (${left.join(', ')})` : '',
  ].filter(Boolean);
  log(`git local de ${label} creado en ${dir}: ${chosen.size} archivo${chosen.size === 1 ? '' : 's'} en la foto${notes.length ? `, ${notes.join(' y ')}` : ''}`);
  return { state: 'created', files: chosen.size, excluded, unchecked, left };
}

module.exports = { ensureRepo, describeLeft, outsidePhoto, unsuitable, inside, literal, leftOut, secretName, inspect, scanBlobs, hasKey, isBinary, networkDrives, MARK, MAX_FILES, MAX_TOTAL, MAX_SCAN };
