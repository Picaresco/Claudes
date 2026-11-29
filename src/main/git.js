// El único sitio desde el que la app lanza git. Mira proyectos que pueden no ser de fiar (al abrir
// una pestaña, antes de que Claude Code pregunte por la confianza), y la configuración de un
// repositorio (su .git/config, que puede venir en un .zip) puede hacer que una simple consulta
// ejecute programas. Por eso git va siempre:
// - sin core.fsmonitor. Vacío y no «false»: hasta git 2.35.1, «false» sería el nombre de un programa;
// - sin hooks (git status y git diff pueden lanzar post-index-change);
// - sin hacer caso a un repositorio «bare» metido en una subcarpeta (puede venir en un clon normal);
// - sin descargar nada (en un clon parcial lanzaría el programa que diga su configuración), sin
//   escribir nada que no haga falta y sin preguntar;
// - sin variables GIT_* heredadas (un GIT_DIR lo mandaría a otro repositorio);
// - con la ruta completa del programa y sin trabajar dentro de la carpeta del proyecto: en
//   Windows, los programas y sus bibliotecas se pueden buscar primero en la carpeta de trabajo.
// Los filtros (p. ej. los de Git LFS), los comparadores y los conversores no se pueden quitar sin
// más: sin ellos, el resultado sería otro y no el que vería Codex, que lanza su propio git. Así que,
// antes de comparar archivos, projectPrograms dice si los trae el propio proyecto, y entonces ni se
// compara ni se revisa. Los de la configuración global o del equipo son del usuario: esos valen.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const SAFE_CONFIG = ['core.fsmonitor=', 'core.hooksPath=/dev/null', 'safe.bareRepository=explicit'];

// git, buscado solo en las carpetas con ruta completa del PATH: nunca en la del proyecto.
let gitPath;
function findGit() {
  if (gitPath !== undefined) return gitPath;
  const name = process.platform === 'win32' ? 'git.exe' : 'git';
  gitPath = null;
  for (const dir of (process.env.PATH || process.env.Path || '').split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, name);
    try { if (fs.statSync(candidate).isFile()) { gitPath = candidate; break; } } catch { /* no está aquí */ }
  }
  return gitPath;
}

// El git que instala Git for Windows junto a su bash, por si no está en el PATH de la app.
function gitNearBash(gitBash) {
  if (!gitBash) return null;
  const near = path.join(path.dirname(path.dirname(gitBash)), 'cmd', 'git.exe');
  return fs.existsSync(near) ? near : null;
}

function safeEnv(base = process.env) {
  const env = Object.fromEntries(Object.entries(base).filter(([name]) => !/^GIT_/i.test(name)));
  return {
    ...env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: 'none',
    NoDefaultCurrentDirectoryInExePath: '1',
  };
}

// Lo mismo, para un programa que lanza su propio git (Codex): sin las variables heredadas, que
// lo mandarían a otro repositorio que el comprobado, y con esas opciones (desde git 2.31).
function guardedEnv(base = process.env) {
  const env = { ...safeEnv(base), GIT_CONFIG_COUNT: String(SAFE_CONFIG.length) };
  SAFE_CONFIG.forEach((option, i) => {
    const cut = option.indexOf('=');
    env[`GIT_CONFIG_KEY_${i}`] = option.slice(0, cut);
    env[`GIT_CONFIG_VALUE_${i}`] = option.slice(cut + 1);
  });
  return env;
}

// ¿Entiende esas variables el git de este equipo? Uno anterior a la 2.31 las pasa por alto sin
// decir nada, y el git de Codex iría sin protecciones.
async function readsEnvConfig({ run = runGit, ...options } = {}) {
  const env = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'claudhome.prueba', GIT_CONFIG_VALUE_0: 'llega' };
  const { ok, stdout } = await run(['config', '--get', 'claudhome.prueba'], { ...options, env });
  return Boolean(ok) && stdout.trim() === 'llega';
}

// Lanza git en la carpeta `cwd`. Nunca falla: devuelve { ok, code, stdout, stderr, missing }.
// config: más opciones «clave=valor»; input: lo que se le pasa por la entrada; env: más variables;
// encoding 'buffer' para leer la salida sin convertirla.
function runGit(args, { cwd, config = [], exe = findGit(), env = {}, input = null, timeout = 10000, maxBuffer = 16 * 1024 * 1024, encoding = 'utf8', signal = null } = {}) {
  const empty = encoding === 'buffer' ? Buffer.alloc(0) : '';
  if (!exe) return Promise.resolve({ ok: false, code: null, stdout: empty, stderr: '', missing: true });
  const full = [...(cwd ? ['-C', cwd] : []), ...[...SAFE_CONFIG, ...config].flatMap((c) => ['-c', c]), ...args];
  const options = { cwd: path.dirname(exe), env: { ...safeEnv(), ...env }, windowsHide: true, timeout, maxBuffer, encoding };
  if (signal) options.signal = signal;
  return new Promise((resolve) => {
    const child = execFile(exe, full, options, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? err.code : 0, stdout: stdout || empty, stderr: String(stderr || ''), missing: Boolean(err && err.code === 'ENOENT') });
    });
    if (input !== null && child.stdin) {
      child.stdin.on('error', () => { /* git ha terminado antes de leerlo todo */ });
      child.stdin.end(input);
    }
  });
}

// Lo que hace que git ejecute programas al mirar los cambios de un proyecto.
const RUNS = '^((filter|lfs)\\..*\\.(clean|smudge|process)|diff\\.external|diff\\..*\\.(command|textconv)|core\\.fsmonitor)$';
// Lo que pone «git lfs install», tal cual. Sus extensiones (lfs.extension.<nombre>.clean) son
// otros programas, que git-lfs ejecuta.
const LFS = /^git[- ]lfs (?:clean|smudge|filter-process)(?: --skip)?(?: (?:-- )?%f)?$/;
const YES_NO = /^(?:true|false|yes|no|on|off|0|1)?$/i; // core.fsmonitor: el propio de git, no un programa

const MAX_REPOS = 50; // el proyecto y sus submódulos

// Los submódulos de un repositorio que están en el disco: [{ rel, full }], o null si no se sabe.
async function submodules(cwd, run, options) {
  const top = await run(['rev-parse', '--show-toplevel'], { cwd, ...options });
  if (!top.ok) return top.code === 128 ? [] : null; // no es un repositorio con archivos: nada que comparar
  const root = path.resolve(top.stdout.replace(/\r?\n$/, ''));
  const listed = await run(['ls-files', '--stage', '-z', '--full-name', '--', ':/'], { cwd: root, maxBuffer: 256 * 1024 * 1024, ...options });
  if (!listed.ok) return null;
  return listed.stdout.split('\0').filter((line) => line.startsWith('160000 ')).map((line) => line.slice(line.indexOf('\t') + 1))
    .map((rel) => ({ rel, full: path.join(root, rel) }))
    .filter(({ full }) => fs.existsSync(path.join(full, '.git')));
}

// Qué programas define el propio proyecto (su .git/config, lo que incluya y la configuración de la
// copia de trabajo) y sus submódulos: al comparar, git entra en cada uno con su configuración.
// Solo lee la configuración y la lista de archivos: no ejecuta nada. Devuelve { ok, found }:
// ok = false si no se ha podido mirar todo (--show-scope necesita git 2.26) y found, los nombres
// de las opciones (sin su valor, que puede llevar algo privado) y, entre paréntesis, el submódulo.
async function projectPrograms(cwd, { run = runGit, ...options } = {}) {
  const found = [];
  const pending = [{ dir: cwd, rel: '' }];
  for (let seen = 0; pending.length; seen += 1) {
    if (seen >= MAX_REPOS) return { ok: false, found };
    const { dir, rel } = pending.shift();
    const own = await repoPrograms(dir, run, options);
    if (!own.ok) return { ok: false, found };
    found.push(...own.found.map((key) => (rel ? `${key} (${rel})` : key)));
    const inner = await submodules(dir, run, options);
    if (!inner) return { ok: false, found };
    pending.push(...inner.map((sub) => ({ dir: sub.full, rel: rel ? `${rel}/${sub.rel}` : sub.rel })));
  }
  return { ok: true, found };
}

// Los de un solo repositorio.
async function repoPrograms(cwd, run, options) {
  const { ok, code, stdout } = await run(['config', '--show-scope', '--null', '--get-regexp', RUNS], { cwd, ...options });
  if (!ok) return { ok: code === 1, found: [] }; // 1: no hay ninguna
  const parts = stdout.split('\0'); // «ámbito», «clave\nvalor», «ámbito», «clave\nvalor»…
  const found = new Set();
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const cut = parts[i + 1].indexOf('\n');
    const key = cut < 0 ? parts[i + 1] : parts[i + 1].slice(0, cut);
    const value = cut < 0 ? '' : parts[i + 1].slice(cut + 1);
    if (!['local', 'worktree'].includes(parts[i]) || !value) continue;
    if (key === 'core.fsmonitor' ? YES_NO.test(value) : key.startsWith('filter.') && LFS.test(value)) continue;
    found.add(key);
  }
  return { ok: true, found: [...found] };
}

module.exports = { findGit, gitNearBash, safeEnv, guardedEnv, readsEnvConfig, runGit, projectPrograms };
