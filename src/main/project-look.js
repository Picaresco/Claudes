// ── Una foto de la carpeta del proyecto, para saber qué cambia ──────
// Los avisos de Claude Code dicen qué cambia Claude con sus herramientas de edición, pero no lo que
// cambia con una orden o un guion. Comparando dos fotos se ve todo, lo haya hecho quien lo haya
// hecho. Quién y cuándo, en plan-files.js.
//
// La foto no guarda el texto de los archivos: de cada uno, su tamaño, sus fechas, la huella del
// contenido y una por línea (para contar las añadidas y quitadas), con una clave que cambia cada
// vez que se abre la app. Solo está en memoria. Un archivo con el mismo tamaño, las mismas fechas
// y el mismo número no se vuelve a leer (la fecha de cambio, ctime, no la puede fijar un programa).
//
// Qué mira: con git, los archivos que sigue y los nuevos que no deja fuera. Si la carpeta no está
// en ningún repositorio, recorre las carpetas (sin node_modules, dist…). Los repositorios que haya
// dentro los lista su propio git. Si git falla, no recorre nada por su cuenta: leería lo que git
// deja fuera. No sale de la carpeta: ni por un nombre raro ni por un enlace. De los archivos de
// claves no lee el contenido.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { promisify } = require('util');
const { runGit } = require('./git');
const { isEnvFile } = require('./secrets');
const { mapFew, SKIP_DIRS, SECRET_FILE } = require('./workflow-digest');

const MAX_FILES = 5000; // con más, no se hace la foto
const MAX_REPOS = 20; // repositorios dentro de la carpeta que se miran
const MAX_HASH = 4 * 1024 * 1024; // de uno mayor, solo el tamaño y la fecha
const MAX_TEXT = 512 * 1024; // de uno mayor no se cuentan las líneas
const MAX_LINES = 3_000_000; // líneas de toda la foto (8 bytes cada una: 24 MB)
const MAX_STEPS = 2000; // diferencias que se siguen al comparar (unos 6 ms como mucho); con más, no se cuentan las líneas
const LOOK_MS = 8000; // lo que puede tardar una foto

const realpath = promisify(fs.realpath.native); // la ruta de verdad, sin enlaces ni nombres cortos
const gone = (err) => err && (err.code === 'ENOENT' || err.code === 'ENOTDIR');
const tick = () => new Promise((resolve) => { setImmediate(resolve); });

// Un fallo con su motivo: big (demasiados archivos), slow, git (no se sabe qué deja fuera) o fail.
class LookError extends Error {
  constructor(why) { super(why); this.why = why; }
}

// ── Las huellas ──

const KEY = crypto.randomBytes(32);
const SEED = KEY.readUInt32LE(0);
const hashOf = (buffer) => crypto.createHmac('sha256', KEY).update(buffer).digest('base64');

// Una huella de 53 bits por línea (cyrb53, byte a byte). null si es un archivo binario.
function lineMarks(buffer) {
  if (buffer.includes(0)) return null;
  const marks = [];
  let a = 0xdeadbeef ^ SEED;
  let b = 0x41c6ce57 ^ SEED;
  const close = () => {
    let x = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    const y = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(x ^ (x >>> 13), 3266489909);
    x >>>= 0;
    marks.push(4294967296 * (2097151 & y) + x);
    a = 0xdeadbeef ^ SEED;
    b = 0x41c6ce57 ^ SEED;
  };
  for (let i = 0; i < buffer.length; i += 1) {
    const byte = buffer[i];
    if (byte === 10) close();
    else {
      a = Math.imul(a ^ byte, 2654435761);
      b = Math.imul(b ^ byte, 1597334677);
    }
  }
  if (buffer.length && buffer[buffer.length - 1] !== 10) { // la última, sin salto: distinta de la misma con salto
    a = Math.imul(a ^ 256, 2654435761);
    b = Math.imul(b ^ 256, 1597334677);
    close();
  }
  return Float64Array.from(marks);
}

// Cuántas líneas se añaden y se quitan al pasar de una lista a otra (como git diff), o null si
// hay demasiadas diferencias. Solo cuenta (Myers, sin guardar el camino): lo de los extremos que
// es igual y lo que no está en la otra lista no hace falta compararlo.
function lineDiff(from, to) {
  let start = 0;
  let a = from.length;
  let b = to.length;
  while (start < a && start < b && from[start] === to[start]) start += 1;
  while (a > start && b > start && from[a - 1] === to[b - 1]) { a -= 1; b -= 1; }
  const oldPart = from.subarray(start, a);
  const newPart = to.subarray(start, b);
  const inNew = new Set(newPart);
  const inOld = new Set(oldPart);
  const x = oldPart.filter((mark) => inNew.has(mark));
  const y = newPart.filter((mark) => inOld.has(mark));
  const steps = shortest(x, y);
  if (steps === null) return null;
  const common = (x.length + y.length - steps) / 2;
  return { add: newPart.length - common, del: oldPart.length - common };
}
function shortest(x, y) {
  if (!x.length || !y.length) return x.length + y.length;
  const most = Math.min(MAX_STEPS, x.length + y.length);
  const reach = new Int32Array(2 * most + 3);
  for (let d = 0; d <= most; d += 1) {
    for (let k = -d; k <= d; k += 2) {
      const at = k + most + 1;
      let i = k === -d || (k !== d && reach[at - 1] < reach[at + 1]) ? reach[at + 1] : reach[at - 1] + 1;
      let j = i - k;
      while (i < x.length && j < y.length && x[i] === y[j]) { i += 1; j += 1; }
      reach[at] = i;
      if (i >= x.length && j >= y.length) return d;
    }
  }
  return null;
}

// ── Qué archivos ──

// ¿Es un nombre normal, de dentro de la carpeta? Ni «..», ni letras de unidad, ni flujos de NTFS
// (a.txt:otro), ni dispositivos (NUL, COM1…), ni caracteres de control.
const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9¹²³])(\..*)?$/i;
const plainName = (rel) => rel.length < 1000 && !/[\0-\x1f\x7f\\:*?"<>|]/.test(rel)
  && rel.split('/').every((part) => part && !/[. ]$/.test(part) && !DEVICE.test(part));

// ¿Está en algún repositorio? Ante la duda, sí.
async function insideRepo(folder) {
  for (let dir = path.resolve(folder); ; dir = path.dirname(dir)) {
    try {
      await fs.promises.lstat(path.join(dir, '.git'));
      return true;
    } catch (err) {
      if (!gone(err)) return true;
    }
    if (path.dirname(dir) === dir) return false;
  }
}

// Los archivos de la carpeta, sin git: { names, inner, partial }. inner: los repositorios que hay
// dentro (no se entra en ellos) · partial: si hay enlaces.
async function walk(folder, late) {
  const out = { names: [], inner: [], partial: false };
  const pending = [''];
  while (pending.length) {
    late();
    const rel = pending.pop();
    let entries;
    try { entries = await fs.promises.readdir(path.join(folder, rel), { withFileTypes: true }); } catch (err) {
      if (gone(err) && rel) continue;
      throw err;
    }
    if (entries.some((entry) => entry.name === '.git')) { out.inner.push(rel); continue; }
    for (const entry of entries) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) pending.push(child); } else if (entry.isFile()) out.names.push(child);
      else out.partial = true;
    }
    if (out.names.length > MAX_FILES) throw new LookError('big');
  }
  return out;
}

// Lo mismo, con git. rel: '' o un repositorio de dentro. Los submódulos salen como un archivo más
// (look los distingue) y los otros repositorios, acabados en «/».
async function listFiles(folder, rel, { run, late }) {
  const { ok, code, stdout } = await run(['ls-files', '-co', '--exclude-standard', '-z'], { cwd: path.join(folder, rel), timeout: LOOK_MS, maxBuffer: 16 * 1024 * 1024 });
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new LookError('big');
  if (ok) {
    const all = [...new Set(stdout.split('\0').filter(Boolean))].map((name) => (rel ? `${rel}/${name}` : name)); // con un conflicto, salen repetidos
    return { names: all.filter((name) => !name.endsWith('/')), inner: all.filter((name) => name.endsWith('/')).map((name) => name.slice(0, -1)), partial: false };
  }
  if (rel || await insideRepo(folder)) throw new LookError('git');
  return walk(folder, late);
}

// ── La foto ──

const stampOf = (st) => `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.ino}`;

// El contenido, si lo que se abre es el mismo archivo que se ha mirado y está dentro de la carpeta:
// si entre medias se cambia una carpeta del camino por un enlace, su ruta real es otra. null si no se
// puede leer (lo tiene otro programa); false si está fuera.
const within = (dir, top) => {
  const [a, b] = process.platform === 'win32' ? [dir.toLowerCase(), top.toLowerCase()] : [dir, top];
  return a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
};
async function readSame(full, st, top) {
  let file;
  try {
    file = await fs.promises.open(full, 'r');
    const now = await file.stat();
    if (!now.isFile() || now.ino !== st.ino || now.dev !== st.dev || now.size > MAX_HASH) return null;
    const real = await realpath(full);
    if (!within(real, top)) return false;
    const there = await fs.promises.lstat(real);
    if (there.ino !== now.ino || there.dev !== now.dev) return false;
    return await file.readFile();
  } catch { return null; } finally {
    if (file) await file.close().catch(() => { /* ya estaba cerrado */ });
  }
}

// ¿Han cambiado? Por el contenido si se conoce el de los dos; si no, por el tamaño, las fechas y el
// número del archivo (uno sustituido por otro con el mismo tamaño y la misma fecha también cuenta).
function same(a, b) {
  if (!a || !b) return a === b;
  if (a.hash && b.hash) return a.hash === b.hash;
  if (a.stamp && b.stamp) return a.stamp === b.stamp;
  return a.size === b.size && a.mtime === b.mtime;
}
// ¿Se sabe seguro que el contenido es el mismo?
const sameContent = (a, b) => Boolean(a && b && a.hash && a.hash === b.hash);

// Mira la carpeta y la compara con la foto anterior (o null si es la primera). Devuelve
// { files, skip, changes, partial }: la foto nueva (los archivos y los repositorios de dentro que no
// se pueden listar); qué ha cambiado ([{ rel, before, after, add, del }], con add y del en null si
// no se saben), y si hay algo dentro que no se mira (uno de esos repositorios, un enlace, un nombre
// raro). Si no puede mirarlo todo, falla (LookError): nunca vale una foto a medias.
async function look(folder, last = null, { run = runGit, limit = LOOK_MS } = {}) {
  const before = last && last.files;
  const skip = new Set(last && last.skip);
  const end = performance.now() + limit;
  const late = () => { if (performance.now() > end) throw new LookError('slow'); };
  try {
    const top = await realpath(folder);
    let partial = false;
    let total = 0;
    // Ninguna carpeta del camino puede ser un enlace: llevaría fuera del proyecto.
    const dirs = new Map();
    const realDir = (dir) => {
      if (dir === '.') return true;
      if (!dirs.has(dir)) {
        dirs.set(dir, (async () => {
          if (!await realDir(path.posix.dirname(dir))) return false;
          try {
            if ((await fs.promises.lstat(path.join(folder, dir))).isDirectory()) return true;
            partial = true;
          } catch (err) { if (!gone(err)) throw err; }
          return false;
        })());
      }
      return dirs.get(dir);
    };
    const stat = async (rel) => {
      if (!await realDir(path.posix.dirname(rel))) return null;
      try { return await fs.promises.lstat(path.join(folder, rel)); } catch (err) {
        if (gone(err)) return null;
        throw err;
      }
    };
    let lines = 0;
    const files = new Map();
    const repos = [''];
    const mark = async (rel) => {
      late();
      if (!plainName(rel)) { partial = true; return; }
      const st = await stat(rel);
      if (!st) return;
      if (st.isDirectory()) { repos.push(rel); return; } // un submódulo
      if (!st.isFile()) { partial = true; return; }
      const old = before && before.get(rel);
      const stamp = stampOf(st);
      if (old && old.stamp === stamp) {
        const keep = old.lines && lines + old.lines.length > MAX_LINES ? { ...old, lines: null } : old; // también cuentan
        files.set(rel, keep);
        lines += keep.lines ? keep.lines.length : 0;
        return;
      }
      const now = { stamp, size: st.size, mtime: st.mtimeMs, hash: null, lines: null };
      if (st.size <= MAX_HASH && !SECRET_FILE.test(rel) && !isEnvFile(rel)) {
        const content = await readSame(path.join(folder, rel), st, top);
        if (content === false) partial = true;
        if (content) {
          now.hash = hashOf(content);
          const marks = content.length <= MAX_TEXT ? lineMarks(content) : null;
          if (marks && lines + marks.length <= MAX_LINES) { now.lines = marks; lines += marks.length; }
        } else now.stamp = ''; // se vuelve a intentar en la siguiente
      }
      files.set(rel, now);
    };
    for (let n = 0; n < repos.length; n += 1) {
      const rel = repos[n];
      late();
      if (repos.indexOf(rel) < n) continue; // ya mirado
      if (n > MAX_REPOS || skip.has(rel) || (rel && !(plainName(rel) && await realDir(rel)))) { partial = true; continue; }
      let list;
      try { list = await listFiles(folder, rel, { run, late }); } catch (err) {
        // Uno de dentro que no se puede listar ya en la primera foto: ese no se mira.
        if (!rel || before || err.why !== 'git') throw err;
        skip.add(rel);
        partial = true;
        continue;
      }
      total += list.names.length;
      if (total > MAX_FILES) throw new LookError('big');
      partial = partial || list.partial;
      repos.push(...list.inner);
      await mapFew(list.names, mark);
    }
    const changes = [];
    const add = async (rel, was, is) => {
      late();
      const from = was ? was.lines : new Float64Array();
      const to = is ? is.lines : new Float64Array();
      const diff = from && to ? lineDiff(from, to) : null;
      changes.push({ rel, before: was, after: is, add: diff ? diff.add : null, del: diff ? diff.del : null });
      await tick(); // sin parar la app si hay muchos
    };
    if (before) {
      for (const [rel, is] of files) {
        const was = before.get(rel) || null;
        if (!same(was, is)) await add(rel, was, is);
      }
      for (const [rel, was] of before) {
        // Si sigue ahí, es que ahora git lo deja fuera: ya no se mira, pero no se ha borrado.
        if (!files.has(rel) && !await stat(rel)) await add(rel, was, null);
      }
    }
    return { files, skip, changes, partial };
  } catch (err) {
    throw err instanceof LookError ? err : new LookError('fail');
  }
}

module.exports = { look, lineMarks, lineDiff, plainName, same, sameContent, LookError, MAX_FILES };
