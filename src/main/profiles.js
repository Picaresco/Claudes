// Perfiles de Claude Code: una cuenta por perfil, como documenta Anthropic («Log in with multiple
// accounts»: cada cuenta con su carpeta de configuración, CLAUDE_CONFIG_DIR). Al pulsar «Claude» en
// la barra se elige con qué cuenta trabajan las sesiones.
//
// ClaudHome nunca lee, copia ni guarda las claves de inicio de sesión: Anthropic no lo permite
// («developers may not collect, store, or intermediate Claude.ai credentials or session tokens»).
// El inicio de sesión lo hace Claude Code (`claude auth login`) en la página de Anthropic, y de cada
// perfil solo se sabe lo que dice `claude auth status` (correo, plan).
//
// Una conversación empezada con una cuenta no se sigue con otra (Claude Code lo pregunta al
// retomarla; cuándo, en sessions.js): al cambiar, la interfaz pregunta si empezar conversaciones nuevas
// o seguir con una copia (ui/account-switch.js). Para saber si va a preguntar se compara el
// identificador de la cuenta de cada perfil (accountOf: está en su .claude.json, con el correo y el
// plan; no es una clave) con el que Claude Code apunta en la conversación. Lo demás del contexto sigue
// igual al cambiar de cuenta:
//   - comparten (uniones a las carpetas del perfil principal) las conversaciones, los planes, las
//     tareas, el historial de cambios, las habilidades, los plugins, las reglas y lo que usan las
//     sesiones para hablar entre ellas (SHARED); y el CLAUDE.md del usuario es el mismo archivo;
//   - se copian del principal sus ajustes (settings.json) y, de su .claude.json, solo los servidores
//     MCP, lo aprobado de cada proyecto y lo de la bienvenida (SEEDED). Se copia al crear el perfil, al
//     arrancar ClaudHome y al cambiar a él: entonces no hay ninguna sesión de ese perfil que escriba
//     a la vez. Lo del perfil (su cuenta) se conserva.
// El principal es la carpeta de siempre (~/.claude, o CLAUDE_CONFIG_DIR si el usuario la tiene).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { configDir } = require('./claude-config');
const fsTree = require('./fs-tree');
const { command } = require('./haiku');

const PRINCIPAL = 'principal';
// rules: las reglas del usuario. Desde la 2.1.347, con CLAUDE_CONFIG_DIR Claude Code solo lee las de
// la carpeta de la cuenta (y su CLAUDE.md: ver instructions en prepare).
const SHARED = ['projects', 'file-history', 'plans', 'tasks', 'todos', 'skills', 'plugins', 'dev-mods', 'chrome', 'sessions', 'session-env', 'paste-cache', 'downloads', 'rules'];
// La variable con la que quien lanza Claude Code le dice dónde está la base de su memoria (dentro,
// projects\<proyecto>\memory). No está en su documentación: si un día deja de valer, vuelve a preguntar
// al guardar la memoria y no se pierde nada.
const MEMORY_BASE = 'CLAUDE_CODE_REMOTE_MEMORY_DIR';
// De .claude.json, lo que se copia al perfil (nada de la cuenta ni claves).
const SEEDED_TOP = ['hasCompletedOnboarding', 'lastOnboardingVersion', 'theme', 'editorMode', 'autoUpdates', 'mcpServers'];
const SEEDED_PROJECT = ['hasTrustDialogAccepted', 'hasCompletedProjectOnboarding', 'allowedTools', 'mcpServers', 'enabledMcpjsonServers', 'disabledMcpjsonServers', 'enableAllProjectMcpServers'];
const LOGIN_MS = 15 * 60 * 1000;
const STATUS_MS = 20 * 1000;
// El correo que se rellena en la página de inicio de sesión: sin espacios ni comillas dobles, que
// partirían la línea de órdenes de Claude Code.
const EMAIL = /^[\w.+'-]+@[\w-]+(\.[\w-]+)+$/;

// El inicio de sesión en una ventana de consola propia y visible: Start-Process la abre como un doble
// clic (un claude.cmd también se cierra al terminar) y espera a que termine. Lanzado sin consola,
// Claude Code se queda esperando sin abrir el navegador (0.42.0). La ruta y los argumentos van en
// variables de entorno: ni PowerShell ni cmd los leen como órdenes (%, &, comillas…).
// Se espera a Claude Code y no a lo que abra: -Wait esperaría también al navegador, que es su hijo.
const LOGIN_SCRIPT = '$p = Start-Process -FilePath $env:CLAUDHOME_LOGIN_EXE -ArgumentList (ConvertFrom-Json $env:CLAUDHOME_LOGIN_ARGS) -PassThru; $p.WaitForExit(); exit $p.ExitCode';
function loginCommand(exe, args, system = process.env.SystemRoot || 'C:\\Windows') {
  return {
    file: path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', LOGIN_SCRIPT],
    env: { CLAUDHOME_LOGIN_EXE: exe, CLAUDHOME_LOGIN_ARGS: JSON.stringify(args) },
  };
}

// La página de inicio de sesión se abre en una ventana InPrivate de Edge (viene con Windows): el
// navegador de siempre ya tiene abierta la cuenta principal en claude.ai y autoriza con ella sin
// preguntar (pasó en la prueba real). Claude Code abre el enlace con lo que diga BROWSER, pasándolo
// entre comillas como %1. Sin Edge, el navegador de siempre.
const PRIVATE_BROWSER = [
  '@echo off',
  'rem ClaudHome: abre el inicio de sesion de Claude en una ventana privada, sin la cuenta que ya tenga abierta el navegador.',
  'set "EDGE=%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe"',
  'if not exist "%EDGE%" set "EDGE=%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe"',
  'if exist "%EDGE%" (start "" "%EDGE%" --inprivate %1) else (start "" %1)',
  '',
].join('\r\n');

// ¿Está Edge donde lo busca abrir-en-privado.cmd?
const hasEdge = () => [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean)
  .some((dir) => fs.existsSync(path.join(dir, 'Microsoft', 'Edge', 'Application', 'msedge.exe')));

const BOM = new RegExp(`^${String.fromCharCode(0xfeff)}`);
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(BOM, '')); } catch { return null; } };
function writeJson(file, data) {
  const tmp = `${file}.claudhome-${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(tmp, file);
}
// .claude.json de una carpeta de configuración: con CLAUDE_CONFIG_DIR va dentro; sin ella, en ~.
const globalFile = (dir, principal = false) => (principal && !process.env.CLAUDE_CONFIG_DIR ? path.join(os.homedir(), '.claude.json') : path.join(dir, '.claude.json'));

// Lo que se copia de un .claude.json a otro, sin tocar lo demás del destino.
function seedConfig(from, into) {
  const out = { ...(into || {}) };
  for (const key of SEEDED_TOP) if (from && from[key] !== undefined) out[key] = from[key];
  // Los servidores MCP son del equipo, no de la cuenta: se suman (los del principal mandan), y uno
  // añadido estando en el perfil no se pierde al volver a copiar.
  if (from && from.mcpServers && typeof from.mcpServers === 'object') out.mcpServers = { ...((into && into.mcpServers) || {}), ...from.mcpServers };
  if (from && from.projects && typeof from.projects === 'object') {
    const projects = { ...(out.projects || {}) };
    for (const [dir, p] of Object.entries(from.projects)) {
      if (!p || typeof p !== 'object') continue;
      const mine = { ...(projects[dir] || {}) };
      for (const key of SEEDED_PROJECT) if (p[key] !== undefined) mine[key] = p[key];
      projects[dir] = mine;
    }
    out.projects = projects;
  }
  return out;
}

// ¿Es una unión (o enlace) a esa carpeta?
function linksTo(link, target) {
  try {
    if (!fs.lstatSync(link).isSymbolicLink()) return false;
    return path.resolve(fs.readlinkSync(link)).toLowerCase() === path.resolve(target).toLowerCase();
  } catch { return false; }
}

// La huella del CLAUDE.md que se compartió por última vez con cada perfil (carpeta → sha256), en
// state.json: no guarda el texto, solo sirve para saber si la cuenta lo ha cambiado.
const SHARED_MARKS = 'claudeMdShared';
const digest = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// ¿Son el mismo archivo del disco (un enlace duro del otro)?
function sameFile(a, b) {
  try {
    const x = fs.statSync(a, { bigint: true });
    const y = fs.statSync(b, { bigint: true });
    return x.dev === y.dev && x.ino === y.ino;
  } catch { return false; }
}

// ¿Llevan las dos rutas a la misma carpeta del disco? Más estricto que linksTo: no vale una unión rota
// ni una que por el nombre parezca la misma y sea otra.
function sameFolder(a, b) {
  try { return fs.realpathSync.native(a) === fs.realpathSync.native(b); } catch { return false; }
}

// store: store.js · findClaude() · env(): entorno base de los procesos (childEnv) · root: carpeta de
// los perfiles añadidos · run(file, args, opts) → { code, stdout } (para las pruebas) · open(file, args,
// opts) → proceso (la ventana del inicio de sesión; para las pruebas) · onLogin({ attempt, id, until }): se
// ha abierto el inicio de sesión de ese intento y se cancela solo a esa hora (el asistente lo cuenta).
function createProfiles({ store, log = () => {}, findClaude, env = () => ({ ...process.env }), root = path.join(os.homedir(), '.claude-cuentas'), run = null, open = null, onLogin = () => {} }) {
  const principalDir = () => configDir();
  const saved = () => store.get('claudeProfiles', []) || []; // [{ id, dir, email, plan, org }]
  const save = (list) => store.set('claudeProfiles', list);
  const principalInfo = () => store.get('claudePrincipal', null) || {}; // { email, plan, org }
  let activeId = store.get('claudeProfile', PRINCIPAL);
  // El inicio de sesión en marcha (uno a la vez): { key (el del asistente), id, cancelled, kill }. Se
  // reserva antes de crear el perfil: un doble clic no crea dos, y cancelar un intento no toca otro.
  let attempt = null;
  const BUSY = 'Ya hay un inicio de sesión en marcha: termínalo o cancélalo antes.';
  const edits = new Map(); // perfil → veces que ha cambiado su sesión (refresh no pisa lo más nuevo)
  if (activeId !== PRINCIPAL && !saved().some((p) => p.id === activeId)) activeId = PRINCIPAL;

  const find = (id) => saved().find((p) => p.id === id) || null;
  const dirOf = (id) => (id === PRINCIPAL ? principalDir() : (find(id) || {}).dir || null);

  // El entorno de un proceso de Claude Code con ese perfil.
  // La memoria de cada proyecto está en projects, que en el perfil es una unión a la de la principal.
  // Claude Code deja escribir sin preguntar en su carpeta de memoria, pero no si el archivo está en
  // realidad en otra: por la unión pregunta en cada nota, sin opción de no volver a preguntar (visto en
  // real con la 2.1.345; una regla de permiso tampoco lo evita). Con MEMORY_BASE se le dice la carpeta de
  // la principal: la misma memoria, por su ruta de verdad. Solo si projects está unida de verdad (un
  // perfil con su propia carpeta tiene su memoria en su sitio) y si el usuario no ha dicho ya otra
  // (basta con que la variable esté, escrita con las mayúsculas que sea: en Windows es la misma, y dos
  // con distinta caja llegarían repetidas al proceso).
  function envFor(id = activeId) {
    if (id === PRINCIPAL) return {};
    const dir = dirOf(id);
    if (!dir) return {};
    const main = path.resolve(principalDir());
    const said = Object.keys(env()).some((name) => name.toUpperCase() === MEMORY_BASE);
    const shared = !said && sameFolder(path.join(dir, 'projects'), path.join(main, 'projects'));
    return { CLAUDE_CONFIG_DIR: dir, ...(shared ? { [MEMORY_BASE]: main } : {}) };
  }

  // ¿Sigue estando esa cuenta?
  const has = (id) => id === PRINCIPAL || Boolean(typeof id === 'string' && find(id));
  // El de la cuenta con la que trabajaba una pestaña (lo que se pregunta por ella va con esa cuenta
  // aunque esté en uso otra). Sin decir cuál, la que está en uso. Si esa cuenta ya se quitó, null: no
  // se pregunta (envFor de una que no está daría el entorno de la principal).
  const envOf = (id) => (id === undefined || id === null ? envFor(activeId) : has(id) ? envFor(id) : null);

  // Deja la carpeta de un perfil lista: uniones a lo compartido y copia de ajustes y configuración.
  function prepare(dir) {
    const main = principalDir();
    // Un registro que apuntara a la carpeta del principal: se cambiarían sus carpetas por uniones a sí mismas.
    if (sameFolder(dir, main)) { log(`perfil en ${dir}: es la carpeta de la cuenta principal; no se prepara`); return; }
    fs.mkdirSync(dir, { recursive: true });
    for (const name of SHARED) {
      const target = path.join(main, name);
      const link = path.join(dir, name);
      if (linksTo(link, target)) continue;
      fs.mkdirSync(target, { recursive: true });
      if (fs.existsSync(link)) {
        // Una carpeta propia vacía (la crea Claude Code) se cambia por la unión; con algo dentro, no se toca.
        try { if (fs.lstatSync(link).isDirectory() && !fs.readdirSync(link).length) fs.rmdirSync(link); else continue; } catch { continue; }
      }
      fs.symlinkSync(target, link, 'junction');
    }
    // El historial de lo escrito (flecha arriba): el mismo archivo, si se puede.
    const history = path.join(main, 'history.jsonl');
    const mine = path.join(dir, 'history.jsonl');
    if (fs.existsSync(history) && !fs.existsSync(mine)) { try { fs.linkSync(history, mine); } catch { /* otro disco: cada uno el suyo */ } }
    instructions(main, dir);
    const settings = path.join(main, 'settings.json');
    if (fs.existsSync(settings)) fs.copyFileSync(settings, path.join(dir, 'settings.json'));
    const from = readJson(globalFile(main, true));
    const into = path.join(dir, '.claude.json');
    if (from) writeJson(into, seedConfig(from, readJson(into)));
  }

  // Las instrucciones del usuario (CLAUDE.md del principal): desde la 2.1.347, con CLAUDE_CONFIG_DIR
  // Claude Code no lee las de ~/.claude, solo el CLAUDE.md de la carpeta de la cuenta. Lo que propone su
  // registro de cambios (un CLAUDE.md con «@~/.claude/CLAUDE.md») no carga nada: probado con la 2.1.352
  // (con ~, con ruta relativa y con ruta completa, la sesión no veía lo importado; escrito en el CLAUDE.md
  // de la cuenta, sí). Por eso es el mismo archivo (enlace duro, como history.jsonl): lo que se cambie en
  // uno se ve en el otro. Si un editor guarda escribiendo otro archivo, el enlace se rompe: se vuelve a
  // unir si la cuenta tiene lo mismo que el principal o lo que se compartió la última vez (su huella, en
  // SHARED_MARKS); si la cuenta ha cambiado lo suyo, no se toca. El enlace nuevo se prepara aparte y
  // sustituye al de antes de una vez: si no se puede, la cuenta se queda como estaba.
  function instructions(main, dir) {
    let global;
    try { global = fs.realpathSync.native(path.join(main, 'CLAUDE.md')); } catch { return; } // sin instrucciones
    const mine = path.join(dir, 'CLAUDE.md');
    const key = path.resolve(dir).toLowerCase();
    const marks = store.get(SHARED_MARKS, {}) || {};
    const remember = () => {
      const now = digest(fs.readFileSync(global));
      if (marks[key] !== now) store.set(SHARED_MARKS, { ...(store.get(SHARED_MARKS, {}) || {}), [key]: now });
    };
    const tmp = path.join(dir, `.CLAUDE.md.claudhome-${process.pid}.tmp`);
    try {
      if (sameFile(global, mine)) { remember(); return; }
      if (fs.existsSync(mine)) {
        const own = fs.readFileSync(mine);
        if (!own.equals(fs.readFileSync(global)) && digest(own) !== marks[key]) {
          log(`perfil ${path.basename(dir)}: tiene su propio CLAUDE.md; no se cambia por el de la cuenta principal`);
          return;
        }
      }
      try { fs.unlinkSync(tmp); } catch { /* no había */ }
      fs.linkSync(global, tmp);
      fs.renameSync(tmp, mine);
      remember();
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch { /* no había */ }
      log(`perfil ${path.basename(dir)}: no se han podido enlazar las instrucciones del usuario (${err.message})`);
    }
  }

  // Una orden de Claude Code con el entorno de ese perfil (o de esa carpeta, si se da). → { code, stdout }
  function exec(exe, args, id, dir = null) {
    // Como claudeCommand: nunca desde la carpeta de un proyecto ni buscando programas en ella.
    const opts = { env: { ...env(), NoDefaultCurrentDirectoryInExePath: '1', ...(dir ? { CLAUDE_CONFIG_DIR: dir } : envFor(id)) }, cwd: os.homedir(), timeout: STATUS_MS, windowsHide: true };
    if (run) return run(exe, args, opts);
    const cmd = command(exe, args);
    return new Promise((resolve) => {
      execFile(cmd.file, cmd.args, { ...opts, windowsVerbatimArguments: cmd.verbatim }, (err, stdout) => resolve({ code: err ? err.code || 1 : 0, stdout: String(stdout || '') }));
    });
  }

  // `claude auth status --json` con el entorno de ese perfil → { loggedIn, email, plan, org, method }.
  async function status(id, dir = null) {
    const exe = findClaude();
    if (!exe) return { loggedIn: false, error: 'no se encuentra claude' };
    const r = await exec(exe, ['auth', 'status', '--json'], id, dir);
    let j = null;
    try { j = JSON.parse(String(r.stdout || '').trim()); } catch { /* sin respuesta */ }
    if (!j || typeof j !== 'object') return { loggedIn: false, error: 'no contesta' };
    // subscriptionType es el plan (pro, max, ultra…); planTier solo distingue los Max (max_5x, max_20x) y
    // con Ultra también dice max_20x (prueba real: la tarjeta salía «Max 20x» con una cuenta Ultra).
    const sub = typeof j.subscriptionType === 'string' ? j.subscriptionType : null;
    const plan = (sub === 'max' || !sub ? j.planTier || sub : sub) || null;
    const email = typeof j.email === 'string' ? j.email : null;
    return { loggedIn: j.loggedIn === true, method: j.authMethod || null, email, plan, planLabel: planLabelOf(id, dir, email), org: j.orgName || null };
  }

  // El nombre del plan que enseña Anthropic («Ultra», «Max 5x»…): oauthAccount.planDisplayName, en el
  // .claude.json que guarda Claude Code (no son credenciales). Hace falta porque auth status da el nivel
  // de límites: con dos cuentas Ultra decía max_20x en las dos (prueba real del 2026-12-05).
  function planLabelOf(id, dir, email) {
    try {
      const file = globalFile(dir || dirOf(id), id === PRINCIPAL);
      const acc = (JSON.parse(fs.readFileSync(file, 'utf8')) || {}).oauthAccount || {};
      const label = typeof acc.planDisplayName === 'string' ? acc.planDisplayName.trim() : '';
      const same = !email || typeof acc.emailAddress !== 'string' || acc.emailAddress.toLowerCase() === email.toLowerCase();
      return label && same ? label.slice(0, 40) : null;
    } catch {
      return null;
    }
  }

  // El identificador de la cuenta con la sesión iniciada en ese perfil (oauthAccount.accountUuid del
  // .claude.json que guarda Claude Code: no es una credencial), o null. No se guarda ni va a la interfaz:
  // solo se compara con el dueño que Claude Code apunta en cada conversación (sessions.owner).
  function accountOf(id) {
    if (!has(id)) return null;
    const acc = (readJson(globalFile(dirOf(id), id === PRINCIPAL)) || {}).oauthAccount || {};
    return typeof acc.accountUuid === 'string' && acc.accountUuid ? acc.accountUuid : null;
  }

  // Lo que sabe ClaudHome de cada perfil, para la interfaz (nunca rutas de claves).
  // repeated: la misma cuenta (correo) que otra tarjeta con la sesión iniciada (twin; la principal va
  // primero). Pasaba si se añadía cuando aún no se sabía el correo de la principal.
  function list() {
    const p = principalInfo();
    const all = [
      { id: PRINCIPAL, principal: true, email: p.email || null, plan: p.plan || null, planLabel: p.planLabel || null, active: activeId === PRINCIPAL, loggedIn: p.loggedIn !== false },
      // El correo se recuerda aunque se cierre la sesión: si es así, loggedIn lo dice (los guardados
      // antes de la 0.44.1 sin ese dato, por el correo).
      ...saved().map((x) => ({ id: x.id, principal: false, email: x.email || null, plan: x.plan || null, planLabel: x.planLabel || null, active: activeId === x.id, loggedIn: typeof x.loggedIn === 'boolean' ? x.loggedIn && Boolean(x.email) : Boolean(x.email) })),
    ];
    // La que se queda es la primera con la sesión iniciada; las demás añadidas con ese correo (también
    // una con la sesión cerrada) sobran. La principal nunca: no se puede quitar.
    const keep = new Map();
    for (const acc of all) if (acc.email && acc.loggedIn && !keep.has(acc.email.toLowerCase())) keep.set(acc.email.toLowerCase(), acc);
    for (const acc of all) {
      const twin = acc.email && keep.get(acc.email.toLowerCase());
      if (acc.principal || !twin || twin === acc) continue;
      acc.repeated = true;
      acc.twin = twin.id;
    }
    return all;
  }

  // El correo de la principal al momento: al arrancar aún no se sabe, y puede haber cambiado de cuenta
  // fuera de ClaudHome. Si Claude Code no contesta, se queda lo último que se supo.
  async function principalNow() {
    const main = await status(PRINCIPAL);
    if (!main.error) store.set('claudePrincipal', { email: main.email, plan: main.plan, planLabel: main.planLabel, org: main.org, loggedIn: main.loggedIn });
  }

  // Al arrancar: el correo de cada perfil y los perfiles al día con el principal.
  async function refresh() {
    // Lo que se lea de un perfil que entra mientras tanto ya es viejo: no deshace ese inicio de sesión.
    const before = new Map(saved().map((p) => [p.id, edits.get(p.id) || 0]));
    await principalNow();
    const fresh = new Map();
    for (const p of saved()) {
      try { prepare(p.dir); } catch (err) { log(`perfil ${p.id}: no se ha podido preparar (${err.message})`); }
      const s = await status(p.id, p.dir);
      if (!s.error) fresh.set(p.id, { email: s.email || p.email || null, plan: s.plan || p.plan || null, planLabel: s.planLabel || p.planLabel || null, org: s.org || p.org || null, loggedIn: s.loggedIn });
    }
    // Sobre la lista de ahora: un perfil añadido o quitado mientras se miraba se queda como está.
    save(saved().map((p) => (fresh.has(p.id) && (edits.get(p.id) || 0) === before.get(p.id) ? { ...p, ...fresh.get(p.id) } : p)));
    return list();
  }

  // Un perfil nuevo y su inicio de sesión en la página de Anthropic (una ventana de Claude Code, por
  // si hay que pegar un código). email: para rellenarlo en la página. → { ok, reason, id, email }
  // key: el intento del asistente (para cancelarlo). Si no se puede preparar, sin id: se repite el alta.
  /** @param {{ email?: string | null, key?: string | null }} [options] */
  async function add({ email = null, key = null } = {}) {
    if (attempt) return { ok: false, busy: true, reason: BUSY };
    const mine = { key, id: null, cancelled: false, kill: null };
    attempt = mine;
    const ids = saved().map((p) => Number((/^cuenta-(\d+)$/.exec(p.id) || [])[1]) || 1);
    const id = `cuenta-${Math.max(1, ...ids) + 1}`;
    const dir = path.join(root, id);
    try { prepare(dir); } catch (err) { attempt = null; return { ok: false, reason: `No se ha podido preparar el perfil (${err.message}).` }; }
    save([...saved(), { id, dir, email: null, plan: null }]);
    log(`perfil ${id}: creado en ${dir}; inicio de sesión de Claude Code`);
    return login(id, { email, key, mine });
  }

  // Cancela el intento key (Esc o «Cancelar» en el asistente): se cierra la ventana de Claude Code y el
  // inicio de sesión acaba como siempre (si ya se había autorizado, la cuenta se queda). → si lo había.
  function cancelLogin(key) {
    if (!attempt || attempt.key !== key) return false;
    return cancelAll();
  }

  // El que haya, sea de quien sea: la interfaz se ha caído (ya no sabe cuál era) o se cierra la app.
  function cancelAll() {
    if (!attempt) return false;
    attempt.cancelled = true;
    if (attempt.kill) attempt.kill();
    log(`perfil ${attempt.id || '(nuevo)'}: inicio de sesión cancelado`);
    return true;
  }

  // Iniciar sesión en un perfil (otra vez, si caducó). → { ok, reason, id, email, cancelled }
  // mine: el intento ya reservado por add.
  /** @param {string} id @param {{ email?: string | null, key?: string | null, mine?: object | null }} [options] */
  async function login(id, { email = null, key = null, mine = null } = {}) {
    if (!mine && attempt) return { ok: false, busy: true, reason: BUSY, id };
    const own = mine || { key, id, cancelled: false, kill: null };
    own.id = id;
    attempt = own;
    try {
      return await loginNow(id, email, own);
    } finally {
      if (attempt === own) attempt = null;
    }
  }

  async function loginNow(id, email, own) {
    const p = find(id);
    const exe = findClaude();
    if (!p || !p.dir || !exe) return { ok: false, reason: p ? 'No se encuentra Claude Code.' : 'Ese perfil ya no está.', id };
    // Siempre con la carpeta del perfil: si faltara, Claude Code usaría la de la cuenta principal.
    const { dir } = p;
    // Para volver a entrar, la página viene con el correo que tenía (si no se pide otro).
    const fill = email || p.email || null;
    const args = ['auth', 'login', '--claudeai', ...(fill && EMAIL.test(fill) ? ['--email', fill] : [])];
    // Sin consola, Claude Code no abre el navegador ni puede pedir el código: va en una ventana propia.
    const browser = path.join(root, 'abrir-en-privado.cmd');
    let privateOk = false;
    try { fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(browser, PRIVATE_BROWSER); privateOk = true; } catch (err) { log(`perfiles: no se ha podido preparar la ventana privada (${err.message})`); }
    const opts = { env: { ...env(), NoDefaultCurrentDirectoryInExePath: '1', CLAUDE_CONFIG_DIR: dir, ...(privateOk ? { BROWSER: browser } : {}) }, cwd: os.homedir(), windowsHide: true, stdio: 'ignore' };
    const cmd = loginCommand(exe, args);
    const code = own.cancelled ? null : await new Promise((resolve) => {
      let child;
      try { child = open ? open(exe, args, opts) : spawn(cmd.file, cmd.args, { ...opts, env: { ...opts.env, ...cmd.env } }); } catch { resolve(null); return; }
      let ended = false;
      let late = null;
      const finish = (c) => { if (ended) return; ended = true; clearTimeout(timer); clearTimeout(late); own.kill = null; resolve(c); };
      // Se cierra la ventana (plazo o cancelación) y se espera a que acabe; si no avisa, a los 5 s.
      own.kill = () => {
        // También la ventana de Claude Code que abrió Start-Process, no solo el PowerShell que espera.
        if (!open && child.pid) spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
        else { try { child.kill(); } catch { /* ya no está */ } }
        if (!late) late = setTimeout(() => finish(null), 5000);
      };
      const timer = setTimeout(() => own.kill && own.kill(), LOGIN_MS);
      child.on('error', () => finish(null));
      child.on('exit', (c) => finish(own.cancelled ? null : c));
      // privateWindow: se abre en una ventana InPrivate de Edge (sin Edge, el navegador de siempre).
      try { onLogin({ attempt: own.key, id, until: Date.now() + LOGIN_MS, privateWindow: privateOk && hasEdge() }); } catch { /* sin asistente */ }
    });
    const s = await status(id, dir);
    if (!find(id)) return { ok: false, reason: 'Ese perfil se ha quitado mientras se iniciaba sesión.', id };
    // Si no se ha entrado, se queda con lo que tenía (el correo sigue diciendo de quién es).
    edits.set(id, (edits.get(id) || 0) + 1);
    save(saved().map((x) => (x.id === id ? (s.loggedIn ? { ...x, email: s.email || null, plan: s.plan || null, planLabel: s.planLabel || null, org: s.org || null, loggedIn: true } : { ...x, loggedIn: false }) : x)));
    if (!s.loggedIn) {
      if (own.cancelled) return { ok: false, cancelled: true, reason: 'Inicio de sesión cancelado.', id };
      return { ok: false, reason: code === null ? 'No se ha terminado de iniciar sesión.' : 'No se ha iniciado sesión.', id };
    }
    // Repetida: otra cuenta con ese correo y la sesión iniciada (una caducada no cuenta: esta la sustituye).
    // El de la principal, al momento: si aún no se sabía (recién abierta la app), se colaba repetida.
    await principalNow();
    const same = (x) => x.id !== id && x.email && s.email && x.email.toLowerCase() === s.email.toLowerCase();
    const twin = list().find((x) => same(x) && x.loggedIn);
    if (twin) {
      // Pasa si se autoriza en un navegador que ya tenía abierta esa cuenta en claude.ai (sin Edge, o
      // copiando el enlace a otra ventana). Una cuenta repetida no sirve de nada: se cierra esa sesión y
      // el perfil queda para volver a probar.
      const out = await exec(exe, ['auth', 'logout'], id, dir);
      const after = out.code === 0 ? await status(id, dir) : { loggedIn: true };
      if (after.loggedIn) {
        log(`perfil ${id}: se ha entrado con ${s.email}, que ya está en ${twin.id}; no se ha podido cerrar esa sesión`);
        return { ok: false, reason: `Has entrado con ${s.email}, que ya está en ClaudHome, y no se ha podido cerrar esa sesión repetida: quita la tarjeta nueva con su ×.`, id };
      }
      save(saved().map((x) => (x.id === id ? { ...x, email: null, plan: null, planLabel: null, org: null, loggedIn: false } : x)));
      log(`perfil ${id}: se ha entrado con ${s.email}, que ya está en ${twin.id}; sesión cerrada`);
      return { ok: false, reason: `Has entrado con ${s.email}, que ya está en ClaudHome. Cierra las ventanas InPrivate de Edge que tengas abiertas (comparten la sesión), pulsa la tarjeta nueva y, en la página de Anthropic, entra con la otra cuenta.`, id };
    }
    log(`perfil ${id}: sesión iniciada con ${s.email}`);
    const other = email && s.email && email.toLowerCase() !== s.email.toLowerCase();
    return { ok: true, reason: other ? `Cuenta añadida: ${s.email} (no ${email}).` : null, id, email: s.email };
  }

  // Elegir con qué cuenta trabajan las sesiones. → { ok, reason }
  function setActive(id) {
    if (id !== PRINCIPAL && !find(id)) return { ok: false, reason: 'Ese perfil ya no está.' };
    const p = list().find((x) => x.id === id);
    // Al principal siempre se puede volver (es la configuración de siempre de Claude Code).
    if (id !== PRINCIPAL && !p.loggedIn) return { ok: false, reason: 'Ese perfil no tiene la sesión iniciada.' };
    if (id !== PRINCIPAL) {
      try { prepare(find(id).dir); } catch (err) { return { ok: false, reason: `No se ha podido preparar el perfil (${err.message}).` }; }
    }
    activeId = id;
    store.set('claudeProfile', id);
    log(`cuenta de Claude: ${p.email || id}`);
    return { ok: true, reason: null };
  }

  // Quitar un perfil añadido: se cierra su sesión (Claude Code) y se borra su carpeta, sin tocar lo
  // compartido (primero se quitan las uniones). Nunca el que está en uso: la interfaz pasa antes a otro
  // y espera a que las sesiones lo dejen. → { ok, reason }
  async function remove(id) {
    const p = find(id);
    if (!p) return { ok: false, reason: 'Ese perfil ya no está.' };
    if (activeId === id) return { ok: false, reason: 'Es el perfil que estás usando: cambia antes a otro.' };
    // Solo se cierra y se borra la carpeta que le tocó al crearlo (root\<id>), de verdad (no una unión
    // o un enlace a otra), y nunca la de la principal: si el registro apuntara a otra, se quita de la
    // lista sin tocarla.
    const key = (d) => path.resolve(d).toLowerCase().replace(/[\\/]+$/, '');
    const dir = typeof p.dir === 'string' && p.dir ? path.resolve(p.dir) : null;
    let link = false;
    try { link = Boolean(dir) && fs.lstatSync(dir).isSymbolicLink(); } catch { /* no está */ }
    if (!dir || link || key(dir) !== key(path.join(root, id)) || key(dir) === key(principalDir())) {
      save(saved().filter((x) => x.id !== id));
      log(`perfil ${id} quitado de la lista; su carpeta (${dir}) no es la suya y no se toca`);
      return { ok: true, reason: null };
    }
    const exe = findClaude();
    const out = exe ? await exec(exe, ['auth', 'logout'], id, dir) : null;
    const loggedOut = Boolean(out && out.code === 0);
    try {
      for (const name of SHARED) {
        const link = path.join(dir, name);
        try { if (fs.lstatSync(link).isSymbolicLink()) fs.unlinkSync(link); } catch { /* no estaba */ }
      }
      // Los archivos compartidos con el principal se sueltan antes; si uno no se puede soltar, no se
      // borra nada (al borrar, removeTree podría quitarle la marca de solo lectura al del principal).
      for (const name of ['history.jsonl', 'CLAUDE.md']) {
        let st;
        try { st = fs.lstatSync(path.join(dir, name)); } catch { continue; } // no estaba
        if (st.nlink > 1) fs.unlinkSync(path.join(dir, name));
      }
      fsTree.removeTree(dir);
    } catch (err) {
      // La tarjeta se queda para volver a probar: si no, una cuenta nueva podría acabar en esa carpeta a
      // medio borrar. Sin sesión solo si Claude Code ha confirmado que la ha cerrado.
      log(`perfil ${id}: no se ha podido borrar su carpeta (${err.message})${loggedOut ? '' : '; tampoco se ha confirmado el cierre de sesión'}`);
      if (loggedOut) {
        edits.set(id, (edits.get(id) || 0) + 1);
        save(saved().map((x) => (x.id === id ? { ...x, loggedIn: false } : x)));
      }
      return { ok: false, reason: loggedOut
        ? 'Se ha cerrado su sesión, pero no se ha podido borrar su carpeta (puede que algo la esté usando). Vuelve a probar en un momento.'
        : 'No se ha podido quitar: ni cerrar su sesión ni borrar su carpeta (puede que algo la esté usando). Vuelve a probar en un momento.' };
    }
    save(saved().filter((x) => x.id !== id));
    const marks = { ...(store.get(SHARED_MARKS, {}) || {}) };
    if (delete marks[path.resolve(dir).toLowerCase()]) store.set(SHARED_MARKS, marks);
    log(`perfil ${id} quitado`);
    return { ok: true, reason: null };
  }

  // La tarjeta id y las de su misma cuenta (correo), al momento: antes de quitar una repetida o de
  // decir en el asistente que una cuenta ya está (lo guardado puede ser de cuando se abrió la app).
  async function recheck(id) {
    await principalNow();
    const card = list().find((x) => x.id === id);
    const email = card && card.email ? card.email.toLowerCase() : null;
    for (const p of saved()) {
      if (p.id !== id && !(email && p.email && p.email.toLowerCase() === email)) continue;
      const before = edits.get(p.id) || 0;
      const s = await status(p.id, p.dir);
      if (s.error || (edits.get(p.id) || 0) !== before) continue; // sin respuesta, o ha entrado mientras
      save(saved().map((x) => (x.id === p.id ? { ...x, email: s.email || x.email || null, plan: s.plan || x.plan || null, planLabel: s.planLabel || x.planLabel || null, loggedIn: s.loggedIn } : x)));
    }
    return list();
  }

  // Al arrancar, antes de que empiece ninguna sesión: las carpetas de los perfiles al día.
  function ensure() {
    for (const p of saved()) {
      try { prepare(p.dir); } catch (err) { log(`perfil ${p.id}: no se ha podido preparar (${err.message})`); }
    }
  }

  return { list, refresh, recheck, ensure, add, login, cancelLogin, cancelAll, setActive, remove, envFor, envOf, has, accountOf, active: () => activeId, PRINCIPAL };
}

module.exports = { createProfiles, seedConfig, loginCommand, EMAIL, SHARED, SEEDED_TOP, SEEDED_PROJECT, PRINCIPAL };
