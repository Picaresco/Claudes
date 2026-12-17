// Codex al día. Los modelos nuevos de OpenAI solo los enseña un Codex reciente: con uno antiguo,
// ClaudHome pregunta qué modelos hay y le contestan los de antes. Así que al arrancar (y cada pocas
// horas) se mira si hay una versión estable más nueva y se instala sola, sin preguntar:
//   · solo el Codex instalado con npm en Windows (codex.cmd en una carpeta del PATH); los demás no
//     se tocan;
//   · con el npm de ese equipo, la versión exacta, en la misma carpeta y sin ejecutar scripts;
//   · nunca con Codex en marcha (Windows no deja cambiar un programa abierto): ni lanzado por la app
//     (codex-gate.js) ni por otro programa (una terminal, por ejemplo). Si lo está, se deja para luego;
//   · la descarga va antes y sin cerrojo; con el cerrojo solo se instala lo ya bajado, sin red, que
//     es un momento;
//   · después se comprueba que arranca ese Codex (el de su carpeta, no otro). Si no, se reinstala; si
//     tampoco, se vuelve a la de antes;
//   · mientras se instala queda apuntado: si la app se cierra en ese momento, se repara al volver.
const cp = require('child_process');
const fs = require('fs');
const path = require('path');
const { gate: appGate } = require('./codex-gate');
const programs = require('./programs');

const PACKAGE = '@openai/codex';
const STABLE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/; // una versión estable: ni de pruebas ni nada que no sea una versión
const VIEW_TIMEOUT = 60 * 1000;
const WARM_TIMEOUT = 10 * 60 * 1000;
// Con la descarga ya hecha son unos segundos. Lo que espera a que acabe no espera sin fin (codex-gate.js).
const INSTALL_TIMEOUT = 2 * 60 * 1000;
const GRACE = 20 * 1000; // si npm no se cierra al cortarlo, a los 20 s se insiste de otra forma
const MAX_REPAIRS = 2; // veces que se intenta reparar una instalación que quedó rota
const RETRY = 15 * 60 * 1000; // otro programa lo está usando: se vuelve a mirar
const SOON = 5000; // Codex acaba de quedar libre
const MAX_FAILS = 3; // intentos con una misma versión
const EVERY = 6 * 3600 * 1000; // la app puede pasar semanas abierta
// Con su ruta completa: por el nombre, Windows podría lanzar uno que hubiera en la carpeta de trabajo.
const TASKKILL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');

const numbers = (version) => version.split('.').map(Number);
// ¿Es `a` más nueva que `b`? (las dos, estables)
function newer(a, b) {
  const x = numbers(a);
  const y = numbers(b);
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

const isFile = (file) => { try { return fs.statSync(file).isFile(); } catch { return false; } };
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const packageDir = (dir) => path.join(dir, 'node_modules', '@openai', 'codex');

// La versión del paquete de Codex que hay junto a codex.cmd (en `dir`), tal como la dice su
// package.json, o null si ahí no hay un paquete de Codex.
function packageVersion(dir) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(packageDir(dir), 'package.json'), 'utf8'));
    return pkg && pkg.name === PACKAGE && typeof pkg.version === 'string' ? pkg.version : null;
  } catch { return null; }
}

// El programa de Windows de Codex es una dependencia opcional con alias: «@openai/codex-win32-x64»
// → «npm:@openai/codex@0.177.1-win32-x64». De ese valor, el paquete que hay que bajar; null si no
// tiene esa forma.
const PLATFORM = /^codex-win32-(x64|arm64)$/;
const SPEC = /^npm:(@openai\/codex@\d{1,4}\.\d{1,4}\.\d{1,4}-win32-(?:x64|arm64))$/;
const specOf = (value) => { const m = typeof value === 'string' ? SPEC.exec(value) : null; return m ? m[1] : null; };
// El que usa el Codex instalado (el de la arquitectura de su node): { key: qué dependencia es,
// spec: de qué paquete sale en la versión instalada }, o null si no se reconoce.
function platformOf(pkgDir) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
    const optional = pkg && pkg.optionalDependencies && typeof pkg.optionalDependencies === 'object' ? pkg.optionalDependencies : {};
    const name = fs.readdirSync(path.join(pkgDir, 'node_modules', '@openai')).find((n) => PLATFORM.test(n) && specOf(optional[`@openai/${n}`]));
    return name ? { key: `@openai/${name}`, spec: specOf(optional[`@openai/${name}`]) } : null;
  } catch { return null; }
}

// Con qué se instala en esa carpeta: el mismo node con el que se lanza Codex (codex.js, launcher) y
// el npm que viene con él. { node, npmCli }, o null si falta alguno.
function toolsFor(dir, onPath) {
  const bundled = path.join(dir, 'node.exe');
  const node = isFile(bundled) ? bundled : onPath('node.exe');
  const npmCli = node ? path.join(path.dirname(node), 'node_modules', 'npm', 'bin', 'npm-cli.js') : null;
  return npmCli && isFile(npmCli) ? { node, npmCli } : null;
}

// Dónde está el Codex de npm y con qué se actualiza: { dir (donde está codex.cmd), pkgDir, node,
// npmCli, version }, o { skip: por qué no se toca }. exe: el Codex que usa la app · onPath(nombre):
// ese programa en las carpetas con ruta completa del PATH.
function locate({ exe, onPath, platform = process.platform }) {
  if (platform !== 'win32') return { skip: 'solo se actualiza solo en Windows' };
  if (!exe) return { skip: 'Codex no está instalado' };
  if (!path.isAbsolute(exe) || path.basename(exe).toLowerCase() !== 'codex.cmd') return { skip: 'no está instalado con npm' };
  // El del PATH, nunca uno que esté en la carpeta de trabajo de la app.
  const shim = onPath('codex.cmd');
  if (!shim || !same(shim, exe)) return { skip: 'el Codex que se usa no es el del PATH' };
  const dir = path.dirname(exe);
  const version = packageVersion(dir);
  if (!version) return { skip: 'no se encuentra el paquete de Codex junto a codex.cmd' };
  if (!STABLE.test(version)) return { skip: 'la versión instalada es de pruebas' };
  const tools = toolsFor(dir, onPath);
  if (!tools) return { skip: 'no se encuentra npm junto a node' };
  return { dir, pkgDir: packageDir(dir), ...tools, version };
}

// Para reparar una instalación que quedó a medias, cuando puede que ya no esté ni codex.cmd: con qué
// se instala en esa carpeta, si sigue siendo una del PATH. { dir, pkgDir, node, npmCli } o null.
function kitFor(dir, { onPath, inPath }) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir) || !inPath(dir)) return null;
  const tools = toolsFor(dir, onPath);
  return tools ? { dir, pkgDir: packageDir(dir), ...tools } : null;
}

// Los programas (.exe) de una carpeta y sus subcarpetas, sin seguir enlaces.
function exesIn(dir, depth = 14, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    if (out.length >= 200) break;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (depth > 0) exesIn(full, depth - 1, out); } else if (entry.isFile() && /\.exe$/i.test(entry.name)) out.push(full);
  }
  return out;
}

// ¿Se pueden cambiar ahora los programas de ese paquete? Se intenta abrir cada uno para escribir, sin
// escribir nada. Windows no lo deja con un programa en marcha (EBUSY): 'in-use', alguien lo está
// usando y basta con esperar. Si lo que falta es permiso (EPERM, EACCES: instalado para todo el
// equipo, o de solo lectura): 'denied', y esperar no lo arregla. Si se puede: false.
function inUse(pkgDir) {
  let denied = false;
  for (const file of exesIn(pkgDir)) {
    let fd;
    try { fd = fs.openSync(file, 'r+'); } catch (err) {
      if (err && err.code === 'EBUSY') return 'in-use';
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) denied = true;
      continue; // (o ha desaparecido mientras se miraba)
    }
    fs.closeSync(fd);
  }
  return denied ? 'denied' : false;
}

const tail = (text, max = 400) => String(text || '').replace(/\s+/g, ' ').trim().slice(-max);

// Corta un proceso con todo lo que haya lanzado.
function killTree(child) {
  try {
    if (process.platform === 'win32' && child.pid) cp.execFile(TASKKILL, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    else child.kill();
  } catch { /* ya había salido */ }
}

// Del entorno solo se quita lo que cambiaría dónde instala o lo dejaría en un ensayo (lo pone un
// «npm start»). El registro, el proxy y los certificados del usuario o de su empresa
// (NPM_CONFIG_REGISTRY, NPM_CONFIG_USERCONFIG…) se respetan: de ahí tiene que salir Codex.
const NOT_FOR_NPM = /^npm_config_(prefix|global|global_prefix|local_prefix|location|dry_run)$/i;

// Lanza npm (su npm-cli.js con ese node, sin cmd.exe) en una carpeta neutra. { ok, text, timedOut }.
// Si se pasa de tiempo se corta, y si no se cierra se insiste; pero no se da por terminado hasta
// que se cierra de verdad: mientras siga vivo puede estar escribiendo.
function runNpm({ at, args, timeout, cwd, env = process.env, kill = killTree, grace = GRACE, onChild = () => {} }) {
  return new Promise((resolve) => {
    if (!at || !isFile(at.node) || !isFile(at.npmCli)) { resolve({ ok: false, text: 'no se encuentra npm', timedOut: false }); return; }
    let child;
    try {
      fs.mkdirSync(cwd, { recursive: true });
      const clean = Object.fromEntries(Object.entries(env).filter(([name]) => !NOT_FOR_NPM.test(name)));
      child = cp.spawn(at.node, [at.npmCli, ...args], { cwd, env: clean, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      onChild(child);
    } catch (err) { resolve({ ok: false, text: String(err && err.message), timedOut: false }); return; }
    let text = '';
    let done = false;
    let timedOut = false;
    let again = null;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(again);
      resolve({ ok: ok && !timedOut, text, timedOut });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill(child);
      again = setTimeout(() => { try { child.kill(); } catch { /* ya había salido */ } }, grace);
    }, timeout);
    const add = (chunk) => { text = (text + chunk).slice(-64 * 1024); };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    // Un error con el proceso vivo (Node no pudo cortarlo) no es que haya terminado: se espera a que se cierre.
    child.on('error', (err) => { add(String(err && err.message)); if (child.pid === undefined) finish(false); });
    child.on('close', (code) => finish(code === 0));
  });
}

// La versión que contesta el Codex de esa carpeta («codex-cli 0.177.1» → '0.177.1'; también una de
// pruebas, «0.178.0-alpha.3»), o null si no arranca. Se lanza ese y no otro: su codex.js con su node, sin intérprete y sin buscar en el PATH
// (tras una instalación a medias, «el Codex que haya» podría ser otro).
function answers({ at, timeout = 30000, onChild = () => {} }) {
  return new Promise((resolve) => {
    const script = at && typeof at.pkgDir === 'string' ? path.join(at.pkgDir, 'bin', 'codex.js') : null;
    if (!script || !isFile(at.node) || !isFile(script)) { resolve(null); return; }
    try {
      onChild(cp.execFile(at.node, [script, '--version'], { encoding: 'utf8', windowsHide: true, timeout, cwd: path.dirname(at.node) }, (error, stdout) => {
        const said = error ? null : /(?:^|\s)(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\s*$/m.exec(String(stdout || ''));
        resolve(said ? said[1] : null);
      }));
    } catch { resolve(null); }
  });
}

// gate: codex-gate.js · where(): locate() de ahora · npm(at, args, timeout): runNpm · inUse(pkgDir) ·
// runs(at): la versión que contesta el Codex de esa carpeta (o null si no arranca) · onDisk(at): la
// que dice su package.json · shim(at): ¿está su codex.cmd? · platform(at): platformOf · tools(dir):
// kitFor · journal: { get, set } de la nota de «instalando» ({ dir, from, to, tries }, o null; set
// devuelve false si no ha quedado guardada) · enabled(): ¿se actualiza? (las pruebas automáticas,
// no) · done({ from, to } | { broken, from, to }): Codex ha cambiado, con el cerrojo ya suelto ·
// log: al registro de la app.
function createCodexUpdate({
  gate, where, npm, inUse: used = inUse, runs, onDisk = (at) => packageVersion(at.dir),
  shim = (at) => isFile(path.join(at.dir, 'codex.cmd')), platform = (at) => platformOf(at.pkgDir), tools = () => null,
  journal = { get: () => null, set: () => true }, enabled = () => true, log = () => {}, done = () => {},
  timers = { set: setTimeout, clear: clearTimeout },
}) {
  let flight = null; // la comprobación en marcha
  let retry = null; // el reloj de «más tarde»
  let forget = null; // cómo dejar de esperar a que Codex quede libre
  let warmed = null; // la versión ya descargada
  let said = ''; // lo último dicho en el registro: lo mismo no se repite cada vez
  const fails = { version: null, count: 0 };
  let state = { status: 'idle', version: null, to: null };

  const say = (text) => { if (text !== said) { said = text; log(text); } };
  const versionOn = () => { const at = where(); return at.skip ? null : at.version; };
  // Apunta (o borra) la nota de «instalando». ¿Ha quedado guardada?
  const note = (value) => { try { return journal.set(value) !== false; } catch { return false; } };

  function later(ms) {
    if (retry) timers.clear(retry);
    retry = timers.set(() => { retry = null; check(); }, ms);
    if (retry && retry.unref) retry.unref();
  }

  // Con el cerrojo echado: instala `version` y dice si ha quedado esa, con su lanzador y arrancando.
  // Con el programa de Windows aunque el usuario tenga dicho a npm que no instale lo opcional (sin
  // él, Codex no arranca), y con codex.cmd aunque tenga «bin-links=false» (npm lo quitaría sin crearlo). how: '--offline' (solo lo ya bajado) o '--prefer-offline' (y, si falta
  // algo, la red).
  async function install(at, version, how) {
    const result = await npm(at, ['install', '-g', `${PACKAGE}@${version}`, '--prefix', at.dir, '--ignore-scripts', '--include=optional', '--bin-links=true', '--no-audit', '--no-fund', how, '--loglevel=error'], INSTALL_TIMEOUT);
    const disk = onDisk(at);
    const answer = await runs(at);
    const whole = Boolean(disk) && disk === answer && Boolean(shim(at)); // lo que hay arranca, y con su lanzador
    return { ok: whole && disk === version, whole, disk, said: tail(result.text) || (result.timedOut ? 'ha tardado demasiado' : '') };
  }

  // El cambio entero, con el cerrojo echado. works: en una reparación, cómo mirar si Codex ya
  // funciona (y entonces no hay nada que reparar) · tries: las veces que se ha intentado reparar.
  async function swap(at, latest, { works = null, tries = 0 } = {}) {
    if (works) {
      if (await works()) return { status: 'healed' };
    } else {
      // Mientras se bajaba puede haber cambiado: otra versión, otro sitio, o ya no está.
      const now = where();
      if (now.skip || now.version !== at.version || !same(now.dir, at.dir)) return { status: 'changed' };
    }
    const taken = used(at.pkgDir);
    if (taken) return { status: taken === 'denied' ? 'denied' : 'in-use' };
    // Por si la app se cierra ahora. Sin poder apuntarlo, no se toca nada.
    if (!note({ dir: at.dir, from: at.version, to: latest, tries })) return { status: 'unsaved' };
    state = { status: 'updating', version: at.version, to: latest };
    // Lo nuevo ya está bajado: se instala sin red. Reparando puede faltar algo: entonces, con ella.
    const result = await attempt(at, latest, works ? '--prefer-offline' : '--offline');
    if (result.status !== 'broken') note(null); // roto, la nota se queda: se repara la próxima vez
    return result;
  }
  async function attempt(at, latest, how) {
    const first = await install(at, latest, how);
    if (first.ok) return { status: 'updated' };
    // No ha cambiado nada y lo de antes arranca: se sigue con ello. Si npm no pudo porque alguien
    // abrió el programa justo entonces, no es un fallo: se deja para luego.
    if (first.whole && first.disk === at.version) {
      return { status: /EBUSY|resource busy or locked/i.test(first.said) ? 'in-use' : 'failed', why: first.said };
    }
    log(`Codex: la instalación de la ${latest} no ha quedado bien (${first.said || 'sin explicación'}); se reinstala`);
    if ((await install(at, latest, '--prefer-offline')).ok) return { status: 'updated' };
    const back = await install(at, at.version, '--prefer-offline');
    return back.ok ? { status: 'failed', why: first.said, restored: true } : { status: 'broken', why: back.said || first.said };
  }

  // Cambia Codex (si nadie lo usa) y cuenta cómo ha quedado.
  async function change(at, latest, repair = null) {
    const turn = await gate.exclusive(() => swap(at, latest, repair || {}));
    state = { status: 'idle', version: versionOn(), to: null };
    if (!turn.ran) return waitIdle(latest);
    const { status, why, restored } = turn.result;
    if (status === 'healed') { // npm terminó por su cuenta mientras tanto
      note(null);
      return { status };
    }
    if (status === 'unsaved') {
      say('Codex no se actualiza solo: no se pueden guardar los datos de ClaudHome, y sin apuntar que se está instalando no se toca');
      return { status };
    }
    if (status === 'changed') {
      say(`Codex: ha cambiado mientras se bajaba la versión ${latest}; se mirará otra vez la próxima vez`);
      return { status };
    }
    if (status === 'in-use') {
      say(`Codex: hay una versión nueva (${latest}), pero otro programa lo está usando; se instalará más tarde`);
      later(RETRY);
      return { status };
    }
    if (status === 'denied') {
      say(`Codex no se actualiza solo: hay una versión nueva (${latest}), pero no se puede escribir en su carpeta (${at.pkgDir}). Se actualiza a mano: npm install -g ${PACKAGE}`);
      return { status };
    }
    if (status === 'updated') {
      fails.count = 0;
      said = '';
      log(`Codex actualizado: de la ${at.version} a la ${latest}`);
      done({ from: at.version, to: latest });
      return { status, from: at.version, to: latest };
    }
    fails.count = fails.version === latest ? fails.count + 1 : 1;
    fails.version = latest;
    if (status === 'broken') {
      fails.count = MAX_FAILS;
      log(`ERROR: Codex ha quedado sin instalar al actualizarlo de la ${at.version} a la ${latest} (${why || 'sin explicación'}). Para arreglarlo: npm install -g ${PACKAGE}`);
      done({ broken: true, from: at.version, to: latest });
      return { status };
    }
    log(`ERROR: no se ha podido actualizar Codex a la ${latest}${restored ? ` y se ha vuelto a la ${at.version}` : ''}: ${why || 'npm no ha dicho por qué'}`);
    return { status };
  }

  // La nota de una instalación que no llegó a terminar (la app se cerró o el equipo se apagó en ese
  // momento) o que quedó rota, si la hay y tiene sentido: { dir, from, to, tries }.
  function leftover() {
    let m = null;
    try { m = journal.get(); } catch { /* sin nota */ }
    if (m === null || m === undefined) return null;
    if (typeof m !== 'object' || typeof m.dir !== 'string' || !STABLE.test(m.from) || !STABLE.test(m.to)) { note(null); return null; }
    return { dir: m.dir, from: m.from, to: m.to, tries: Number.isInteger(m.tries) && m.tries > 0 ? m.tries : 0 };
  }
  // Lo que se hace con ella. Si en esa carpeta hay un Codex que arranca (npm terminó por su cuenta,
  // o el usuario ha puesto el que quería, aunque sea otra versión), nada: no se le pisa. Si no, se
  // repara, un par de veces como mucho. Devuelve cómo ha quedado, o null si se puede seguir con la
  // comprobación de siempre.
  async function recover(m) {
    const kit = tools(m.dir);
    const sorry = `Para arreglarlo: npm install -g ${PACKAGE}`;
    if (!kit) {
      note(null);
      log(`ERROR: Codex quedó a medio instalar (de la ${m.from} a la ${m.to}) y no se puede reparar solo. ${sorry}`);
      return null;
    }
    const works = async () => { const disk = onDisk(kit); return disk && shim(kit) && (await runs(kit)) === disk ? disk : null; };
    const now = await works();
    if (now) {
      note(null);
      if (now === m.to) {
        log(`Codex actualizado: de la ${m.from} a la ${m.to} (terminó de instalarse con ClaudHome cerrado)`);
        done({ from: m.from, to: m.to });
      }
      return null;
    }
    if (m.tries >= MAX_REPAIRS) {
      note(null);
      log(`ERROR: Codex sigue sin instalar tras intentar repararlo ${m.tries} veces (de la ${m.from} a la ${m.to}). ${sorry}`);
      return null;
    }
    log(`Codex: su instalación quedó a medias (de la ${m.from} a la ${m.to}); se repara`);
    return change({ ...kit, version: m.from }, m.to, { works, tries: m.tries + 1 });
  }

  async function once() {
    const pending = leftover();
    if (pending) {
      const result = await recover(pending);
      if (result) return result;
    }
    const at = where();
    if (at.skip) {
      say(`Codex no se actualiza solo: ${at.skip}`);
      return { status: 'skipped', why: at.skip };
    }
    state = { ...state, version: at.version };
    const mine = platform(at);
    if (!mine) {
      const why = 'no se reconoce su programa de Windows';
      say(`Codex no se actualiza solo: ${why}`);
      return { status: 'skipped', why };
    }
    const seen = await npm(at, ['view', `${PACKAGE}@latest`, 'version'], VIEW_TIMEOUT);
    const latest = seen.ok ? String(seen.text).trim().replace(/^"(.*)"$/, '$1') : '';
    if (!STABLE.test(latest)) {
      say(`Codex: no se ha podido saber cuál es su última versión (${seen.ok ? 'npm ha contestado otra cosa' : tail(seen.text, 160) || 'npm no contesta'})`);
      return { status: 'unknown' };
    }
    if (!newer(latest, at.version)) {
      say(`Codex está al día (versión ${at.version})`);
      return { status: 'current', version: at.version };
    }
    if (fails.version === latest && fails.count >= MAX_FAILS) return { status: 'failed' };
    // La descarga, antes y sin cerrojo (también si Codex está trabajando): el paquete nuevo y su
    // programa de Windows, el que diga esa versión para este equipo. Sin los dos en el equipo no se
    // toca nada.
    if (warmed !== latest) {
      const listed = await npm(at, ['view', `${PACKAGE}@${latest}`, 'optionalDependencies', '--json'], VIEW_TIMEOUT);
      let theirs = null;
      try { theirs = listed.ok ? specOf(JSON.parse(listed.text)[mine.key]) : null; } catch { /* no es lo esperado */ }
      if (!theirs) {
        say(`Codex: la versión ${latest} no dice cuál es su programa de Windows para este equipo; no se instala`);
        return { status: 'unknown' };
      }
      const got = await npm(at, ['cache', 'add', `${PACKAGE}@${latest}`, theirs], WARM_TIMEOUT);
      if (!got.ok) {
        say(`Codex: no se ha podido descargar la versión ${latest} (${tail(got.text, 160) || 'npm no contesta'}); se intentará la próxima vez`);
        return { status: 'unknown' };
      }
      // Y la de ahora, por si hay que volver a ella sin red (lo ya bajado no se pide otra vez). Si
      // no se puede (ya no está publicada), se sigue: volver atrás necesitaría internet.
      const kept = await npm(at, ['cache', 'add', `${PACKAGE}@${at.version}`, mine.spec, '--prefer-offline'], WARM_TIMEOUT);
      if (!kept.ok) log(`Codex: no se ha podido guardar en el equipo la versión de ahora (${at.version}); si hubiera que volver a ella haría falta internet`);
      warmed = latest;
    }
    return change(at, latest);
  }

  // Codex está trabajando para la app: se instalará en cuanto quede libre.
  function waitIdle(latest) {
    say(`Codex: hay una versión nueva (${latest}); se instalará cuando termine lo que está haciendo`);
    if (forget) forget();
    forget = gate.onIdle(() => { forget = null; later(SOON); });
    if (gate.drain) gate.drain(); // el Codex que se queda abierto sin trabajar (codex-api.js) se cierra ya
    return { status: 'busy' };
  }

  // Mira si hay versión nueva y, si se puede, la instala. Nunca falla: dice cómo ha quedado.
  function check() {
    if (!enabled()) return Promise.resolve({ status: 'off' });
    if (!flight) {
      flight = once()
        .catch((err) => { log(`ERROR al actualizar Codex: ${(err && err.message) || err}`); return { status: 'failed' }; })
        .finally(() => { flight = null; });
    }
    return flight;
  }

  function start() {
    if (enabled()) check();
  }
  function stop() {
    if (retry) timers.clear(retry);
    retry = null;
    if (forget) forget();
    forget = null;
  }

  return { check, start, stop, info: () => ({ ...state, version: state.version || versionOn() }) };
}

// ¿Se actualiza Codex? En la app instalada, salvo que se apague con CLAUDES_NO_CODEX_UPDATE; desde el
// código (las pruebas, que no tocan el Codex del equipo), solo si se pide con CLAUDES_CODEX_UPDATE=1.
const updateEnabled = (app, env = process.env) => (app.isPackaged ? !env.CLAUDES_NO_CODEX_UPDATE : env.CLAUDES_CODEX_UPDATE === '1');

// El de la app: con el Codex que usa, su npm y una carpeta neutra. Al cambiar Codex se vuelve a
// preguntar lo que se sabe de él y qué modelos ofrece; y cada 6 horas se mira todo otra vez.
// app: Electron · codex: codex.js · codexState: codex-state.js · store: los datos de la app (la nota
// de «instalando» va al disco en el acto) · models(): models.js (se crea después).
function appCodexUpdate({ app, codex, codexState, store, models, enabled, log, gate = appGate, every = EVERY, ...rest }) {
  const update = createCodexUpdate({
    gate, enabled, log,
    where: () => locate({ exe: codex.findCodex(), onPath: programs.onPath }),
    npm: (at, args, timeout) => runNpm({ at, args, timeout, cwd: path.join(app.getPath('temp'), 'Claudes-codex-npm') }),
    runs: (at) => answers({ at, onChild: gate.track }),
    tools: (dir) => kitFor(dir, programs),
    journal: {
      get: () => store.get('codexUpdating', null),
      set: (value) => { store.set('codexUpdating', value); return store.flush ? store.flush() !== false : true; },
    },
    done: (what) => {
      codexState.updated(what); // se le dice al usuario, una vez
      Promise.resolve(codexState.refresh()).catch(() => { /* se reintentará al consultar el estado */ });
      if (!what.broken) models().refresh({ claude: false });
    },
    ...rest,
  });
  let timer = null;
  return {
    ...update,
    start() {
      update.start();
      if (timer) return;
      // Al actualizarse ya se preguntan los modelos (done); si no, se preguntan aquí.
      timer = setInterval(() => { update.check().then((result) => { if (result.status !== 'updated') models().refresh(); }); }, every);
      if (timer.unref) timer.unref();
    },
    stop() {
      clearInterval(timer);
      timer = null;
      update.stop();
    },
  };
}

module.exports = {
  createCodexUpdate, appCodexUpdate, updateEnabled, locate, kitFor, packageVersion, platformOf, inUse, newer, runNpm, answers,
  PACKAGE, STABLE, RETRY, SOON, INSTALL_TIMEOUT, MAX_FAILS, MAX_REPAIRS,
};
