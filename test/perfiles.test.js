// Perfiles de Claude Code (src/main/profiles.js): una cuenta por carpeta de configuración, con el
// contexto compartido con el principal. Con carpetas de mentira y un «claude» de mentira: nunca se
// toca el inicio de sesión real.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { createProfiles, seedConfig, loginCommand, EMAIL, SHARED } = require('../src/main/profiles');
const { tempDir } = require('./helpers');

// El principal (con sus conversaciones, ajustes y .claude.json) y un «claude» que contesta según la
// carpeta de configuración de cada orden.
// Una marca que no debe aparecer en el perfil (se monta al ejecutar: no es una clave de verdad).
const MARK = ['NO', 'SE', 'COPIA'].join('-');

// hold: perfiles cuyo inicio de sesión se queda abierto hasta release(nombre, correo) o hasta matarlo.
// baseEnv: lo que ya trae el entorno del usuario (el de los procesos que lanza ClaudHome).
function setup(t, { logins = {}, logoutFails = false, plans = {}, hold = [], delay = {}, baseEnv = {} } = {}) {
  const dir = fs.realpathSync.native(tempDir(t));
  const principal = path.join(dir, 'principal');
  fs.mkdirSync(path.join(principal, 'projects', 'C--proyecto'), { recursive: true });
  fs.writeFileSync(path.join(principal, 'projects', 'C--proyecto', 'conv.jsonl'), '{"type":"user"}\n');
  fs.writeFileSync(path.join(principal, 'settings.json'), '{"model":"opus"}');
  fs.writeFileSync(path.join(principal, 'history.jsonl'), '{"display":"hola"}\n');
  fs.writeFileSync(path.join(principal, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: MARK } }));
  fs.writeFileSync(path.join(principal, '.claude.json'), JSON.stringify({
    hasCompletedOnboarding: true, theme: 'dark', userID: 'u-principal', primaryApiKey: MARK,
    oauthAccount: { emailAddress: 'marketing@ejemplo.invalid' },
    mcpServers: { red: { type: 'http', url: 'http://10.0.0.1/mcp' } },
    projects: { 'C:/proyecto': { hasTrustDialogAccepted: true, allowedTools: ['Bash(ls:*)'], lastCost: 3, mcpServers: { local: { command: 'x' } } } },
  }));
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = principal;
  t.after(() => { if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before; });
  const data = {};
  const store = { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => { data[k] = JSON.parse(JSON.stringify(v)); } };
  const calls = [];
  const loggedIn = new Map([[principal.toLowerCase(), 'marketing@ejemplo.invalid']]);
  const run = async (exe, args, opts) => {
    const cfg = (opts.env.CLAUDE_CONFIG_DIR || principal).toLowerCase();
    calls.push({ args, cfg });
    if (delay[path.basename(cfg)]) await new Promise((r) => { setTimeout(r, delay[path.basename(cfg)]); });
    if (args[1] === 'logout') { if (logoutFails) return { code: 1, stdout: '' }; loggedIn.delete(cfg); return { code: 0, stdout: '' }; }
    const email = loggedIn.get(cfg);
    return { code: 0, stdout: JSON.stringify(email ? { loggedIn: true, authMethod: 'claude.ai', email, subscriptionType: 'max', planTier: 'max_20x', orgName: 'Org', ...(plans[email] || {}) } : { loggedIn: false }) };
  };
  // La ventana del inicio de sesión: «inicia sesión» con la cuenta que se diga para esa carpeta.
  const waiting = new Map();
  const killed = [];
  const open = (exe, args, opts) => {
    const child = new EventEmitter();
    const cfg = opts.env.CLAUDE_CONFIG_DIR.toLowerCase();
    const name = path.basename(cfg);
    child.kill = () => { killed.push(name); setImmediate(() => child.emit('exit', null)); };
    calls.push({ args, cfg, login: true, browser: opts.env.BROWSER });
    if (hold.includes(name)) {
      // Se queda abierto; release() hace de «autorizar» en la página (y Claude Code termina).
      waiting.set(name, (email) => { if (email) loggedIn.set(cfg, email); child.emit('exit', 0); });
      return child;
    }
    setImmediate(() => {
      const email = logins[path.basename(cfg)];
      if (email) loggedIn.set(cfg, email);
      child.emit('exit', email ? 0 : 1);
    });
    return child;
  };
  const root = path.join(dir, 'cuentas');
  const started = [];
  const profiles = createProfiles({ store, findClaude: () => 'claude.exe', env: () => ({ ...baseEnv }), root, run, open, onLogin: (info) => started.push(info) });
  const release = (name, email) => { const go = waiting.get(name); waiting.delete(name); if (go) go(email); };
  // Autoriza en la página sin que Claude Code haya terminado aún (la carrera con cancelar).
  const authorize = (name, email) => loggedIn.set(path.join(root, name).toLowerCase(), email);
  return { dir, principal, root, profiles, data, calls, loggedIn, logins, started, release, killed, authorize };
}

test('añadir una cuenta: su inicio de sesión es el de Claude Code y el contexto se comparte', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid' } });
  const added = await s.profiles.add({ email: 'techsupport@ejemplo.invalid' });
  assert.deepEqual([added.ok, added.id, added.email], [true, 'cuenta-2', 'techsupport@ejemplo.invalid']);
  const dir = path.join(s.root, 'cuenta-2');
  // El inicio de sesión lo hace Claude Code, en la carpeta del perfil y con el correo rellenado.
  const login = s.calls.find((c) => c.login);
  assert.deepEqual(login.args, ['auth', 'login', '--claudeai', '--email', 'techsupport@ejemplo.invalid']);
  assert.equal(login.cfg, dir.toLowerCase());
  // Lo compartido son uniones al principal: una conversación nueva se ve en los dos.
  for (const name of SHARED) assert.ok(fs.lstatSync(path.join(dir, name)).isSymbolicLink(), name);
  assert.ok(fs.existsSync(path.join(dir, 'projects', 'C--proyecto', 'conv.jsonl')));
  fs.writeFileSync(path.join(dir, 'projects', 'C--proyecto', 'nueva.jsonl'), '{}\n');
  assert.ok(fs.existsSync(path.join(s.principal, 'projects', 'C--proyecto', 'nueva.jsonl')));
  // Los ajustes y lo de .claude.json que no es de la cuenta, copiados; las claves, nunca.
  assert.equal(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'), '{"model":"opus"}');
  assert.equal(fs.existsSync(path.join(dir, '.credentials.json')), false);
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, '.claude.json'), 'utf8'));
  assert.deepEqual(cfg.mcpServers, { red: { type: 'http', url: 'http://10.0.0.1/mcp' } });
  assert.deepEqual(cfg.projects['C:/proyecto'], { hasTrustDialogAccepted: true, allowedTools: ['Bash(ls:*)'], mcpServers: { local: { command: 'x' } } });
  assert.deepEqual([cfg.theme, cfg.hasCompletedOnboarding], ['dark', true]);
  assert.ok(!('oauthAccount' in cfg) && !('primaryApiKey' in cfg) && !('userID' in cfg));
  assert.ok(!fs.readFileSync(path.join(dir, '.claude.json'), 'utf8').includes(MARK));
  // La lista: correo y plan de cada una, sin rutas.
  const list = s.profiles.list();
  assert.deepEqual(list.map((p) => [p.id, p.active, p.loggedIn]), [['principal', true, true], ['cuenta-2', false, true]]);
  assert.ok(!JSON.stringify(list).includes(s.dir.replace(/\\/g, '\\\\')));
});

test('usar una cuenta: las sesiones y los ayudantes arrancan con su carpeta; sin sesión iniciada, no', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid' } });
  await s.profiles.refresh();
  await s.profiles.add();
  assert.deepEqual(s.profiles.envFor(), {}); // el principal, como siempre
  assert.equal(s.profiles.setActive('cuenta-2').ok, true);
  assert.equal(s.profiles.envFor().CLAUDE_CONFIG_DIR, path.join(s.root, 'cuenta-2'));
  assert.equal(s.data.claudeProfile, 'cuenta-2');
  assert.equal(s.profiles.setActive('no-existe').ok, false);
  assert.equal(s.profiles.setActive('principal').ok, true);
  // Una cuenta en la que no se llegó a iniciar sesión no se puede usar.
  const failed = await s.profiles.add(); // cuenta-3: la ventana se cierra sin iniciar sesión
  assert.equal(failed.ok, false);
  assert.equal(s.profiles.setActive('cuenta-3').ok, false);
});

// Claude Code escribe sin preguntar en la memoria de su carpeta de configuración. En una cuenta añadida
// esa carpeta (projects) es una unión a la de la principal: ve que el archivo está en realidad en otra
// carpeta protegida y pregunta en cada cambio, sin opción de «no volver a preguntar» (visto en real con la
// 2.1.345: una pregunta por cada nota de memoria). Diciéndole la carpeta de verdad, la memoria es la
// misma y no pregunta.
test('una cuenta añadida guarda la memoria por su ruta de verdad: Claude Code no pregunta al guardarla', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid' } });
  await s.profiles.refresh();
  await s.profiles.add();
  const dir = path.join(s.root, 'cuenta-2');
  const shared = { CLAUDE_CONFIG_DIR: dir, CLAUDE_CODE_REMOTE_MEMORY_DIR: s.principal };
  assert.deepEqual(s.profiles.envFor('cuenta-2'), shared);
  assert.deepEqual(s.profiles.envOf('cuenta-2'), shared); // también lo que pregunta un ayudante por esa pestaña
  // La principal no lo necesita: su memoria ya está en su carpeta.
  assert.deepEqual(s.profiles.envFor('principal'), {});
  // Lo que se le dice es la carpeta de la principal, no la unión: por la unión volvería a preguntar.
  assert.equal(fs.lstatSync(s.profiles.envFor('cuenta-2').CLAUDE_CODE_REMOTE_MEMORY_DIR).isSymbolicLink(), false);
  // Si las conversaciones de ese perfil no están unidas a las de la principal (tiene su carpeta), su
  // memoria es la suya y está en su sitio: no se le dice otra.
  fs.rmdirSync(path.join(dir, 'projects'));
  fs.mkdirSync(path.join(dir, 'projects', 'C--suyo'), { recursive: true });
  assert.deepEqual(s.profiles.envFor('cuenta-2'), { CLAUDE_CONFIG_DIR: dir });
  assert.ok(fs.existsSync(path.join(s.principal, 'projects', 'C--proyecto', 'conv.jsonl'))); // quitar la unión no borra lo de la principal
  // Una unión a otra carpeta tampoco: esa memoria no es la de la principal.
  fs.rmSync(path.join(dir, 'projects'), { recursive: true });
  const other = path.join(s.dir, 'otra', 'projects');
  fs.mkdirSync(other, { recursive: true });
  fs.symlinkSync(other, path.join(dir, 'projects'), 'junction');
  assert.deepEqual(s.profiles.envFor('cuenta-2'), { CLAUDE_CONFIG_DIR: dir });
  // Vuelta a unir con la de la principal (lo hace ClaudHome al arrancar), se le vuelve a decir.
  fs.rmdirSync(path.join(dir, 'projects'));
  s.profiles.ensure();
  assert.deepEqual(s.profiles.envFor('cuenta-2'), shared);
  // Con la unión rota (la carpeta de la principal ya no está donde dice), no.
  fs.renameSync(path.join(s.principal, 'projects'), path.join(s.principal, 'projects-movida'));
  assert.ok(fs.lstatSync(path.join(dir, 'projects')).isSymbolicLink());
  assert.deepEqual(s.profiles.envFor('cuenta-2'), { CLAUDE_CONFIG_DIR: dir });
  fs.renameSync(path.join(s.principal, 'projects-movida'), path.join(s.principal, 'projects'));
  assert.deepEqual(s.profiles.envFor('cuenta-2'), shared);
});

test('si el usuario ya dice dónde va la memoria de Claude Code, ClaudHome no lo cambia', async (t) => {
  const baseEnv = { CLAUDE_CODE_REMOTE_MEMORY_DIR: 'D:\\memoria' };
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid' }, baseEnv });
  await s.profiles.add();
  const own = { CLAUDE_CONFIG_DIR: path.join(s.root, 'cuenta-2') };
  assert.deepEqual(s.profiles.envFor('cuenta-2'), own);
  // En Windows las variables no distinguen mayúsculas: escrita de otra forma es la misma, y también
  // vacía (dos con distinta caja llegarían repetidas al proceso).
  delete baseEnv.CLAUDE_CODE_REMOTE_MEMORY_DIR;
  baseEnv.Claude_Code_Remote_Memory_Dir = '';
  assert.deepEqual(s.profiles.envFor('cuenta-2'), own);
  // Sin ella, se le dice la de la principal.
  delete baseEnv.Claude_Code_Remote_Memory_Dir;
  assert.deepEqual(s.profiles.envFor('cuenta-2'), { ...own, CLAUDE_CODE_REMOTE_MEMORY_DIR: s.principal });
});

// La principal puede tener su carpeta dicha con una ruta relativa: a la pestaña le llega entera, porque
// arranca en la carpeta de su proyecto y no en la de ClaudHome.
test('la carpeta de memoria que se dice es una ruta completa', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid' } });
  await s.profiles.add();
  const relative = path.relative(process.cwd(), s.principal);
  if (path.isAbsolute(relative)) { t.skip('la carpeta temporal está en otro disco: desde aquí no hay ruta relativa'); return; }
  process.env.CLAUDE_CONFIG_DIR = relative; // setup lo deja como estaba al terminar
  assert.equal(s.profiles.envFor('cuenta-2').CLAUDE_CODE_REMOTE_MEMORY_DIR, s.principal);
});

// Lo que dice envFor llega tal cual al proceso de la pestaña: childEnv no lo quita.
test('la carpeta de memoria llega al proceso de Claude Code de la pestaña', () => {
  const { childEnv } = require('../src/main/shells');
  assert.equal(childEnv({ CLAUDE_CODE_REMOTE_MEMORY_DIR: 'C:\\principal' }).CLAUDE_CODE_REMOTE_MEMORY_DIR, 'C:\\principal');
  const launch = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'launch.js'), 'utf8');
  assert.match(launch, /childEnv\(\{ \.\.\.extraEnv, \.\.\.\(profiles \? profiles\.envFor\(profile\) : \{\}\) \}\)/);
});

test('al arrancar, los perfiles se ponen al día con el principal sin perder lo suyo', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid' } });
  await s.profiles.add();
  const file = path.join(s.root, 'cuenta-2', '.claude.json');
  // Claude Code ha escrito la cuenta del perfil; en el principal se añade un servidor MCP.
  const own = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...own, oauthAccount: { emailAddress: 'techsupport@ejemplo.invalid' }, mcpServers: { ...own.mcpServers, delPerfil: { command: 'z' } } }));
  const main = JSON.parse(fs.readFileSync(path.join(s.principal, '.claude.json'), 'utf8'));
  fs.writeFileSync(path.join(s.principal, '.claude.json'), JSON.stringify({ ...main, mcpServers: { ...main.mcpServers, otro: { command: 'y' } } }));
  fs.writeFileSync(path.join(s.principal, 'settings.json'), '{"model":"sonnet"}');
  s.profiles.ensure();
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(cfg.mcpServers).sort(), ['delPerfil', 'otro', 'red']); // el añadido en el perfil no se pierde
  assert.equal(cfg.oauthAccount.emailAddress, 'techsupport@ejemplo.invalid'); // lo suyo se queda
  assert.equal(fs.readFileSync(path.join(s.root, 'cuenta-2', 'settings.json'), 'utf8'), '{"model":"sonnet"}');
});

test('quitar una cuenta: se cierra su sesión y se borra su carpeta, sin tocar lo compartido', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid' } });
  await s.profiles.add();
  s.profiles.setActive('cuenta-2');
  assert.equal((await s.profiles.remove('cuenta-2')).ok, false); // la que se está usando, no
  s.profiles.setActive('principal');
  const removed = await s.profiles.remove('cuenta-2');
  assert.equal(removed.ok, true);
  assert.ok(s.calls.some((c) => c.args[1] === 'logout' && c.cfg === path.join(s.root, 'cuenta-2').toLowerCase()));
  assert.equal(fs.existsSync(path.join(s.root, 'cuenta-2')), false);
  // Las conversaciones y el historial del principal siguen ahí.
  assert.ok(fs.existsSync(path.join(s.principal, 'projects', 'C--proyecto', 'conv.jsonl')));
  assert.equal(fs.readFileSync(path.join(s.principal, 'history.jsonl'), 'utf8'), '{"display":"hola"}\n');
  assert.deepEqual(s.profiles.list().map((p) => p.id), ['principal']);
});

test('una carpeta propia vacía se cambia por la unión; con algo dentro, no se toca', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid' } });
  await s.profiles.add();
  const dir = path.join(s.root, 'cuenta-2');
  fs.unlinkSync(path.join(dir, 'plans'));
  fs.mkdirSync(path.join(dir, 'plans')); // vacía, como la crea Claude Code
  fs.unlinkSync(path.join(dir, 'skills'));
  fs.mkdirSync(path.join(dir, 'skills'));
  fs.writeFileSync(path.join(dir, 'skills', 'mia.md'), 'x'); // con algo suyo
  s.profiles.ensure();
  assert.ok(fs.lstatSync(path.join(dir, 'plans')).isSymbolicLink());
  assert.ok(!fs.lstatSync(path.join(dir, 'skills')).isSymbolicLink());
  assert.ok(fs.existsSync(path.join(dir, 'skills', 'mia.md')));
});

// Desde la 2.1.347, con CLAUDE_CONFIG_DIR Claude Code no lee las instrucciones de ~/.claude: solo el
// CLAUDE.md y las reglas de la carpeta de la cuenta.
test('una cuenta añadida lee las instrucciones y las reglas del principal: el mismo archivo y la misma carpeta', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid' } });
  fs.writeFileSync(path.join(s.principal, 'CLAUDE.md'), 'Responde en español.\n');
  fs.mkdirSync(path.join(s.principal, 'rules'));
  fs.writeFileSync(path.join(s.principal, 'rules', 'estilo.md'), 'Frases cortas.\n');
  await s.profiles.add();
  const dir = path.join(s.root, 'cuenta-2');
  const mine = path.join(dir, 'CLAUDE.md');
  assert.equal(fs.readFileSync(mine, 'utf8'), 'Responde en español.\n');
  assert.equal(fs.readFileSync(path.join(dir, 'rules', 'estilo.md'), 'utf8'), 'Frases cortas.\n');
  // Es el mismo archivo: lo que se cambie en uno se ve en el otro, sin copias que se queden viejas.
  fs.appendFileSync(path.join(s.principal, 'CLAUDE.md'), 'Sin tecnicismos.\n');
  assert.equal(fs.readFileSync(mine, 'utf8'), 'Responde en español.\nSin tecnicismos.\n');
  // Al quitar la cuenta, lo del principal sigue ahí.
  await s.profiles.remove('cuenta-2');
  assert.equal(fs.readFileSync(path.join(s.principal, 'CLAUDE.md'), 'utf8'), 'Responde en español.\nSin tecnicismos.\n');
  assert.ok(fs.existsSync(path.join(s.principal, 'rules', 'estilo.md')));
});

test('las instrucciones del principal llegan a una cuenta que ya estaba, y nunca pisan las suyas', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid', 'cuenta-3': 'otra@ejemplo.invalid' } });
  await s.profiles.add();
  await s.profiles.add();
  const two = path.join(s.root, 'cuenta-2', 'CLAUDE.md');
  const three = path.join(s.root, 'cuenta-3', 'CLAUDE.md');
  assert.equal(fs.existsSync(two), false); // sin instrucciones en el principal, no se crea nada
  fs.writeFileSync(three, 'Lo mío.\n'); // escritas en la cuenta
  fs.writeFileSync(path.join(s.principal, 'CLAUDE.md'), 'Globales.\n'); // las escribe después
  s.profiles.ensure();
  assert.equal(fs.readFileSync(two, 'utf8'), 'Globales.\n');
  assert.equal(fs.readFileSync(three, 'utf8'), 'Lo mío.\n');
  // Si el enlace se ha roto (un editor que guarda con otro archivo) y el contenido es el mismo, se
  // vuelve a unir; si es distinto, no se toca.
  fs.unlinkSync(two);
  fs.writeFileSync(two, 'Globales.\n');
  s.profiles.ensure();
  fs.appendFileSync(path.join(s.principal, 'CLAUDE.md'), 'Más.\n');
  assert.equal(fs.readFileSync(two, 'utf8'), 'Globales.\nMás.\n');
  assert.equal(fs.readFileSync(three, 'utf8'), 'Lo mío.\n');
});

test('si el principal se guarda escribiendo otro archivo, la cuenta recibe lo nuevo; si la cuenta cambió lo suyo, no', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid', 'cuenta-3': 'otra@ejemplo.invalid' } });
  const global = path.join(s.principal, 'CLAUDE.md');
  fs.writeFileSync(global, 'Versión 1.\n');
  await s.profiles.add();
  await s.profiles.add();
  const two = path.join(s.root, 'cuenta-2', 'CLAUDE.md');
  const three = path.join(s.root, 'cuenta-3', 'CLAUDE.md');
  // Un editor que guarda con un archivo nuevo: el enlace se rompe y las cuentas se quedan con la versión 1.
  fs.unlinkSync(global);
  fs.writeFileSync(global, 'Versión 2.\n');
  // En la cuenta 3, el usuario cambia lo suyo (también con un archivo nuevo).
  fs.unlinkSync(three);
  fs.writeFileSync(three, 'Mi versión.\n');
  s.profiles.ensure();
  assert.equal(fs.readFileSync(two, 'utf8'), 'Versión 2.\n');
  fs.appendFileSync(global, 'Y 3.\n');
  assert.equal(fs.readFileSync(two, 'utf8'), 'Versión 2.\nY 3.\n', 'vuelve a ser el mismo archivo');
  assert.equal(fs.readFileSync(three, 'utf8'), 'Mi versión.\n');
});

test('si no se puede volver a enlazar, la cuenta no se queda sin sus instrucciones', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid' } });
  fs.writeFileSync(path.join(s.principal, 'CLAUDE.md'), 'Globales.\n');
  await s.profiles.add();
  const two = path.join(s.root, 'cuenta-2', 'CLAUDE.md');
  fs.unlinkSync(two);
  fs.writeFileSync(two, 'Globales.\n');
  const realLink = fs.linkSync;
  t.after(() => { fs.linkSync = realLink; });
  fs.linkSync = () => { throw Object.assign(new Error('otro disco'), { code: 'EXDEV' }); };
  s.profiles.ensure();
  fs.linkSync = realLink;
  assert.equal(fs.readFileSync(two, 'utf8'), 'Globales.\n');
});

test('una cuenta registrada con la carpeta del principal no se prepara: nada de uniones a sí misma', async (t) => {
  const s = setup(t);
  s.data.claudeProfiles = [{ id: 'cuenta-9', dir: s.principal, email: null }];
  s.profiles.ensure();
  assert.equal(fs.existsSync(path.join(s.principal, 'rules')), false);
  for (const name of fs.readdirSync(s.principal)) assert.ok(!fs.lstatSync(path.join(s.principal, name)).isSymbolicLink(), name);
});

test('al quitar una cuenta, si no se puede soltar el CLAUDE.md compartido, no se borra nada', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid' } });
  fs.writeFileSync(path.join(s.principal, 'CLAUDE.md'), 'Globales.\n');
  await s.profiles.add();
  const dir = path.join(s.root, 'cuenta-2');
  const realUnlink = fs.unlinkSync;
  t.after(() => { fs.unlinkSync = realUnlink; });
  fs.unlinkSync = (p) => { if (path.basename(p) === 'CLAUDE.md') throw Object.assign(new Error('en uso'), { code: 'EBUSY' }); return realUnlink(p); };
  const res = await s.profiles.remove('cuenta-2');
  fs.unlinkSync = realUnlink;
  assert.equal(res.ok, false);
  assert.ok(fs.existsSync(path.join(dir, 'CLAUDE.md')), 'la carpeta de la cuenta no se ha borrado a medias');
  assert.equal(fs.readFileSync(path.join(s.principal, 'CLAUDE.md'), 'utf8'), 'Globales.\n');
});

// Pasó en la prueba real: el navegador tenía abierta la cuenta principal y la página no preguntó.
test('si se entra con una cuenta que ya está, se cierra esa sesión y se explica cómo entrar con la otra', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'marketing@ejemplo.invalid' } });
  await s.profiles.refresh();
  const added = await s.profiles.add({ email: 'techsupport@ejemplo.invalid' });
  assert.equal(added.ok, false);
  assert.match(added.reason, /Has entrado con marketing@ejemplo\.invalid, que ya está en ClaudHome.*entra con la otra cuenta/);
  // La página se abre en una ventana privada (BROWSER), no en el navegador que ya tiene la cuenta principal.
  const login = s.calls.find((c) => c.login);
  assert.ok(login.browser && /--inprivate %1/.test(fs.readFileSync(login.browser, 'utf8')), 'Claude Code abre el enlace en una ventana InPrivate');
  const dir = path.join(s.root, 'cuenta-2').toLowerCase();
  assert.ok(s.calls.some((c) => c.cfg === dir && c.args[1] === 'logout'), 'se cierra la sesión repetida, solo en el perfil nuevo');
  assert.ok(!s.calls.some((c) => c.cfg === s.principal.toLowerCase() && c.args[1] === 'logout'), 'la principal no se toca');
  const fresh = s.profiles.list().find((p) => p.id === 'cuenta-2');
  assert.deepEqual([fresh.email, fresh.loggedIn], [null, false], 'el perfil queda para volver a iniciar sesión');
  assert.equal(s.profiles.setActive('cuenta-2').ok, false);
});

test('si una cuenta cierra sesión, se recuerda su correo y al volver a entrar viene rellenado', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid' } });
  assert.equal((await s.profiles.add()).ok, true);
  // Se le cierra la sesión (caduca o se cierra fuera de ClaudHome).
  s.loggedIn.delete(path.join(s.root, 'cuenta-2').toLowerCase());
  await s.profiles.refresh();
  let card = s.profiles.list().find((p) => p.id === 'cuenta-2');
  assert.deepEqual([card.email, card.loggedIn], ['techsupport@ejemplo.invalid', false]);
  // El reintento no se termina: sigue diciendo de quién es, y la página venía con su correo.
  delete s.logins['cuenta-2'];
  const again = await s.profiles.login('cuenta-2');
  assert.equal(again.ok, false);
  assert.deepEqual(s.calls.filter((c) => c.login).at(-1).args, ['auth', 'login', '--claudeai', '--email', 'techsupport@ejemplo.invalid']);
  card = s.profiles.list().find((p) => p.id === 'cuenta-2');
  assert.deepEqual([card.email, card.loggedIn], ['techsupport@ejemplo.invalid', false]);
  assert.equal(s.profiles.setActive('cuenta-2').ok, false); // sin sesión no se puede usar
  // Una cuenta que nunca llegó a entrar no tiene correo.
  const never = await s.profiles.add();
  assert.equal(never.ok, false);
  card = s.profiles.list().find((p) => p.id === never.id);
  assert.deepEqual([card.email, card.loggedIn], [null, false]);
});

test('el plan es el nombre que da Anthropic (Ultra), no el nivel de límites que dice auth status', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'informatica@ejemplo.invalid' } });
  const setPlan = (file, emailAddress, planDisplayName) => {
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...cfg, oauthAccount: { emailAddress, planDisplayName } }));
  };
  setPlan(path.join(s.principal, '.claude.json'), 'marketing@ejemplo.invalid', 'Ultra');
  await s.profiles.add();
  setPlan(path.join(s.root, 'cuenta-2', '.claude.json'), 'informatica@ejemplo.invalid', 'Ultra');
  await s.profiles.refresh();
  const byEmail = Object.fromEntries(s.profiles.list().map((p) => [p.email, [p.plan, p.planLabel]]));
  // auth status de las dos: max_20x (lo que pasó en real); el nombre del plan, Ultra.
  assert.deepEqual(byEmail, { 'marketing@ejemplo.invalid': ['max_20x', 'Ultra'], 'informatica@ejemplo.invalid': ['max_20x', 'Ultra'] });
  // Si lo guardado es de otra cuenta, no vale.
  setPlan(path.join(s.root, 'cuenta-2', '.claude.json'), 'otra@ejemplo.invalid', 'Pro');
  await s.profiles.refresh();
  assert.equal(s.profiles.list().find((p) => p.id === 'cuenta-2').planLabel, 'Ultra'); // se queda el de antes
});

test('el asistente: un intento a la vez, aviso al abrirse y cancelar sin borrar el perfil', async (t) => {
  const s = setup(t, { hold: ['cuenta-2'] });
  const adding = s.profiles.add({ key: 'intento-1' });
  // Un segundo clic mientras tanto no crea otro perfil.
  const twice = await s.profiles.add({ key: 'intento-2' });
  assert.deepEqual([twice.ok, twice.busy], [false, true]);
  await new Promise((r) => { setImmediate(r); });
  assert.equal(s.started.length, 1);
  assert.deepEqual([s.started[0].attempt, s.started[0].id], ['intento-1', 'cuenta-2']);
  assert.ok(s.started[0].until > Date.now() + 14 * 60 * 1000, 'se cancela solo a los 15 minutos');
  assert.equal(s.profiles.cancelLogin('intento-2'), false, 'cancelar otro intento no toca este');
  assert.equal(s.profiles.cancelLogin('intento-1'), true);
  const result = await adding;
  assert.deepEqual([result.ok, result.cancelled, result.id], [false, true, 'cuenta-2']);
  assert.deepEqual(s.killed, ['cuenta-2'], 'se cierra la ventana de Claude Code');
  // El perfil se queda (sin terminar de añadir) y se puede volver a intentar.
  const card = s.profiles.list().find((p) => p.id === 'cuenta-2');
  assert.deepEqual([card.email, card.loggedIn], [null, false]);
  assert.equal(s.profiles.list().length, 2);
  const retry = s.profiles.login('cuenta-2', { key: 'intento-3' });
  await new Promise((r) => { setImmediate(r); });
  s.release('cuenta-2', 'informatica@ejemplo.invalid');
  const again = await retry;
  assert.deepEqual([again.ok, again.email], [true, 'informatica@ejemplo.invalid']);
});

test('si la interfaz se cae o se cierra la app, el inicio de sesión en marcha se cancela', async (t) => {
  const s = setup(t, { hold: ['cuenta-2'] });
  const adding = s.profiles.add({ key: 'intento-1' });
  await new Promise((r) => { setImmediate(r); });
  assert.equal(typeof s.started[0].privateWindow, 'boolean');
  assert.equal(s.profiles.cancelAll(), true);
  assert.equal((await adding).cancelled, true);
  assert.equal(s.profiles.cancelAll(), false, 'ya no queda ninguno');
  // Y se puede empezar otro (no se queda «ocupado»).
  const next = s.profiles.login('cuenta-2', { key: 'intento-2', email: 'informatica@ejemplo.invalid' });
  await new Promise((r) => { setImmediate(r); });
  assert.deepEqual(s.calls.filter((c) => c.login).at(-1).args.slice(-2), ['--email', 'informatica@ejemplo.invalid'], 'al reintentar, la página viene con el correo pedido');
  s.release('cuenta-2', 'informatica@ejemplo.invalid');
  assert.equal((await next).ok, true);
});

test('si se cancela justo después de autorizar, la cuenta se queda', async (t) => {
  const s = setup(t, { hold: ['cuenta-2'] });
  const adding = s.profiles.add({ key: 'intento-1' });
  await new Promise((r) => { setImmediate(r); });
  s.authorize('cuenta-2', 'informatica@ejemplo.invalid');
  s.profiles.cancelLogin('intento-1');
  const result = await adding;
  assert.deepEqual([result.ok, result.email], [true, 'informatica@ejemplo.invalid']);
  assert.equal(s.profiles.list().find((p) => p.id === 'cuenta-2').loggedIn, true);
});

test('si se entra con otra cuenta que no es la pedida, se añade y se dice cuál', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'otra@ejemplo.invalid' } });
  const added = await s.profiles.add({ email: 'techsupport@ejemplo.invalid' });
  assert.equal(added.ok, true);
  assert.equal(added.reason, 'Cuenta añadida: otra@ejemplo.invalid (no techsupport@ejemplo.invalid).');
});

test('lo que se copia de .claude.json: solo lo que no es de la cuenta', () => {
  const out = seedConfig({ theme: 'light', oauthAccount: { a: 1 }, customApiKeyResponses: { approved: ['x'] }, projects: { p: { hasTrustDialogAccepted: true, lastSessionId: 's' } } }, { oauthAccount: { b: 2 } });
  assert.deepEqual(out, { oauthAccount: { b: 2 }, theme: 'light', projects: { p: { hasTrustDialogAccepted: true } } });
});

// Lanzado sin consola, el `claude auth login` de verdad se quedaba esperando sin abrir el navegador
// (0.42.0): ahora va en una ventana propia que abre PowerShell con Start-Process, que espera a que se cierre.
test('el inicio de sesión se abre en una ventana visible; la ruta y los argumentos no pasan por ningún intérprete', () => {
  const odd = String.raw`C:\Users\R&D %TEMP% (x)\npm\claude.cmd`;
  const args = ['auth', 'login', '--claudeai', '--email', "o'brien@ejemplo.com"];
  const cmd = loginCommand(odd, args, String.raw`C:\WINDOWS`);
  assert.equal(cmd.file, String.raw`C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe`);
  assert.match(cmd.args.at(-1), /Start-Process -FilePath \$env:CLAUDHOME_LOGIN_EXE -ArgumentList \(ConvertFrom-Json \$env:CLAUDHOME_LOGIN_ARGS\) -PassThru; \$p\.WaitForExit\(\)/);
  assert.ok(!/-Wait\b/.test(cmd.args.at(-1)), '-Wait esperaría también al navegador que abre Claude Code');
  assert.ok(!cmd.args.some((a) => a.includes('claude.cmd') || a.includes('brien')), 'ni la ruta ni el correo van en la línea de órdenes');
  assert.equal(cmd.env.CLAUDHOME_LOGIN_EXE, odd, 'la ruta llega tal cual, con & y %');
  assert.deepEqual(JSON.parse(cmd.env.CLAUDHOME_LOGIN_ARGS), args);
});

test('el correo para la página de inicio de sesión: sin espacios ni comillas dobles', () => {
  for (const ok of ['techsupport@hcmarbella.com', 'a.b+c_d-e@sub.ejemplo.es', "o'brien@ejemplo.com"]) assert.ok(EMAIL.test(ok), ok);
  for (const bad of ['a"b@x.com', 'a b@x.com', 'a@x', '@x.com', 'a@b.com --sso']) assert.ok(!EMAIL.test(bad), bad);
});

test('una cuenta caducada con el mismo correo no cuenta como repetida al entrar; la vieja queda marcada para quitarla', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'otra@ejemplo.invalid', 'cuenta-3': 'otra@ejemplo.invalid' } });
  assert.equal((await s.profiles.add()).ok, true);
  s.data.claudeProfiles = s.data.claudeProfiles.map((p) => ({ ...p, loggedIn: false })); // su sesión caducó
  const again = await s.profiles.add();
  assert.equal(again.ok, true);
  assert.equal(again.email, 'otra@ejemplo.invalid');
  // No se borra nada sola: la vieja dice que está repetida (la que se queda es la que tiene sesión).
  const old = s.profiles.list().find((p) => p.id === 'cuenta-2');
  assert.deepEqual([old.repeated, old.twin], [true, 'cuenta-3']);
  assert.ok(fs.existsSync(path.join(s.root, 'cuenta-2')));
  assert.ok(!s.profiles.list().find((p) => p.id === 'cuenta-3').repeated);
});

// Pasó en otro equipo: recién abierta la app aún no se sabía el correo de la principal, y la misma
// cuenta se añadió otra vez como tarjeta aparte.
test('aunque aún no se sepa el correo de la principal, entrar con ella se detecta como repetida', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'marketing@ejemplo.invalid' } });
  assert.equal(s.data.claudePrincipal, undefined); // sin refresh(): como al abrir la app
  const added = await s.profiles.add({ email: 'marketing@ejemplo.invalid' });
  assert.equal(added.ok, false);
  assert.match(added.reason, /Has entrado con marketing@ejemplo\.invalid, que ya está en ClaudHome/);
  assert.ok(!s.calls.some((c) => c.cfg === s.principal.toLowerCase() && c.args[1] === 'logout'), 'la principal no se toca');
  assert.ok(!s.profiles.list().some((p) => p.repeated));
});

test('una tarjeta repetida que ya estaba se marca y se quita sin tocar la principal; en uso, no', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid' } });
  await s.profiles.add();
  // Como en ese equipo: el perfil acabó con la misma cuenta que la principal (y en uso).
  s.loggedIn.set(path.join(s.root, 'cuenta-2').toLowerCase(), 'marketing@ejemplo.invalid');
  await s.profiles.refresh();
  s.profiles.setActive('cuenta-2');
  const cards = s.profiles.list();
  assert.deepEqual(cards.map((p) => [p.id, Boolean(p.repeated), p.twin || null]), [['principal', false, null], ['cuenta-2', true, 'principal']]);
  // En uso no se quita: la interfaz pasa antes a la otra y espera a que las sesiones la dejen.
  assert.equal((await s.profiles.remove('cuenta-2')).ok, false);
  assert.equal(s.profiles.setActive('principal').ok, true);
  assert.equal((await s.profiles.remove('cuenta-2')).ok, true);
  assert.equal(fs.existsSync(path.join(s.root, 'cuenta-2')), false);
  assert.ok(fs.existsSync(path.join(s.principal, 'projects', 'C--proyecto', 'conv.jsonl')));
  assert.ok(!s.calls.some((c) => c.cfg === s.principal.toLowerCase() && c.args[1] === 'logout'), 'la principal sigue con su sesión');
});

test('quitar nunca cierra ni borra una carpeta que no sea de las cuentas añadidas', async (t) => {
  const s = setup(t);
  s.data.claudeProfiles = [
    { id: 'cuenta-2', dir: s.principal, email: 'marketing@ejemplo.invalid', loggedIn: true },
    { id: 'cuenta-3', dir: path.join(s.dir, 'fuera', 'cuenta-3'), email: null, loggedIn: false },
  ];
  fs.mkdirSync(path.join(s.dir, 'fuera', 'cuenta-3'), { recursive: true });
  assert.equal((await s.profiles.remove('cuenta-2')).ok, true);
  assert.equal((await s.profiles.remove('cuenta-3')).ok, true);
  assert.ok(!s.calls.some((c) => c.args[1] === 'logout'), 'ningún logout');
  assert.ok(fs.existsSync(path.join(s.principal, '.credentials.json')) && fs.existsSync(path.join(s.dir, 'fuera', 'cuenta-3')));
  assert.deepEqual(s.profiles.list().map((p) => p.id), ['principal']);
});

test('quitar no toca la carpeta de otro perfil aunque el registro apunte a ella', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid' } });
  await s.profiles.add();
  s.data.claudeProfiles = [...s.data.claudeProfiles, { id: 'cuenta-4', dir: path.join(s.root, 'cuenta-2'), email: 'x@ejemplo.invalid', loggedIn: true }];
  assert.equal((await s.profiles.remove('cuenta-4')).ok, true);
  assert.ok(!s.calls.some((c) => c.args[1] === 'logout'), 'ningún logout');
  assert.ok(fs.existsSync(path.join(s.root, 'cuenta-2')), 'la carpeta de cuenta-2 sigue');
  assert.deepEqual(s.profiles.list().map((p) => p.id), ['principal', 'cuenta-2']);
});

test('si no se puede cerrar su sesión ni borrar su carpeta, no se dice que se ha cerrado', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid' }, logoutFails: true });
  await s.profiles.add();
  t.mock.method(require('../src/main/fs-tree'), 'removeTree', () => { throw Object.assign(new Error('ocupada'), { code: 'EBUSY' }); });
  const removed = await s.profiles.remove('cuenta-2');
  assert.equal(removed.ok, false);
  assert.match(removed.reason, /ni cerrar su sesión ni borrar su carpeta/);
  assert.equal(s.profiles.list().find((p) => p.id === 'cuenta-2').loggedIn, true);
});

test('al momento: una sesión cerrada fuera o una principal que cambió de cuenta dejan de contar como repetidas', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid' } });
  await s.profiles.add();
  s.loggedIn.set(path.join(s.root, 'cuenta-2').toLowerCase(), 'marketing@ejemplo.invalid');
  await s.profiles.refresh();
  assert.equal(s.profiles.list().find((p) => p.id === 'cuenta-2').repeated, true);
  // La principal entra con otra cuenta fuera de ClaudHome: cuenta-2 ya no es la misma.
  s.loggedIn.set(s.principal.toLowerCase(), 'otra@ejemplo.invalid');
  assert.equal((await s.profiles.recheck('cuenta-2')).find((p) => p.id === 'cuenta-2').repeated, undefined);
  // Y a una añadida se le cierra la sesión fuera: lo sabe al momento.
  s.loggedIn.delete(path.join(s.root, 'cuenta-2').toLowerCase());
  assert.equal((await s.profiles.recheck('cuenta-2')).find((p) => p.id === 'cuenta-2').loggedIn, false);
});

test('si no se puede borrar su carpeta, la tarjeta se queda para volver a probar', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid' } });
  await s.profiles.add();
  t.mock.method(require('../src/main/fs-tree'), 'removeTree', () => { throw Object.assign(new Error('ocupada'), { code: 'EBUSY' }); });
  const removed = await s.profiles.remove('cuenta-2');
  assert.equal(removed.ok, false);
  assert.match(removed.reason, /no se ha podido borrar su carpeta/);
  const card = s.profiles.list().find((p) => p.id === 'cuenta-2');
  assert.deepEqual([Boolean(card), card.loggedIn], [true, false]);
  // Una cuenta nueva no acaba en esa carpeta a medio borrar.
  t.mock.restoreAll();
  s.logins['cuenta-3'] = 'otra@ejemplo.invalid';
  assert.equal((await s.profiles.add()).id, 'cuenta-3');
});

test('al arrancar, lo leído antes de que una cuenta entre no deshace ese inicio de sesión', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid', 'cuenta-3': 'otra@ejemplo.invalid' }, hold: ['cuenta-2'], delay: { 'cuenta-3': 80 } });
  s.data.claudeProfiles = ['cuenta-2', 'cuenta-3'].map((id) => ({ id, dir: path.join(s.root, id), email: id === 'cuenta-2' ? 'techsupport@ejemplo.invalid' : 'otra@ejemplo.invalid', loggedIn: false }));
  s.loggedIn.set(path.join(s.root, 'cuenta-3').toLowerCase(), 'otra@ejemplo.invalid');
  const login = s.profiles.login('cuenta-2');
  await new Promise((r) => { setImmediate(r); });
  const refreshing = s.profiles.refresh(); // lee cuenta-2 sin sesión y se queda esperando a cuenta-3
  await new Promise((r) => { setTimeout(r, 20); });
  s.release('cuenta-2', 'techsupport@ejemplo.invalid');
  assert.equal((await login).ok, true);
  await refreshing;
  assert.equal(s.profiles.list().find((p) => p.id === 'cuenta-2').loggedIn, true);
  assert.equal(s.profiles.list().find((p) => p.id === 'cuenta-3').loggedIn, true);
});

test('si no se puede cerrar la sesión repetida, no se da por cerrada', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'marketing@ejemplo.invalid' }, logoutFails: true });
  await s.profiles.refresh();
  const added = await s.profiles.add();
  assert.equal(added.ok, false);
  assert.match(added.reason, /no se ha podido cerrar esa sesión repetida: quita la tarjeta nueva/);
});

test('un perfil añadido mientras se ponen al día los demás no se pierde', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid' } });
  const pending = s.profiles.refresh();
  await s.profiles.add();
  await pending;
  assert.ok(s.profiles.list().some((p) => p.id === 'cuenta-2'));
});

test('el plan: Ultra sale como Ultra aunque Claude Code diga max_20x en planTier; los Max, con su nivel', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'informatica@ejemplo.invalid' }, plans: { 'informatica@ejemplo.invalid': { subscriptionType: 'ultra', planTier: 'max_20x' } } });
  await s.profiles.refresh();
  await s.profiles.add();
  const plans = Object.fromEntries(s.profiles.list().map((p) => [p.email, p.plan]));
  assert.deepEqual(plans, { 'marketing@ejemplo.invalid': 'max_20x', 'informatica@ejemplo.invalid': 'ultra' });
});

// «Actividad» cuenta lo que hace cada pestaña con la cuenta con la que arrancó esa pestaña.
test('los ayudantes de una pestaña usan su cuenta aunque esté en uso otra; si esa cuenta ya no está, no preguntan', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid' } });
  await s.profiles.refresh();
  await s.profiles.add();
  const second = { CLAUDE_CONFIG_DIR: path.join(s.root, 'cuenta-2'), CLAUDE_CODE_REMOTE_MEMORY_DIR: s.principal };
  // En uso la principal; la pestaña sigue con la segunda (trabajaba al cambiar).
  assert.deepEqual(s.profiles.envOf('cuenta-2'), second);
  assert.deepEqual(s.profiles.envOf('principal'), {});
  assert.equal(s.profiles.setActive('cuenta-2').ok, true);
  assert.deepEqual(s.profiles.envOf('principal'), {}); // y al revés
  // Sin decir de quién (lo que no es de ninguna pestaña): la que está en uso.
  assert.deepEqual(s.profiles.envOf(undefined), second);
  assert.deepEqual(s.profiles.envOf(null), second);
  // Una cuenta que ya se quitó: sin entorno (lo de esa cuenta no sale por otra).
  assert.equal(s.profiles.envOf('cuenta-9'), null);
  assert.equal(s.profiles.has('cuenta-2'), true);
  assert.equal(s.profiles.has('principal'), true);
  assert.equal(s.profiles.has('cuenta-9'), false);
});

test('en main.js: los ayudantes preguntan con la cuenta que se les dice, y un arranque en marcha cuenta como uso de su cuenta', () => {
  const main = ['main.js', 'launch.js'].map((name) => fs.readFileSync(path.join(__dirname, '..', 'src', 'main', name), 'utf8')).join('\n').replace(/\r\n/g, '\n');
  // Sin entorno (la cuenta ya no está), haikuEnv no inventa otro.
  assert.match(main, /const haikuEnv = \(profile\) => \{\n\s+const own = profiles \? profiles\.envOf\(profile\) : \{\};\n\s+if \(!own\) return null;/);
  // Que un arranque en marcha cuente como uso de su cuenta, y no arranque con otra, lo prueba arranque-sesion.test.js.
  assert.match(main, /profiles\.inUse = \(id\) => \[\.\.\.startingWith\.values\(\)\]\.includes\(id\) \|\|/);
});

// Para saber si Claude Code dejará seguir una conversación con una cuenta (sessions.owner) hace falta el
// identificador de la cuenta de cada perfil: está en su .claude.json, junto al correo y el plan.
test('el identificador de la cuenta de cada perfil sale de lo que guarda Claude Code; sin sesión o sin perfil, nada', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'techsupport@ejemplo.invalid' } });
  await s.profiles.refresh();
  await s.profiles.add();
  const put = (dir, account) => {
    const file = path.join(dir, '.claude.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...json, oauthAccount: { ...(json.oauthAccount || {}), ...(account ? { accountUuid: account } : {}) } }));
  };
  assert.equal(s.profiles.accountOf('principal'), null); // aún no lo dice
  put(s.principal, 'aaaa-1111');
  put(path.join(s.root, 'cuenta-2'), 'bbbb-2222');
  assert.equal(s.profiles.accountOf('principal'), 'aaaa-1111');
  assert.equal(s.profiles.accountOf('cuenta-2'), 'bbbb-2222');
  assert.equal(s.profiles.accountOf('cuenta-9'), null);
  assert.equal(s.profiles.accountOf(undefined), null);
  // Solo el identificador: nada de lo que se copia ni se enseña lleva claves.
  assert.doesNotMatch(JSON.stringify(s.profiles.list()), /aaaa-1111|bbbb-2222/);
});
