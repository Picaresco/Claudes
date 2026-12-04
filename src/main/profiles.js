// Perfiles de Claude Code: una cuenta por perfil, como documenta Anthropic («Log in with multiple
// accounts»: cada cuenta con su carpeta de configuración, CLAUDE_CONFIG_DIR). Al pulsar «Claude» en
// la barra se elige con qué cuenta trabajan las sesiones.
//
// ClaudHome nunca lee, copia ni guarda las claves de inicio de sesión: Anthropic no lo permite
// («developers may not collect, store, or intermediate Claude.ai credentials or session tokens»).
// El inicio de sesión lo hace Claude Code (`claude auth login`) en la página de Anthropic, y de cada
// perfil solo se sabe lo que dice `claude auth status` (correo, plan).
//
// Al cambiar de cuenta, el contexto sigue igual:
//   - comparten (uniones a las carpetas del perfil principal) las conversaciones, los planes, las
//     tareas, el historial de cambios, las habilidades, los plugins y lo que usan las sesiones para
//     hablar entre ellas (SHARED);
//   - se copian del principal sus ajustes (settings.json) y, de su .claude.json, solo los servidores
//     MCP, lo aprobado de cada proyecto y lo de la bienvenida (SEEDED). Se copia al crear el perfil, al
//     arrancar ClaudHome y al cambiar a él: entonces no hay ninguna sesión de ese perfil que escriba
//     a la vez. Lo del perfil (su cuenta) se conserva.
// El principal es la carpeta de siempre (~/.claude, o CLAUDE_CONFIG_DIR si el usuario la tiene).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { configDir } = require('./claude-config');
const { removeTree } = require('./fs-tree');
const { command } = require('./haiku');

const PRINCIPAL = 'principal';
const SHARED = ['projects', 'file-history', 'plans', 'tasks', 'todos', 'skills', 'plugins', 'dev-mods', 'chrome', 'sessions', 'session-env', 'paste-cache', 'downloads'];
// De .claude.json, lo que se copia al perfil (nada de la cuenta ni claves).
const SEEDED_TOP = ['hasCompletedOnboarding', 'lastOnboardingVersion', 'theme', 'editorMode', 'autoUpdates', 'mcpServers'];
const SEEDED_PROJECT = ['hasTrustDialogAccepted', 'hasCompletedProjectOnboarding', 'allowedTools', 'mcpServers', 'enabledMcpjsonServers', 'disabledMcpjsonServers', 'enableAllProjectMcpServers'];
const LOGIN_MS = 15 * 60 * 1000;
const STATUS_MS = 20 * 1000;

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

// store: store.js · findClaude() · env(): entorno base de los procesos (childEnv) · root: carpeta de
// los perfiles añadidos · run(file, args, opts) → { code, stdout } (para las pruebas) · open(file, args,
// opts) → proceso (la ventana del inicio de sesión; para las pruebas).
function createProfiles({ store, log = () => {}, findClaude, env = () => ({ ...process.env }), root = path.join(os.homedir(), '.claude-cuentas'), run = null, open = null }) {
  const principalDir = () => configDir();
  const saved = () => store.get('claudeProfiles', []) || []; // [{ id, dir, email, plan, org }]
  const save = (list) => store.set('claudeProfiles', list);
  const principalInfo = () => store.get('claudePrincipal', null) || {}; // { email, plan, org }
  let activeId = store.get('claudeProfile', PRINCIPAL);
  if (activeId !== PRINCIPAL && !saved().some((p) => p.id === activeId)) activeId = PRINCIPAL;

  const find = (id) => saved().find((p) => p.id === id) || null;
  const dirOf = (id) => (id === PRINCIPAL ? principalDir() : (find(id) || {}).dir || null);

  // El entorno de un proceso de Claude Code con ese perfil.
  function envFor(id = activeId) {
    if (id === PRINCIPAL) return {};
    const dir = dirOf(id);
    return dir ? { CLAUDE_CONFIG_DIR: dir } : {};
  }

  // Deja la carpeta de un perfil lista: uniones a lo compartido y copia de ajustes y configuración.
  function prepare(dir) {
    const main = principalDir();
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
    const settings = path.join(main, 'settings.json');
    if (fs.existsSync(settings)) fs.copyFileSync(settings, path.join(dir, 'settings.json'));
    const from = readJson(globalFile(main, true));
    const into = path.join(dir, '.claude.json');
    if (from) writeJson(into, seedConfig(from, readJson(into)));
  }

  // Una orden de Claude Code con el entorno de ese perfil. → { code, stdout }
  function exec(exe, args, id) {
    const opts = { env: { ...env(), ...envFor(id) }, timeout: STATUS_MS, windowsHide: true };
    if (run) return run(exe, args, opts);
    const cmd = command(exe, args);
    return new Promise((resolve) => {
      execFile(cmd.file, cmd.args, { ...opts, windowsVerbatimArguments: cmd.verbatim }, (err, stdout) => resolve({ code: err ? err.code || 1 : 0, stdout: String(stdout || '') }));
    });
  }

  // `claude auth status --json` con el entorno de ese perfil → { loggedIn, email, plan, org, method }.
  async function status(id) {
    const exe = findClaude();
    if (!exe) return { loggedIn: false, error: 'no se encuentra claude' };
    const r = await exec(exe, ['auth', 'status', '--json'], id);
    let j = null;
    try { j = JSON.parse(String(r.stdout || '').trim()); } catch { /* sin respuesta */ }
    if (!j || typeof j !== 'object') return { loggedIn: false, error: 'no contesta' };
    const plan = j.planTier || j.subscriptionType || null;
    return { loggedIn: j.loggedIn === true, method: j.authMethod || null, email: typeof j.email === 'string' ? j.email : null, plan, org: j.orgName || null };
  }

  // Lo que sabe ClaudHome de cada perfil, para la interfaz (nunca rutas de claves).
  function list() {
    const p = principalInfo();
    return [
      { id: PRINCIPAL, principal: true, email: p.email || null, plan: p.plan || null, active: activeId === PRINCIPAL, loggedIn: p.loggedIn !== false },
      ...saved().map((x) => ({ id: x.id, principal: false, email: x.email || null, plan: x.plan || null, active: activeId === x.id, loggedIn: Boolean(x.email) && x.loggedIn !== false })),
    ];
  }

  // Al arrancar: el correo de cada perfil y los perfiles al día con el principal.
  async function refresh() {
    const main = await status(PRINCIPAL);
    if (!main.error) store.set('claudePrincipal', { email: main.email, plan: main.plan, org: main.org, loggedIn: main.loggedIn });
    const next = [];
    for (const p of saved()) {
      try { prepare(p.dir); } catch (err) { log(`perfil ${p.id}: no se ha podido preparar (${err.message})`); }
      const s = await status(p.id);
      next.push(s.error ? p : { ...p, email: s.email || p.email || null, plan: s.plan || p.plan || null, org: s.org || p.org || null, loggedIn: s.loggedIn });
    }
    save(next);
    return list();
  }

  // Un perfil nuevo y su inicio de sesión en la página de Anthropic (una ventana de Claude Code, por
  // si hay que pegar un código). email: para rellenarlo en la página. → { ok, reason, id, email }
  async function add({ email = null } = {}) {
    const ids = saved().map((p) => Number((/^cuenta-(\d+)$/.exec(p.id) || [])[1]) || 1);
    const id = `cuenta-${Math.max(1, ...ids) + 1}`;
    const dir = path.join(root, id);
    try { prepare(dir); } catch (err) { return { ok: false, reason: `No se ha podido preparar el perfil (${err.message}).` }; }
    save([...saved(), { id, dir, email: null, plan: null }]);
    log(`perfil ${id}: creado en ${dir}; inicio de sesión de Claude Code`);
    return login(id, { email });
  }

  // Iniciar sesión en un perfil (otra vez, si caducó). → { ok, reason, id, email }
  async function login(id, { email = null } = {}) {
    const p = find(id);
    const exe = findClaude();
    if (!p || !exe) return { ok: false, reason: 'No se encuentra Claude Code.', id };
    const args = ['auth', 'login', '--claudeai', ...(email && /^[^\s@]+@[^\s@]+$/.test(email) ? ['--email', email] : [])];
    const opts = { env: { ...env(), ...envFor(id) }, detached: true, windowsHide: false, stdio: 'ignore' };
    const cmd = command(exe, args);
    const code = await new Promise((resolve) => {
      let child;
      try { child = open ? open(exe, args, opts) : spawn(cmd.file, cmd.args, { ...opts, windowsVerbatimArguments: cmd.verbatim }); } catch { resolve(null); return; }
      const timer = setTimeout(() => { try { child.kill(); } catch { /* ya no está */ } resolve(null); }, LOGIN_MS);
      child.on('error', () => { clearTimeout(timer); resolve(null); });
      child.on('exit', (c) => { clearTimeout(timer); resolve(c); });
    });
    const s = await status(id);
    save(saved().map((x) => (x.id === id ? { ...x, email: s.email || null, plan: s.plan || null, org: s.org || null, loggedIn: s.loggedIn } : x)));
    if (!s.loggedIn) return { ok: false, reason: code === null ? 'No se ha terminado de iniciar sesión.' : 'No se ha iniciado sesión.', id };
    const twin = list().find((x) => x.id !== id && x.email && s.email && x.email.toLowerCase() === s.email.toLowerCase());
    log(`perfil ${id}: sesión iniciada con ${s.email}${twin ? ` (la misma cuenta que ${twin.id})` : ''}`);
    return { ok: true, reason: twin ? `Has entrado con ${s.email}, que ya está en otro perfil.` : null, id, email: s.email };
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
  // compartido (primero se quitan las uniones). → { ok, reason }
  async function remove(id) {
    const p = find(id);
    if (!p) return { ok: false, reason: 'Ese perfil ya no está.' };
    if (activeId === id) return { ok: false, reason: 'Es el perfil que estás usando: cambia antes a otro.' };
    const exe = findClaude();
    if (exe) await exec(exe, ['auth', 'logout'], id);
    try {
      for (const name of SHARED) {
        const link = path.join(p.dir, name);
        try { if (fs.lstatSync(link).isSymbolicLink()) fs.unlinkSync(link); } catch { /* no estaba */ }
      }
      try { if (fs.lstatSync(path.join(p.dir, 'history.jsonl')).nlink > 1) fs.unlinkSync(path.join(p.dir, 'history.jsonl')); } catch { /* no estaba */ }
      removeTree(p.dir);
    } catch (err) {
      log(`perfil ${id}: no se ha podido borrar su carpeta (${err.message})`);
    }
    save(saved().filter((x) => x.id !== id));
    log(`perfil ${id} quitado`);
    return { ok: true, reason: null };
  }

  // Al arrancar, antes de que empiece ninguna sesión: las carpetas de los perfiles al día.
  function ensure() {
    for (const p of saved()) {
      try { prepare(p.dir); } catch (err) { log(`perfil ${p.id}: no se ha podido preparar (${err.message})`); }
    }
  }

  return { list, refresh, ensure, add, login, setActive, remove, envFor, active: () => activeId, PRINCIPAL };
}

module.exports = { createProfiles, seedConfig, SHARED, SEEDED_TOP, SEEDED_PROJECT, PRINCIPAL };
