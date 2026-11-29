// Las copias de trabajo de git del proyecto (git worktree): las ideas de SuperPowers se prueban en
// una, junto a la carpeta del proyecto, y sus páginas también se pueden capturar (capture.js).
// Cada carpeta que sale de aquí es una carpeta más que la herramienta de capturas puede leer, y lo
// que dice el .git de un proyecto lo puede haber preparado cualquiera. Por eso no se pregunta a git
// («git worktree list» se cree cualquier ruta) y una carpeta solo cuenta si ella misma lo confirma:
// - una copia, si su archivo .git apunta a su entrada en <común>/worktrees/<nombre>;
// - la principal, si su .git es la carpeta común. En un submódulo es un archivo que apunta a
//   ella, y además la configuración de la común tiene que nombrarla (core.worktree).
// Con la carpeta del proyecto, igual: si su .git es un archivo, la entrada a la que apunta tiene
// que nombrarla a ella (si no, con un .git falso se llegaría a otros proyectos del usuario).
// Cada entrada tiene que estar de verdad en esa carpeta común: con un enlace a las de otro
// proyecto, sus copias se darían por buenas.
// Las rutas de red de otro servidor ni se abren. Y todo se lee sin parar la app (es el proceso
// principal): una carpeta de red lenta la congelaría.
const fs = require('fs');
const path = require('path');
const { runGit } = require('./git');

const MAX_COPIES = 20;
const MAX_LINE = 4096; // una ruta no ocupa más
const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const isNetwork = (p) => /^[\\/]{2}/.test(p);

// La ruta real (sin enlaces), o null si no existe o es de red y `near` no está en el mismo recurso.
async function realOf(file, near) {
  if (isNetwork(file) && !same(path.parse(path.resolve(file)).root, path.parse(path.resolve(near)).root)) return null;
  try { return await fs.promises.realpath(file); } catch { return null; }
}
async function readLine(file) {
  let handle;
  try {
    if (!(await fs.promises.lstat(file)).isFile()) return null;
    handle = await fs.promises.open(file, 'r');
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(MAX_LINE + 1), 0, MAX_LINE + 1, 0);
    return bytesRead > MAX_LINE ? null : buffer.toString('utf8', 0, bytesRead).split(/\r?\n/)[0].trim();
  } catch { return null; } finally { if (handle) await handle.close().catch(() => { /* da igual */ }); }
}
const isDir = async (dir) => { try { return (await fs.promises.lstat(dir)).isDirectory(); } catch { return false; } };
const exists = async (file) => { try { await fs.promises.access(file); return true; } catch { return false; } };

// A dónde apunta el archivo .git de una carpeta (ruta real), o null.
async function gitdirOf(folder) {
  const line = await readLine(path.join(folder, '.git'));
  const m = line && /^gitdir:\s*(.+)$/.exec(line);
  return m ? realOf(path.resolve(folder, m[1]), folder) : null;
}

// ¿Nombra esta entrada (<común>/worktrees/<nombre>) a la carpeta? Devuelve la carpeta o null.
async function copyOf(entry) {
  const line = await readLine(path.join(entry, 'gitdir'));
  if (!line) return null;
  const pointer = path.resolve(entry, line); // <carpeta>/.git
  if (path.basename(pointer).toLowerCase() !== '.git') return null;
  const folder = await realOf(path.dirname(pointer), entry);
  const back = folder && await gitdirOf(folder);
  return back && same(back, entry) ? folder : null;
}

// La carpeta principal del repositorio, dada su carpeta común (ruta real), o null.
async function mainOf(common) {
  if (path.basename(common) === '.git') return await isDir(common) ? path.dirname(common) : null;
  const { ok, stdout } = await runGit(['config', '--file', path.join(common, 'config'), '--get', 'core.worktree']);
  const folder = ok && stdout.trim() ? await realOf(path.resolve(common, stdout.trim()), common) : null;
  const back = folder && await gitdirOf(folder);
  return back && same(back, common) ? folder : null;
}

// Las carpetas (rutas reales) de las copias de trabajo del repositorio en el que está `folder`.
async function worktreeRoots(folder) {
  if (typeof folder !== 'string' || !folder) return [];
  let root = await realOf(path.resolve(folder), path.resolve(folder));
  while (root && !(await exists(path.join(root, '.git')))) {
    const parent = path.dirname(root);
    root = parent === root ? null : parent;
  }
  if (!root) return [];
  let common;
  if (await isDir(path.join(root, '.git'))) common = await realOf(path.join(root, '.git'), root);
  else {
    const entry = await gitdirOf(root);
    if (!entry) return [];
    const isCopy = path.basename(path.dirname(entry)) === 'worktrees';
    const own = isCopy ? await copyOf(entry) : await mainOf(entry);
    if (!own || !same(own, root)) return [];
    common = isCopy ? path.dirname(path.dirname(entry)) : entry;
  }
  if (!common) return [];
  const out = [];
  const add = (dir) => { if (dir && out.length < MAX_COPIES && !out.some((x) => same(x, dir))) out.push(dir); };
  add(await mainOf(common));
  const list = path.join(common, 'worktrees');
  let names = [];
  try { names = await fs.promises.readdir(list); } catch { /* no tiene copias */ }
  for (const name of names.slice(0, 200)) {
    const entry = path.join(list, name);
    if (same((await realOf(entry, common)) || '', entry)) add(await copyOf(entry)); // sin ningún enlace por medio
  }
  return out;
}

module.exports = { worktreeRoots };
