// Perfiles de Claude Code (src/main/profiles.js): una cuenta por carpeta de configuración, con el
// contexto compartido con el principal. Con carpetas de mentira y un «claude» de mentira: nunca se
// toca el inicio de sesión real.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { createProfiles, seedConfig, SHARED } = require('../src/main/profiles');
const { tempDir } = require('./helpers');

// El principal (con sus conversaciones, ajustes y .claude.json) y un «claude» que contesta según la
// carpeta de configuración de cada orden.
// Una marca que no debe aparecer en el perfil (se monta al ejecutar: no es una clave de verdad).
const MARK = ['NO', 'SE', 'COPIA'].join('-');

function setup(t, { logins = {} } = {}) {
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
    if (args[1] === 'logout') { loggedIn.delete(cfg); return { code: 0, stdout: '' }; }
    const email = loggedIn.get(cfg);
    return { code: 0, stdout: JSON.stringify(email ? { loggedIn: true, authMethod: 'claude.ai', email, planTier: 'max_20x', orgName: 'Org' } : { loggedIn: false }) };
  };
  // La ventana del inicio de sesión: «inicia sesión» con la cuenta que se diga para esa carpeta.
  const open = (exe, args, opts) => {
    const child = new EventEmitter();
    child.kill = () => {};
    const cfg = opts.env.CLAUDE_CONFIG_DIR.toLowerCase();
    calls.push({ args, cfg, login: true });
    setImmediate(() => {
      const email = logins[path.basename(cfg)];
      if (email) loggedIn.set(cfg, email);
      child.emit('exit', email ? 0 : 1);
    });
    return child;
  };
  const root = path.join(dir, 'cuentas');
  const profiles = createProfiles({ store, findClaude: () => 'claude.exe', env: () => ({}), root, run, open });
  return { dir, principal, root, profiles, data, calls };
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
  assert.deepEqual(s.profiles.envFor(), { CLAUDE_CONFIG_DIR: path.join(s.root, 'cuenta-2') });
  assert.equal(s.data.claudeProfile, 'cuenta-2');
  assert.equal(s.profiles.setActive('no-existe').ok, false);
  assert.equal(s.profiles.setActive('principal').ok, true);
  // Una cuenta en la que no se llegó a iniciar sesión no se puede usar.
  const failed = await s.profiles.add(); // cuenta-3: la ventana se cierra sin iniciar sesión
  assert.equal(failed.ok, false);
  assert.equal(s.profiles.setActive('cuenta-3').ok, false);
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

test('si se entra con una cuenta que ya está, se dice', async (t) => {
  const s = setup(t, { logins: { 'cuenta-2': 'marketing@ejemplo.invalid' } });
  await s.profiles.refresh();
  const added = await s.profiles.add();
  assert.equal(added.ok, true);
  assert.match(added.reason, /ya está en otro perfil/);
});

test('lo que se copia de .claude.json: solo lo que no es de la cuenta', () => {
  const out = seedConfig({ theme: 'light', oauthAccount: { a: 1 }, customApiKeyResponses: { approved: ['x'] }, projects: { p: { hasTrustDialogAccepted: true, lastSessionId: 's' } } }, { oauthAccount: { b: 2 } });
  assert.deepEqual(out, { oauthAccount: { b: 2 }, theme: 'light', projects: { p: { hasTrustDialogAccepted: true } } });
});
