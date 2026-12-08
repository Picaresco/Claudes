// La comprobación de una mejora preparada en segundo plano («Optimiza»): ClaudHome no se fía del
// informe del modelo. Hace dos copias limpias, la versión de partida y la mejorada, cada una con
// sus propias dependencias; pasa las mismas pruebas y la comprobación funcional en las dos; mide
// alternando una y otra varias rondas, y solo la ofrece si gana de verdad sin empeorar nada
// (judge). Las órdenes son las del manifiesto (optimize-guard.js), fijado antes de la mejora.
const { disk: fs } = require('./fs-tree'); // sin el soporte de .asar de Electron (fs-tree.js)
const path = require('path');
const { spawn, execFile } = require('child_process');
const { runGit } = require('./git');
const { testCounts } = require('./hooks');
const { commandProblem, MEASURE_DIR } = require('./optimize-guard');
const { measureRepo, compareStructure } = require('./structure');
const { removeTree } = require('./fs-tree');
const { coverageOfChanges, MIN_COVERED, TEST_PATH } = require('./optimize-coverage');

const ROUNDS = 6; // rondas de medida (par: la mitad empieza cada versión)
const MAX_NOISE = 0.05; // ruido máximo de una medida (desviación absoluta mediana / mediana)
const MIN_GAIN = 0.10; // ganancia mínima de alguna medida…
const NOISE_TIMES = 3; // … y que supere este múltiplo del ruido
const WORSE_MIN = 0.03; // ninguna medida puede empeorar más que esto…
const WORSE_TIMES = 2; // … o que este múltiplo del ruido, lo que sea mayor
const TEST_MS = 10 * 60 * 1000;
const MEASURE_MS = 2 * 60 * 1000;
const CLONE_MS = 3 * 60 * 1000;
const KEEP_OUTPUT = 200 * 1024; // de la salida de una orden se guarda el final
const DEP_DIRS = ['node_modules']; // dependencias que no están en git y se copian a cada copia
const MAX_DEPS = 3 * 1024 * 1024 * 1024;
const TASKKILL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// Mediana y ruido relativo (desviación absoluta mediana entre la mediana) de unas medidas.
function stats(values) {
  const xs = values.filter((x) => Number.isFinite(x));
  if (!xs.length || xs.length !== values.length) return { median: null, noise: Infinity };
  const med = median(xs);
  const mad = median(xs.map((x) => Math.abs(x - med)));
  if (med === 0) return { median: 0, noise: mad === 0 ? 0 : Infinity };
  return { median: med, noise: mad / Math.abs(med) };
}

// El número que da una orden de medida: la última línea con algo, un número («123», «12.5»,
// «12,5») o un JSON con «valor». null si no lo hay.
function readNumber(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const last = lines[lines.length - 1];
  if (!last) return null;
  let value = null;
  if (last.startsWith('{')) {
    let raw;
    try { raw = JSON.parse(last).valor; } catch { return null; }
    if (typeof raw === 'number') value = raw;
    else if (typeof raw === 'string' && /^\d+(?:[.,]\d+)?$/.test(raw.trim())) value = Number(raw.trim().replace(',', '.'));
  } else {
    const m = /^\d+(?:[.,]\d+)?$/.exec(last);
    if (m) value = Number(m[0].replace(',', '.'));
  }
  // Un tiempo, un tamaño o un ritmo: siempre más que cero (un 0 daría una «mejora» del 100 %).
  return Number.isFinite(value) && value > 0 ? value : null;
}

// La ganancia de una medida (positiva = mejor) entre dos medianas, o null.
function gainOf(before, after, mejor) {
  if (!Number.isFinite(before) || !Number.isFinite(after) || before <= 0) return null;
  const change = (after - before) / before;
  return mejor === 'mas' ? change : -change;
}
const pick = (values, firsts, which) => values.filter((_, r) => firsts[r] === which);

// ¿Se ofrece? base y nueva: { tests: { ok, counts }, check: { ok }, values: [[…] por medida] };
// base.firsts: qué versión empezó cada ronda ('base' o 'nueva'). La ganancia tiene que verse en
// las dos mitades, para que el orden (cachés, el equipo cargándose) no la invente.
// structure: compareStructure de structure.js (o null). Basta una ganancia clara de rendimiento
// o de estructura, siempre que nada empeore. Devuelve { offer, reason, rows, estructura }: rows,
// una por medida de rendimiento, con antes, después, ganancia (positiva = mejor, en tanto por
// uno) y ruido.
// cobertura: coverageOfChanges de optimize-coverage.js (o null si no se ha mirado). Si se ha
// medido, las pruebas y la comprobación tienen que ejecutar al menos MIN_COVERED de lo cambiado.
// Si no se ha podido medir, solo se ofrece con una ganancia de rendimiento (la propia operación
// medida pasa por el cambio); una mejora solo de estructura, no.
function judge(manifest, base, nueva, structure = null, cobertura = null) {
  const rows = manifest.medidas.map((m, i) => {
    const a = stats((base.values || [])[i] || []);
    const b = stats((nueva.values || [])[i] || []);
    // La ganancia, también por separado en las rondas que empezó cada versión.
    const firsts = base.firsts || [];
    const mitades = ['base', 'nueva'].map((which) => {
      const before = pick((base.values || [])[i] || [], firsts, which);
      const after = pick((nueva.values || [])[i] || [], firsts, which);
      return before.length && after.length ? gainOf(stats(before).median, stats(after).median, m.mejor) : null;
    });
    return {
      nombre: m.nombre, operacion: m.operacion, unidad: m.unidad, mejor: m.mejor,
      antes: a.median, despues: b.median, ganancia: gainOf(a.median, b.median, m.mejor), mitades, ruido: Math.max(a.noise, b.noise),
    };
  });
  const no = (reason) => ({ offer: false, reason, rows, estructura: structure, cobertura });
  if (!base.tests || !base.tests.ok) return no('las pruebas de partida no pasan');
  if (!nueva.tests || !nueva.tests.ok) return no('las pruebas no pasan con la mejora');
  // Si la mejora toca sus pruebas, las de partida tienen que seguir pasando con el código nuevo
  // (nueva.original, de originalTests): si no, lo que ha cambiado es lo que se comprueba.
  if (nueva.original && !nueva.original.ok) return no(`con la mejora no pasan las pruebas de partida: ${nueva.original.why}`);
  const before = base.tests.counts;
  const after = nueva.tests.counts;
  if (before && after && Number.isFinite(before.pass) && Number.isFinite(after.pass) && after.pass < before.pass) return no('con la mejora pasan menos pruebas');
  if (before && Number.isFinite(before.pass) && !(after && Number.isFinite(after.pass))) return no('con la mejora no se puede saber cuántas pruebas pasan');
  if (!base.check || !base.check.ok || !nueva.check || !nueva.check.ok) return no('la comprobación de que funciona igual falla');
  if (cobertura && cobertura.medida && cobertura.parte < MIN_COVERED) return no(coverageShort(cobertura));
  const missing = rows.find((r) => r.ganancia === null);
  if (missing) return no(`«${missing.nombre}» no da un número válido`);
  const noisy = rows.find((r) => !(r.ruido <= MAX_NOISE));
  if (noisy) return no(`demasiado ruido al medir «${noisy.nombre}»`);
  const worse = rows.find((r) => r.ganancia < -Math.max(WORSE_MIN, WORSE_TIMES * r.ruido));
  if (worse) return no(`empeora «${worse.nombre}»`);
  if (structure && structure.worse.length) {
    const w = structure.worse[0];
    return no(`empeora la estructura: «${w.nombre}»${w.nuevas && w.nuevas.length ? ` (${w.nuevas[0]})` : ''}`);
  }
  // Que gane en conjunto, por encima del ruido, y también en las dos mitades (si se sabe el orden).
  const steady = (r) => r.mitades.every((g) => g === null) || r.mitades.every((g) => g !== null && g > 0);
  const better = rows.filter((r) => r.ganancia >= MIN_GAIN && r.ganancia > NOISE_TIMES * r.ruido && steady(r));
  const tidier = structure ? structure.better : [];
  if (!better.length && !tidier.length) return no('ninguna medida mejora lo bastante');
  if (!better.length && cobertura && !cobertura.medida) return no(`no se ha podido comprobar qué parte del cambio ejecutan las pruebas (${cobertura.motivo}), y una mejora solo de estructura no se ofrece sin eso`);
  // Lo medido puede ser una parte pequeña del cambio: si el resto está en archivos que no se pueden medir, tampoco.
  const blind = cobertura ? cobertura.sinMedir || [] : [];
  if (!better.length && blind.length) return no(`no se puede comprobar qué ejecutan las pruebas de ${blind.slice(0, 3).map((n) => path.posix.basename(n)).join(', ')}${blind.length > 3 ? '…' : ''} (solo se mide en JavaScript que ejecuta Node), y una mejora solo de estructura no se ofrece sin eso`);
  const said = [
    ...better.map((r) => `«${r.nombre}» ${Math.round(r.ganancia * 100)} % mejor`),
    ...tidier.map((r) => `«${r.nombre}» ${Math.round(r.ganancia * 100)} % menos`),
  ];
  return { offer: true, reason: said.join(', '), rows, estructura: structure, cobertura };
}

// Por qué no basta lo que ejecutan las pruebas, en una frase.
function coverageShort(c) {
  const pct = Math.floor(c.parte * 100);
  const never = c.sinEjecutar.length ? `; de ${c.sinEjecutar.slice(0, 3).map((n) => path.posix.basename(n)).join(', ')} no se ejecuta nada` : '';
  return `las pruebas solo ejecutan el ${pct} % de lo cambiado (hace falta el ${Math.round(MIN_COVERED * 100)} %)${never}`;
}

// Mata un proceso con sus hijos (las pruebas lanzan otros).
function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') execFile(TASKKILL, ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
  else child.kill('SIGKILL');
}

// Ejecuta una orden del manifiesto con Git Bash, en `cwd`, tras pasarla por la guardia.
// → { code, out, ms, timedOut, stopped, incomplete, problem } (code: null si se cortó por el plazo o al
// parar; incomplete: no se ha esperado a que cierre su salida, así que puede faltar lo último)
// Si la orden deja algo en marcha con su salida abierta («servidor & echo listo»), el aviso de que
// ha terminado («close») no llega hasta que eso acabe: desde que termina o se corta solo se espera
// GRACE_MS. Lo que quede en marcha ya no se escucha (en Windows no se puede cortar: su padre ya no está).
const GRACE_MS = 4000;
function runCommand(command, { cwd, bash, env, timeout = TEST_MS, signal = null }) {
  const problem = commandProblem(command, { root: cwd });
  if (problem) return Promise.resolve({ code: null, out: '', ms: 0, timedOut: false, stopped: false, incomplete: false, problem });
  if (!bash) return Promise.resolve({ code: null, out: '', ms: 0, timedOut: false, stopped: false, incomplete: false, problem: 'no hay Git Bash' });
  if (signal && signal.aborted) return Promise.resolve({ code: null, out: '', ms: 0, timedOut: false, stopped: true, incomplete: false, problem: null }); // ya parada: ni se lanza
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    let out = '';
    let timedOut = false;
    let stopped = false;
    let grace = null;
    let settled = false;
    // Sin NODE_TEST_CONTEXT: si ClaudHome corre dentro de `node --test` (sus propias pruebas), un
    // `node --test` del proyecto se creería un subproceso suyo y terminaría siempre bien.
    const own = { ...env };
    delete own.NODE_TEST_CONTEXT;
    const child = spawn(bash, ['-c', command], { cwd, env: own, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const keep = (d) => { out += d; if (out.length > KEEP_OUTPUT * 2) out = out.slice(-KEEP_OUTPUT); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const done = (code, closed = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      if (signal) signal.removeEventListener('abort', onAbort);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ code: timedOut || stopped ? null : code, out: out.slice(-KEEP_OUTPUT), ms: Number(process.hrtime.bigint() - started) / 1e6, timedOut, stopped, incomplete: !closed, problem: null });
    };
    const soon = (code) => { if (!grace) grace = setTimeout(() => done(code), GRACE_MS); };
    const stop = () => { killTree(child); soon(null); };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeout);
    function onAbort() { stopped = true; stop(); }
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', () => done(null));
    child.on('exit', (code) => soon(code));
    child.on('close', (code) => done(code, true));
  });
}

// Lo que ocupan las dependencias del proyecto que hay que copiar (bytes), o Infinity si pasa del máximo.
async function depsSize(project, max = MAX_DEPS) {
  let total = 0;
  const walk = async (dir) => {
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (total > max) return;
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) { try { total += (await fs.promises.stat(full)).size; } catch { /* ya no está */ } }
    }
  };
  for (const name of DEP_DIRS) await walk(path.join(project, name));
  return total > max ? Infinity : total;
}

// Copia unas dependencias sin sus enlaces (los de un monorepo o «npm link»; en Windows, uniones,
// que además no se pueden copiar tal cual sin permisos de administrador). Lo que se escribiera a
// través de un enlace iría a la carpeta del usuario, así que los que apuntan dentro del proyecto
// se rehacen hacia la copia (una unión a la carpeta equivalente, o el archivo copiado); si alguno
// apunta fuera, no se sigue: no hay copia segura de eso. → { ok, error }
async function copyDeps(src, to, project, copy) {
  const links = [];
  await fs.promises.cp(src, to, {
    recursive: true, force: true,
    filter: async (from) => {
      const st = await fs.promises.lstat(from);
      if (st.isSymbolicLink()) { links.push(from); return false; }
      return true;
    },
  });
  const top = `${path.resolve(project).toLowerCase()}${path.sep}`;
  for (const from of links) {
    let target;
    try { target = path.resolve(path.dirname(from), await fs.promises.readlink(from)); } catch { return { ok: false, error: `no se puede leer el enlace ${path.basename(from)}` }; }
    if (!`${target.toLowerCase()}${path.sep}`.startsWith(top)) return { ok: false, error: `una dependencia (${path.relative(project, from)}) enlaza fuera del proyecto` };
    const link = path.join(copy, path.relative(project, from));
    const inCopy = path.join(copy, path.relative(project, target));
    fs.mkdirSync(path.dirname(link), { recursive: true });
    let isDir;
    try { isDir = fs.statSync(target).isDirectory(); } catch { continue; } // roto: se queda fuera
    if (isDir) fs.symlinkSync(inCopy, link, 'junction');
    else fs.copyFileSync(target, link);
  }
  return { ok: true, error: null };
}

// Una copia limpia de `from` en el commit `sha`, con las dependencias de `deps` copiadas (no
// enlazadas) y los guiones de medida (files: { nombre: contenido }) en MEASURE_DIR, fuera de git.
// → { ok, error }
async function cloneAt({ from, sha, dest, deps = null, files = {}, git = runGit }) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const clone = await git(['clone', '--no-hardlinks', '--quiet', '--no-checkout', from, dest], { env: { GIT_ALLOW_PROTOCOL: 'file' }, timeout: CLONE_MS });
  if (!clone.ok) return { ok: false, error: `no se ha podido copiar (${clone.stderr.trim().slice(0, 200)})` };
  const checkout = await git(['checkout', '--quiet', '--detach', sha], { cwd: dest, timeout: CLONE_MS });
  if (!checkout.ok) return { ok: false, error: `no se ha podido sacar ${sha.slice(0, 8)} (${checkout.stderr.trim().slice(0, 200)})` };
  const head = await git(['rev-parse', 'HEAD'], { cwd: dest });
  if (!head.ok || head.stdout.trim() !== sha) return { ok: false, error: 'la copia no está en el commit esperado' };
  // La copia no guarda el camino a la carpeta de la que sale (el proyecto del usuario): lo que se
  // ejecute en ella no lo tiene a mano para leerlo ni para empujarle nada.
  const cut = await git(['remote', 'remove', 'origin'], { cwd: dest });
  if (!cut.ok) return { ok: false, error: 'no se ha podido desligar la copia de su origen' };
  // Lo que no va en git no se confirma por error (si el proyecto no lo ignora ya).
  const exclude = path.join(dest, '.git', 'info', 'exclude');
  fs.mkdirSync(path.dirname(exclude), { recursive: true });
  fs.appendFileSync(exclude, `\n${[MEASURE_DIR, ...DEP_DIRS].map((d) => `/${d}/`).join('\n')}\n`);
  if (deps) {
    for (const name of DEP_DIRS) {
      const src = path.join(deps, name);
      if (!fs.existsSync(src)) continue;
      const copied = await copyDeps(src, path.join(dest, name), deps, dest);
      if (!copied.ok) return copied;
    }
  }
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(dest, MEASURE_DIR, name);
    if (!target.startsWith(path.join(dest, MEASURE_DIR) + path.sep)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  return { ok: true, error: null };
}

// Pruebas y comprobación funcional en una copia: { tests: { ok, counts }, check: { ok } }.
async function testCopy(manifest, dir, opts) {
  const tests = await (opts.run || runCommand)(manifest.pruebas, { ...opts, cwd: dir, timeout: TEST_MS });
  // (Con la salida a medias no se dan por pasadas: no se ha visto cómo acaban.)
  // Ni si su propio resumen cuenta fallos, termine como termine la orden.
  const counts = testCounts(tests.out);
  const result = { tests: { ok: tests.code === 0 && !tests.incomplete && !(counts && counts.fail > 0), counts, problem: tests.problem, timedOut: tests.timedOut } };
  if (manifest.comprobacion === manifest.pruebas) result.check = { ok: result.tests.ok };
  else {
    const check = await (opts.run || runCommand)(manifest.comprobacion, { ...opts, cwd: dir, timeout: TEST_MS });
    result.check = { ok: check.code === 0 && !check.incomplete, problem: check.problem };
  }
  return result;
}

// Lo que decide qué se prueba y cómo, además de los archivos de pruebas (TEST_PATH): su configuración.
const TEST_SETUP = /(^|\/)(?:package\.json|jest\.config\.(?:[cm]?[jt]s|json)|vitest\.config\.[cm]?[jt]s|\.mocharc(?:\.\w+)?|karma\.conf\.[cm]?js|playwright\.config\.[cm]?[jt]s|pytest\.ini|tox\.ini|setup\.cfg|pyproject\.toml|conftest\.py|phpunit\.xml(?:\.dist)?|Makefile|test_[^/]*\.py|[^/]*_test\.(?:py|go)|[^/]*\.tests\.ps1|[^/]*Tests?\.(?:cs|java|kt)|test-[^/]*\.[cm]?[jt]s|[^/]*[-_.]test\.[cm]?[jt]sx?|test\.[cm]?[jt]s|[^/]*\.snap)$/i; // (y las instantáneas de Jest: son lo que se espera)

const TEST_CONFIG = /(^|\/)(?:package\.json|jest\.config\.(?:[cm]?[jt]s|json)|vitest\.config\.[cm]?[jt]s|\.mocharc(?:\.\w+)?|karma\.conf\.[cm]?js|playwright\.config\.[cm]?[jt]s|pytest\.ini|tox\.ini|setup\.cfg|pyproject\.toml|conftest\.py|phpunit\.xml(?:\.dist)?|Makefile)$/i;
const PACKAGE_JSON = /(^|\/)package\.json$/i;
const TEST_KEYS = ['scripts', 'jest', 'mocha', 'ava', 'vitest', 'tap', 'c8', 'nyc']; // lo que en package.json decide cómo se prueba

// Deja en el package.json de la copia `dest` los guiones y la configuración de pruebas de la
// versión de partida, sin tocar lo demás. → false si no se puede (se recupera entero).
async function mergeTestSetup({ git, base, dest, name }) {
  try {
    const before = await git(['show', `${base.sha}:${name}`], { cwd: dest, maxBuffer: 8 * 1024 * 1024 });
    if (!before.ok) return false;
    const was = JSON.parse(before.stdout);
    const now = JSON.parse(fs.readFileSync(path.join(dest, name), 'utf8'));
    if (!was || !now || typeof was !== 'object' || typeof now !== 'object') return false;
    for (const key of TEST_KEYS) { if (key in was) now[key] = was[key]; else delete now[key]; }
    fs.writeFileSync(path.join(dest, name), `${JSON.stringify(now, null, 2)}\n`);
    return true;
  } catch { return false; } // borrado en la mejorada, o no es JSON
}

// Las pruebas de partida, con el código mejorado. Si la mejora cambia, borra o mueve archivos de
// pruebas (o lo que decide cuáles se pasan), que pasen «las suyas» no dice que el código siga
// haciendo lo mismo: en otra copia de la versión mejorada (dest) se dejan esos archivos como
// estaban en la de partida y se pasan otra vez. Una mejora puede añadir pruebas; lo que no puede
// es dejar de cumplir las que había. seen: una copia donde están los dos commits.
// → null si la mejora no toca nada de eso; si no, { ok, why, counts, files }.
async function originalTests({ manifest, base, nueva, seen, dest, deps, files, git, opts, before }) {
  const diff = await git(['-c', 'core.quotePath=false', 'diff', '-M', '--name-status', '-z', `${base.sha}..${nueva.sha}`], { cwd: seen, maxBuffer: 16 * 1024 * 1024 });
  if (!diff.ok) return { ok: false, why: 'no se ha podido ver qué pruebas cambia la mejora', counts: null, files: [] };
  const parts = diff.stdout.split('\0');
  const touched = []; // como se llamaban en la versión de partida (los nuevos no estaban)
  const added = []; // lo que no estaba (nuevo, o con otro nombre)
  for (let i = 0; i < parts.length && parts[i];) {
    const status = parts[i][0];
    const moved = status === 'R' || status === 'C';
    if (status === 'A') added.push(parts[i + 1]); else touched.push(parts[i + 1]);
    if (moved) added.push(parts[i + 2]);
    i += moved ? 3 : 2;
  }
  const old = touched.filter((name) => TEST_PATH.test(name) || TEST_SETUP.test(name));
  // Una configuración de pruebas nueva también cambia cuáles se pasan (un jest.config.js que solo
  // incluya una prueba nueva): en la copia se quita. Un package.json nuevo no: el código puede necesitarlo.
  const extra = added.filter((name) => TEST_CONFIG.test(name) && !PACKAGE_JSON.test(name));
  const mine = [...old, ...extra];
  if (!mine.length) return null;
  const names = `${mine.slice(0, 3).map((n) => path.posix.basename(n)).join(', ')}${mine.length > 3 ? '…' : ''}`;
  const copy = await cloneAt({ from: nueva.from, sha: nueva.sha, dest, deps, files, git });
  if (!copy.ok) return { ok: false, why: copy.error, counts: null, files: mine };
  const failed = () => ({ ok: false, why: `no se han podido recuperar las pruebas de partida (${names})`, counts: null, files: mine });
  // De un package.json que sigue ahí solo se recupera lo que decide cómo se prueba (los guiones y
  // la configuración de las herramientas de pruebas): lo demás puede necesitarlo el código nuevo
  // (un alias en «imports», «type»…).
  const whole = [];
  for (const name of old) {
    const merged = PACKAGE_JSON.test(name) && await mergeTestSetup({ git, base, dest, name });
    if (!merged) whole.push(name);
  }
  if (whole.length && !(await git(['checkout', '--quiet', base.sha, '--', ...whole], { cwd: dest, timeout: CLONE_MS })).ok) return failed();
  for (const name of extra) {
    const target = path.join(dest, name);
    if (!target.startsWith(dest + path.sep)) return failed();
    try { fs.rmSync(target, { force: true }); } catch { return failed(); }
  }
  const run = await (opts.run || runCommand)(manifest.pruebas, { ...opts, cwd: dest, timeout: TEST_MS });
  const counts = testCounts(run.out);
  if (run.code !== 0 || run.incomplete || (counts && counts.fail > 0)) return { ok: false, why: `la mejora cambia ${names}, y como estaban antes fallan con el código nuevo`, counts, files: mine };
  if (before && counts && Number.isFinite(before.pass) && Number.isFinite(counts.pass) && counts.pass < before.pass) {
    return { ok: false, why: `la mejora cambia ${names}, y como estaban antes pasan menos pruebas`, counts, files: mine };
  }
  return { ok: true, why: '', counts, files: mine };
}

// Las medidas, alternando: una vez cada versión para calentar (no cuenta) y después ROUNDS rondas
// (un número par), la mitad empezando por la de partida y la otra mitad por la mejorada, en
// espejo: base-nueva, nueva-base, nueva-base, base-nueva…
// → [valoresBase, valoresNueva, firsts] (firsts: qué versión empezó cada ronda)
async function measureBoth(manifest, baseDir, newDir, opts) {
  const run = opts.run || runCommand;
  const asked = opts.rounds || ROUNDS;
  const rounds = asked % 2 ? asked + 1 : asked;
  const firsts = [];
  const base = manifest.medidas.map(() => []);
  const nueva = manifest.medidas.map(() => []);
  const once = async (m, dir) => {
    const r = await run(m.orden, { ...opts, cwd: dir, timeout: MEASURE_MS });
    return r.code === 0 && !r.incomplete ? readNumber(r.out) : null; // con la salida a medias, el último número puede no serlo
  };
  for (const m of manifest.medidas) { await once(m, baseDir); await once(m, newDir); } // calentar
  for (let round = 0; round < rounds; round += 1) {
    if (opts.signal && opts.signal.aborted) break;
    const newFirst = [false, true, true, false][round % 4];
    firsts.push(newFirst ? 'nueva' : 'base');
    const order = newFirst ? [[newDir, nueva], [baseDir, base]] : [[baseDir, base], [newDir, nueva]];
    for (const [i, m] of manifest.medidas.entries()) {
      for (const [dir, into] of order) into[i].push(await once(m, dir));
    }
  }
  return [base, nueva, firsts];
}

// La comprobación completa. base y nueva: { from (repositorio del que copiar), sha }. work: carpeta
// donde hacer las copias (se borran al acabar). deps: carpeta del proyecto con sus dependencias.
// review({ diff, baseSha, newSha, cwd }) → { ok, reason } (revisión independiente del cambio;
// cwd es la copia con la versión mejorada).
// → { offer, reason, rows, tests: { antes, despues }, review }
async function verify({ manifest, files = {}, base, nueva, work, deps, bash, env, signal = null, log = () => {}, review = null, git = runGit, run = null, rounds = ROUNDS }) {
  const vbase = path.join(work, 'vbase');
  const vnueva = path.join(work, 'vnueva');
  const voriginal = path.join(work, 'voriginal'); // la mejorada con las pruebas de partida (originalTests)
  const covDir = path.join(work, 'cobertura'); // fuera de las copias: no se mezcla con el proyecto
  const no = (reason, extra = {}) => ({ offer: false, reason, rows: [], tests: null, review: null, ...extra });
  try {
    for (const dir of [vbase, vnueva, voriginal, covDir]) removeTree(dir);
    for (const [spec, dest] of [[base, vbase], [nueva, vnueva]]) {
      const copy = await cloneAt({ from: spec.from, sha: spec.sha, dest, deps, files, git });
      if (!copy.ok) return no(copy.error);
      if (signal && signal.aborted) return no('parada');
    }
    // La estructura, en las dos copias tal cual salen de git (sin dependencias ni guiones), con
    // los archivos renombrados (para no tomarlos por nuevos en los ciclos).
    const [sb, sn] = [await measureRepo(vbase, { git }), await measureRepo(vnueva, { git })];
    const renames = await renamed(git, vnueva, base.sha, nueva.sha);
    const structure = sb.error || sn.error ? null : compareStructure(sb, sn, { renames });
    const opts = { bash, env, signal, run };
    const b = await testCopy(manifest, vbase, opts);
    if (signal && signal.aborted) return no('parada');
    // La versión nueva, con la cobertura de V8: qué ejecutan de lo cambiado las pruebas y la comprobación.
    fs.mkdirSync(covDir, { recursive: true });
    const n = await testCopy(manifest, vnueva, { ...opts, env: { ...env, NODE_V8_COVERAGE: covDir } });
    if (signal && signal.aborted) return no('parada');
    // Si la mejora toca sus pruebas, las de partida también tienen que pasar con el código nuevo.
    if (b.tests.ok && n.tests.ok) {
      const original = await originalTests({ manifest, base, nueva, seen: vnueva, dest: voriginal, deps, files, git, opts, before: b.tests.counts });
      if (signal && signal.aborted) return no('parada');
      if (original) n.original = original;
      if (original && !original.ok) return { ...judge(manifest, b, n, null, null), tests: { antes: b.tests.counts, despues: n.tests.counts }, review: null };
    }
    const changes = await git(['-c', 'core.quotePath=false', 'diff', '-U0', '-M', '--no-color', '--no-ext-diff', `${base.sha}..${nueva.sha}`], { cwd: vnueva, maxBuffer: 64 * 1024 * 1024 });
    const cobertura = changes.ok ? coverageOfChanges({ dir: vnueva, coverageDir: covDir, diff: changes.stdout })
      : { medida: false, motivo: 'no se ha podido sacar el cambio', lineas: 0, ejecutadas: 0, parte: null, sinEjecutar: [], sinMedir: [] };
    try { removeTree(covDir); } catch { /* en uso: se borra con el resto */ }
    const tests = { antes: b.tests.counts, despues: n.tests.counts };
    // Si las pruebas no pasan por lo cambiado, no hace falta medir nada.
    if (b.tests.ok && n.tests.ok && cobertura.medida && cobertura.parte < MIN_COVERED) {
      return { ...judge(manifest, b, n, structure, cobertura), tests, review: null };
    }
    let values = [[], [], []];
    if (b.tests.ok && n.tests.ok && b.check.ok && n.check.ok && manifest.medidas.length) values = await measureBoth(manifest, vbase, vnueva, { ...opts, rounds });
    if (signal && signal.aborted) return no('parada');
    const verdict = judge(manifest, { ...b, values: values[0], firsts: values[2] }, { ...n, values: values[1] }, structure, cobertura);
    if (!verdict.offer) return { ...verdict, tests, review: null };
    let opinion = null;
    if (review) {
      const diff = await git(['diff', '--no-color', '--no-ext-diff', `${base.sha}..${nueva.sha}`], { cwd: vnueva, maxBuffer: 32 * 1024 * 1024 });
      if (!diff.ok) return { ...verdict, offer: false, reason: 'no se ha podido sacar el cambio para revisarlo', tests, review: null };
      opinion = await review({ diff: diff.stdout, baseSha: base.sha, newSha: nueva.sha, cwd: vnueva });
      if (!opinion || !opinion.ok) return { ...verdict, offer: false, reason: `la revisión no la da por buena${opinion && opinion.reason ? `: ${opinion.reason}` : ''}`, tests, review: opinion };
    }
    log(`Optimiza: comprobada (${verdict.reason})`);
    return { ...verdict, tests, review: opinion };
  } finally {
    for (const dir of [vbase, vnueva, voriginal, covDir]) {
      try { await fs.promises.rm(dir, { recursive: true, force: true }); } catch { /* en uso: se limpia al arrancar */ }
    }
  }
}

// Los archivos renombrados entre dos commits: { antes → después }.
async function renamed(git, cwd, from, to) {
  const r = await git(['-c', 'core.quotePath=false', 'diff', '-M', '--name-status', '-z', `${from}..${to}`], { cwd, maxBuffer: 16 * 1024 * 1024 });
  const out = {};
  if (!r.ok) return out;
  const parts = r.stdout.split('\0');
  for (let i = 0; i < parts.length && parts[i];) {
    if (/^[RC]/.test(parts[i])) { out[parts[i + 1]] = parts[i + 2]; i += 3; } else i += 2;
  }
  return out;
}

module.exports = {
  ROUNDS, MAX_NOISE, MIN_GAIN, DEP_DIRS, MAX_DEPS,
  stats, readNumber, judge, runCommand, depsSize, cloneAt, testCopy, measureBoth, verify, killTree,
};
