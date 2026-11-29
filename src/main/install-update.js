// Instalador de una actualización de Claudes. No forma parte de la app: Claudes
// lo copia a la carpeta de trabajo de la actualización y, al cerrarse, lo lanza
// con el Claudes.exe nuevo en modo Node (ELECTRON_RUN_AS_NODE=1), para no depender
// de que haya Node.js en el equipo. También vale con un node.exe cualquiera:
//
//   node instalar.js <pid> <carpeta nueva> <carpeta del programa> <exe> <registro> <reabrir 0|1> [espera en s]
//
// La espera por defecto (2 minutos) basta cuando lo lanza Claudes al cerrarse;
// para dejarlo preparado a mano, a la espera de que se cierre, se le da más.
//
// Espera a que termine el proceso de Claudes, aparta la carpeta del programa
// como «<carpeta>.anterior», pone la nueva en su sitio y, si se pidió, vuelve a
// abrir Claudes. Si algo falla, deja (o recupera) la versión que había.
//
// Lo que el usuario tuviera en la carpeta del programa vuelve a su sitio. Y de las
// copias anteriores, antes de borrarlas, lo suyo se aparta en «<carpeta>-tus-archivos».
// Si algo suyo no se puede mover, esa copia se conserva entera.
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const [pidArg, source, target, exe, logFile, relaunch, waitArg] = process.argv.slice(2);
const pid = Number(pidArg);
const waitSeconds = Number(waitArg) > 0 ? Number(waitArg) : 120;

const two = (n) => String(n).padStart(2, '0');
const clock = (d = new Date()) => `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function note(text) {
  try { fs.appendFileSync(logFile, `[${clock()}] instalador: ${text}\n`); } catch { /* sin registro */ }
}

function alive(id) {
  try { process.kill(id, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

// Claudes se reabre a través del Explorador, como con un doble clic: así arranca
// con el entorno normal del usuario y fuera de cualquier job de quien lanzó este
// instalador. Con una carpeta de datos de prueba se abre directamente para que
// conserve CLAUDES_USER_DATA y no choque con el Claudes de verdad.
function open(dir) {
  if (relaunch !== '1') return;
  try {
    const app = path.join(dir, exe);
    // Sin el modo Node con el que corre este instalador: lo que se abre es la app.
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = process.env.CLAUDES_USER_DATA
      ? spawn(app, [], { cwd: dir, env, detached: true, stdio: 'ignore' })
      : spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), [app], { cwd: dir, env, detached: true, stdio: 'ignore' });
    child.on('error', (err) => note(`no se pudo abrir Claudes: ${err.message}`));
    child.unref();
    note('Claudes se vuelve a abrir');
  } catch (err) {
    note(`no se pudo abrir Claudes: ${err.message}`);
  }
}

// Algunos archivos pueden seguir ocupados unos segundos tras el cierre
// (antivirus, consolas de las terminales): se reintenta durante medio minuto.
async function renameWithRetry(from, to, tries = 60) {
  let last = null;
  for (let i = 0; i < tries; i += 1) {
    try { fs.renameSync(from, to); return; } catch (err) { last = err; await sleep(500); }
  }
  throw last;
}

// Pone la carpeta nueva en el sitio del programa. Lo normal es que este instalador
// corra con el Claudes.exe de esa carpeta nueva, y Windows no deja mover una carpeta
// con un programa en marcha dentro; sí deja mover su contenido, incluido el propio
// ejecutable. Así que, si no se puede mover entera, se mueve pieza a pieza, y lo que
// tampoco se pueda mover (otra unidad, un archivo ocupado) se copia.
function place(from, to) {
  try {
    fs.renameSync(from, to);
    return 'movida entera';
  } catch (err) {
    if (!['EPERM', 'EBUSY', 'EACCES', 'EXDEV'].includes(err.code)) throw err;
  }
  fs.mkdirSync(to);
  let moved = 0;
  const copied = [];
  for (const name of fs.readdirSync(from)) {
    try {
      fs.renameSync(path.join(from, name), path.join(to, name));
      moved += 1;
    } catch {
      fs.cpSync(path.join(from, name), path.join(to, name), { recursive: true });
      copied.push(name);
    }
  }
  return `${moved} elementos movidos${copied.length ? ` y ${copied.length} copiados (${copied.join(', ')})` : ''}`;
}

// ── Lo que el usuario tenga en la carpeta del programa ──

// De la app es lo que han traído sus versiones hasta esta: los nombres de esta lista y, en
// «locales», los .pak. Todo lo demás es del usuario, también si se llama como una pieza que
// estrena la versión nueva (entonces se aparta). Se mira en cada carpeta de estas; lo que haya
// más adentro va con la suya. Al quitar un nombre de aquí, piensa en las copias antiguas.
const APP_FILES = {
  '': ['Claudes.exe', 'ClaudHome.exe', 'LICENSE', 'LICENSES.chromium.html', 'version', 'locales', 'resources', 'resources.pak',
    'chrome_100_percent.pak', 'chrome_200_percent.pak', 'd3dcompiler_47.dll', 'dxcompiler.dll', 'dxil.dll', 'electron_wer.dll', 'ffmpeg.dll',
    'icudtl.dat', 'libEGL.dll', 'libGLESv2.dll', 'snapshot_blob.bin', 'v8_context_snapshot.bin', 'vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'vulkan-1.dll'],
  resources: ['app.asar', 'app.asar.unpacked', 'default_app.asar'],
  'resources/app.asar.unpacked': ['node_modules'],
  'resources/app.asar.unpacked/node_modules': ['node-pty'],
  locales: [],
};

const KNOWN = Object.fromEntries(Object.entries(APP_FILES).map(([sub, names]) => [sub, new Set(names.map((name) => name.toLowerCase()))]));

// ¿Es una carpeta de verdad? Si no se puede saber (está ocupada, sin permiso…), falla: no es lo
// mismo que no existir.
function isDir(dir) {
  try { return fs.lstatSync(dir).isDirectory(); } catch (err) {
    if (['ENOENT', 'ENOTDIR'].includes(err.code)) return false;
    throw err;
  }
}

// Los nombres de la carpeta `sub` de `dir`, sin pasar por ningún enlace. Falla si no se puede leer.
function namesIn(dir, sub = '') {
  const parts = sub.split('/').filter(Boolean);
  const direct = [dir, ...parts.map((_, i) => path.join(dir, ...parts.slice(0, i + 1)))].every(isDir);
  return direct ? fs.readdirSync(path.join(dir, sub)) : [];
}

// ¿Es una copia de la app? Con el nombre no basta: podría ser algo del usuario o un enlace a otro
// sitio, y las copias se borran. Ante la duda, no.
function isApp(dir) {
  try {
    return namesIn(dir).some((name) => name.toLowerCase() === exe.toLowerCase()) || namesIn(dir, 'resources').includes('app.asar');
  } catch { return false; }
}

function ownFiles(dir) {
  return Object.keys(APP_FILES).flatMap((sub) => namesIn(dir, sub)
    .filter((name) => !KNOWN[sub].has(name.toLowerCase()) && !(sub === 'locales' && /\.pak$/i.test(name)))
    .map((name) => path.join(sub, name)));
}

const exists = (file) => { try { fs.lstatSync(file); return true; } catch { return false; } };

// Mueve lo del usuario de `from` a `to`, o a `aside` si `to` es null o ya tiene algo con ese
// nombre. Nunca copia ni sustituye nada. Devuelve lo que no se ha podido mover (o leer).
async function rescue(from, to, aside) {
  const moved = [];
  const left = [];
  let own;
  try { own = ownFiles(from); } catch (err) {
    note(`no se ha podido leer todo lo que hay en ${from} (${err.code || err.message}): se queda como está`);
    return [from];
  }
  for (const rel of own) {
    const place = [to, aside].find((dir) => dir && !exists(path.join(dir, rel)));
    try {
      if (!place) throw new Error('ya hay otro con ese nombre');
      fs.mkdirSync(path.dirname(path.join(place, rel)), { recursive: true });
      await renameWithRetry(path.join(from, rel), path.join(place, rel), 6);
      moved.push(place === to ? rel : path.join(place, rel));
    } catch (err) {
      left.push(rel);
      note(`no se ha podido mover «${rel}» (${err.code || err.message}): sigue en ${from}`);
    }
  }
  if (moved.length) note(`archivos tuyos que se conservan: ${moved.join(', ')}`);
  return left;
}

async function main() {
  if (!pid || !source || !target || !exe || !logFile) { note('parámetros incompletos'); return; }
  note(`esperando a que Claudes se cierre (proceso ${pid})`);
  const deadline = Date.now() + waitSeconds * 1000;
  while (alive(pid) && Date.now() < deadline) await sleep(500);
  if (alive(pid)) { note('Claudes sigue abierto: no se instala'); return; }
  if (!fs.existsSync(path.join(source, exe))) { note(`no está la versión nueva en ${source}`); open(target); return; }

  const now = new Date();
  const aside = path.join(`${target}-tus-archivos`, `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${clock(now).replace(/:/g, '.')}`);
  let backup = `${target}.anterior`;
  // Las copias que hizo este instalador: «<carpeta>.anterior» o «<carpeta>.anterior-<fecha>».
  const mark = path.basename(backup).toLowerCase();
  const isCopy = (name) => name === mark || (name.startsWith(`${mark}-`) && /^\d{13}$/.test(name.slice(mark.length + 1)));
  let beside = [];
  try { beside = namesIn(path.dirname(target)); } catch (err) { note(`no se han podido buscar las copias anteriores (${err.code || err.message})`); }
  for (const name of beside.filter((entry) => isCopy(entry.toLowerCase()))) {
    const old = path.join(path.dirname(target), name);
    if (!isApp(old)) { note(`«${name}» se llama como una copia de la app, pero no lo es: no se toca`); continue; }
    if ((await rescue(old, null, path.join(aside, name))).length) continue; // se conserva entera
    try { fs.rmSync(old, { recursive: true, force: true }); } catch { /* en uso */ }
  }
  if (exists(backup)) backup = `${target}.anterior-${Date.now()}`;

  try {
    await renameWithRetry(target, backup);
  } catch (err) {
    note(`no se pudo apartar la versión instalada (${err.code || err.message}): se deja como estaba`);
    open(target);
    return;
  }

  let placed = false;
  try {
    const how = place(source, target);
    if (!fs.statSync(path.join(target, exe)).isFile()) throw new Error(`falta ${exe} tras colocarla`);
    placed = true;
    note(`versión nueva instalada en ${target} (${how}; la anterior queda en ${backup})`);
  } catch (err) {
    note(`fallo al colocar la versión nueva (${err.code || err.message}): se recupera la anterior`);
    // Lo que ya se hubiera movido vuelve a su carpeta: entre ello puede estar el
    // ejecutable de este instalador, que en marcha no se puede borrar.
    try {
      for (const name of fs.readdirSync(target)) {
        try { fs.renameSync(path.join(target, name), path.join(source, name)); } catch { /* se borra con el resto */ }
      }
    } catch { /* no se llegó a crear */ }
    try { fs.rmSync(target, { recursive: true, force: true }); } catch { /* no había nada */ }
    try { fs.renameSync(backup, target); } catch (e) { note(`no se pudo recuperar la anterior: ${e.message}`); }
  }
  // Fuera de la vuelta atrás, que borra lo que haya en la carpeta: aquí ya no se vuelve.
  if (placed) await rescue(backup, target, path.join(aside, path.basename(backup)));
  open(target);
}

main().catch((err) => note(`error inesperado: ${(err && err.stack) || err}`));
