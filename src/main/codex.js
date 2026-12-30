// Codex CLI: detecta si está instalado y con sesión de ChatGPT, y le pide imágenes.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { guardedEnv } = require('./git');
const { findProgram, onPath } = require('./programs');
const { execFile, spawn } = require('child_process');
const { localStamp } = require('./applog');
const { gate } = require('./codex-gate');
const { packageVersion } = require('./codex-update');
const { CODEX_EFFORT } = require('./models');
const { createCodexServer } = require('./codex-api');
const { keepTail, clipText } = require('./text');
const { AT_ONCE } = require('./mcp');

// El Codex abierto y compartido (codex-api.js): las consultas, las imágenes, la revisión y los límites van por él
// y, si no se puede usar (no arranca o no queda aislado), por el camino de antes (codex exec).
let server = null;
const useServer = (s) => { server = s; };
// El de la app: lanzado como los demás (sin intérprete con la instalación de npm y sin claves de API).
function startServer(log = () => {}) {
  server = createCodexServer({
    gate, log, authStamp: () => authStamp(),
    configText: () => { try { return fs.readFileSync(configPath(), 'utf8'); } catch { return ''; } },
    launch: (args) => {
      const exe = findCodex();
      if (!exe) return null;
      const l = launcher(exe);
      return spawn(l.command, [...l.prefix, ...args], { cwd: os.homedir(), env: reviewEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: l.shell });
    },
  });
  return server;
}
// La carpeta con su ruta completa (sin nombres abreviados de Windows), que es la que reconoce la zona protegida.
const realDir = (cwd) => { try { return fs.realpathSync.native(cwd); } catch { return cwd; } };

const IMAGE_FILE = /\.(png|jpe?g|webp)$/i;
const GENERATE_TIMEOUT = 5 * 60 * 1000;

let codexPath; // undefined = sin buscar todavía; null = no encontrado

function findCodex() {
  if (codexPath === undefined) codexPath = findProgram('codex');
  return codexPath;
}

// Un .cmd (instalación por npm) solo se puede lanzar a través del intérprete;
// los argumentos que se le pasan aquí nunca llevan texto del usuario.
const viaShell = (exe) => /\.(cmd|bat)$/i.test(exe);

// Cómo lanzar Codex. Con la instalación de npm, codex.cmd solo llama a node con su
// codex.js: se lanza eso directamente, sin cmd.exe. Así las rutas con espacios o de red
// (UNC) van tal cual y no se busca ningún programa en la carpeta del proyecto. Si no se
// encuentra, se usa el .cmd a través del intérprete.
function launcher(exe) {
  if (!viaShell(exe)) return { command: exe, prefix: [], shell: false };
  const script = path.join(path.dirname(exe), 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  const bundled = path.join(path.dirname(exe), 'node.exe');
  const node = fs.existsSync(bundled) ? bundled : onPath(process.platform === 'win32' ? 'node.exe' : 'node');
  if (node && fs.existsSync(script)) return { command: node, prefix: [script], shell: false };
  return { command: exe, prefix: [], shell: true };
}

// Todo lo que lanza Codex pasa por el cerrojo (codex-gate.js): espera si se está actualizando y
// queda contado hasta que se cierra, para no actualizarlo con él en marcha.
function run(exe, args, timeout) {
  return gate.pass(() => new Promise((resolve) => {
    const l = launcher(exe);
    gate.track(execFile(l.command, [...l.prefix, ...args], { encoding: 'utf8', windowsHide: true, timeout, shell: l.shell }, (error, stdout, stderr) => {
      resolve({ ok: !error, text: `${stdout || ''}\n${stderr || ''}` });
    }));
  }), { cancelled: () => ({ ok: false, text: '' }) }); // la actualización se alarga: como si no contestara
}

// Estado de Codex en este equipo:
//   mode 'chatgpt' → sesión iniciada con una suscripción de ChatGPT
//   mode 'apikey'  → sesión con clave de API (se factura aparte, no es la suscripción)
async function detect() {
  codexPath = undefined; // puede haberse instalado o desinstalado desde la última vez
  const exe = findCodex();
  if (!exe) return { installed: false, loggedIn: false, mode: null };
  const status = await run(exe, ['login', 'status'], 15000);
  const loggedIn = status.ok && /logged in/i.test(status.text) && !/not logged in/i.test(status.text);
  let mode = null;
  if (loggedIn) mode = /chatgpt/i.test(status.text) ? 'chatgpt' : 'apikey';
  // El asesor necesita poder lanzar Codex aislado (versiones recientes).
  const help = await run(exe, ['exec', '--help'], 15000);
  const advisor = help.ok && /--ignore-user-config/.test(help.text) && /--ignore-rules/.test(help.text);
  return { installed: true, loggedIn, mode, advisor, sandbox: sandboxConfigured(), version: viaShell(exe) ? packageVersion(path.dirname(exe)) : null };
}

// En Windows, Codex necesita su zona protegida configurada ([windows] sandbox en su
// config.toml) para poder ejecutar hasta un «git status»; sin ella, no lee el proyecto.
function sandboxConfigured() {
  if (process.platform !== 'win32') return true;
  try { return Boolean(userSetting(fs.readFileSync(path.join(codexHome(), 'config.toml'), 'utf8'), 'windows', 'sandbox')); } catch { return false; }
}

// ¿Ha podido Codex leer el proyecto? Se cuentan sus comandos: los rechazados por su zona
// protegida (líneas «ERROR … exec_command failed … blocked by policy» del registro) o que
// fallan con acceso denegado, frente a los que funcionan («succeeded in …» en una
// revisión; exit_code 0 en el registro JSON). No se miran frases sueltas: el contenido de un
// archivo leído (o un diff) puede decir «blocked by policy» sin que nada haya fallado.
// { blocked: no ha funcionado ninguno y alguno se ha denegado; partial: unos sí y otros no,
// que es habitual: Codex prueba otra vía y lee el proyecto igual }.
const DENIED = /blocked by policy|Access to the path [^\n]{0,400}? is denied|Acceso denegado|access is denied/i;
// El recuento, línea a línea mientras Codex trabaja: así no hace falta guardar toda su salida.
function accessCounter() {
  let failed = 0;
  let succeeded = 0;
  return {
    logLine(line) {
      if (/\bERROR\b.*exec_command failed/.test(line) && DENIED.test(line)) failed += 1;
      else if (/^\s*succeeded in \d+/.test(line)) succeeded += 1;
    },
    event(event) {
      const item = event && event.type === 'item.completed' && event.item;
      if (!item || item.type !== 'command_execution') return;
      if (item.exit_code === 0) succeeded += 1;
      else if (DENIED.test(String(item.aggregated_output || ''))) failed += 1;
    },
    report: () => ({ blocked: failed > 0 && succeeded === 0, partial: failed > 0 && succeeded > 0 }),
  };
}
// Un evento del registro JSON de `codex exec --json` (una línea), o null.
function jsonEvent(line) {
  const text = String(line).trim();
  if (!text.startsWith('{')) return null;
  try { return JSON.parse(text); } catch { return null; }
}
function accessReport(stdout, stderr) {
  const count = accessCounter();
  for (const line of String(stderr || '').split(/\r?\n/)) count.logLine(line);
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const event = jsonEvent(line);
    if (event) count.event(event);
  }
  return count.report();
}

// La salida de Codex no se guarda entera: un comando suyo puede volcar megas de texto.
const MAX_LINE = 8 * 1024 * 1024; // una línea más larga (una salida enorme) se salta entera
const MAX_TEXT = 4 * 1024 * 1024; // texto de una revisión: como mucho, lo último
const MAX_LOG = 256 * 1024; // registro de errores y progreso: solo lo último

// Va pasando las líneas completas de una salida a `onLine` sin acumularla.
function lineReader(onLine) {
  let rest = '';
  let skipping = false;
  return {
    push(chunk) {
      rest += chunk;
      let start = 0;
      let at;
      while ((at = rest.indexOf('\n', start)) >= 0) {
        if (skipping) skipping = false;
        else onLine(rest.slice(start, at).replace(/\r$/, ''));
        start = at + 1;
      }
      rest = rest.slice(start);
      if (rest.length > MAX_LINE) { rest = ''; skipping = true; }
    },
    end() {
      if (rest && !skipping) onLine(rest.replace(/\r$/, ''));
      rest = '';
      skipping = false;
    },
  };
}

// El último mensaje de Codex y su error, evento a evento.
// thread: la conversación de Codex de esta petición (lo dice al empezar); con ese nombre guarda la
// carpeta de sus imágenes.
function messageTracker() {
  let message = '';
  let failure = '';
  let thread = '';
  return {
    event(event) {
      if (event.type === 'thread.started' && typeof event.thread_id === 'string' && /^[\w-]{1,80}$/.test(event.thread_id)) thread = event.thread_id;
      if (event.type === 'item.completed' && event.item && event.item.type === 'agent_message') message = String(event.item.text || '');
      if (event.type === 'error' || event.type === 'turn.failed') failure = String(event.message || (event.error && event.error.message) || failure);
    },
    result: () => ({ message: message.trim(), failure, thread }),
  };
}

const configPath = () => path.join(codexHome(), 'config.toml');

const codexHome = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');

// La imagen más reciente que Codex haya guardado desde `since`. Codex las guarda todas juntas, cada
// una en la carpeta de su conversación: con `thread`, solo la de esa (la de esta petición); sin él,
// la de cualquiera, que puede ser de otra pestaña o de otro programa.
function newestGeneratedImage(since, thread = '') {
  const root = path.join(codexHome(), 'generated_images');
  let best = null;
  const consider = (file) => {
    if (!IMAGE_FILE.test(file)) return;
    let mtime;
    try { mtime = fs.statSync(file).mtimeMs; } catch { return; }
    if (mtime >= since && (!best || mtime > best.mtime)) best = { file, mtime };
  };
  if (thread) {
    try { for (const name of fs.readdirSync(path.join(root, thread))) consider(path.join(root, thread, name)); } catch { /* no ha guardado ninguna */ }
    return best ? best.file : null;
  }
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return null; }
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isFile()) { consider(full); continue; }
    let recent = false;
    try { recent = fs.statSync(full).mtimeMs >= since; } catch { /* carpeta borrada */ }
    if (!recent) continue; // hay miles de carpetas antiguas: solo se miran las tocadas ahora
    try { for (const name of fs.readdirSync(full)) consider(path.join(full, name)); } catch { /* sin acceso */ }
  }
  return best ? best.file : null;
}

// byPath: si tiene que contestar con la ruta (codex exec); por su servidor, la imagen llega sola.
function buildPrompt({ description, shape, transparent, byPath = true }) {
  const lines = [
    'Genera UNA sola imagen con tu herramienta de generación de imágenes y nada más.',
    '',
    'Descripción de la imagen:',
    description,
    '',
  ];
  if (shape) lines.push(`Proporción: ${shape}.`);
  if (transparent) lines.push('El fondo debe ser transparente.');
  lines.push(
    'No escribas código, no crees ni modifiques otros archivos y no pidas aclaraciones: si falta algún detalle, decídelo tú.',
    byPath ? 'Al terminar, responde únicamente con la ruta absoluta del archivo de imagen generado.' : 'Al terminar, responde únicamente «hecho».',
  );
  return lines.join('\n');
}

// Elige un nombre libre para no pisar un archivo que ya exista.
function freePath(wanted) {
  if (!fs.existsSync(wanted)) return wanted;
  const { dir, name, ext } = path.parse(wanted);
  for (let n = 2; n < 1000; n += 1) {
    const candidate = path.join(dir, `${name}-${n}${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  return wanted;
}

function resolveOutput(cwd, file) {
  let target = typeof file === 'string' && file.trim() ? file.trim() : `imagen-codex-${localStamp()}.png`;
  if (!path.isAbsolute(target)) target = path.join(cwd, target);
  if (!/\.png$/i.test(target)) target += '.png';
  target = path.normalize(target);
  // Solo dentro de la carpeta de la sesión: lo que haya que mover fuera lo hará
  // Claude con sus propias herramientas y permisos.
  const relative = path.relative(cwd, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`La imagen solo se puede guardar dentro de la carpeta de la sesión (${cwd}).`);
  }
  return freePath(target);
}

const drawing = new Set(); // las peticiones de imagen en marcha

// La imagen que manda el servidor de Codex, en bytes, o null si no es un PNG, un JPEG ni un WebP.
function imageBytes(base64) {
  const bytes = Buffer.from(String(base64 || ''), 'base64');
  const head = bytes.toString('latin1', 0, 12);
  return head.startsWith('\x89PNG') || head.startsWith('\xff\xd8\xff') || /^RIFF[^]{4}WEBP/.test(head) ? bytes : null;
}

// Por su servidor: cada imagen llega en el aviso de su conversación, así que no hay que buscarla ni puede
// ser la de otra pestaña. Devuelve null si el servidor no se puede usar (y no se ha gastado nada).
async function drawByServer({ prompt, workDir, target, signal, timeout }) {
  if (!server) return null;
  const result = await server.draw({ cwd: realDir(workDir), prompt, effort: CODEX_EFFORT, signal, timeout });
  if (result.unavailable) return null;
  if (result.aborted) throw new Error('Se ha cancelado la petición de la imagen.');
  // Si ya la había mandado, vale aunque luego se quede sin tiempo o falle al despedirse.
  const bytes = imageBytes(result.image);
  if (!bytes) {
    if (result.timedOut) throw tooSlow(timeout);
    throw new Error(`Codex no ha generado ninguna imagen. ${result.failure || result.message || 'No ha dicho por qué.'}`.slice(0, 800));
  }
  try {
    const final = freePath(target); // por si alguien creó ese archivo mientras tanto
    fs.mkdirSync(path.dirname(final), { recursive: true });
    fs.writeFileSync(final, bytes);
    return { path: final };
  } catch (err) {
    throw new Error(`La imagen se generó pero no se pudo guardar en su destino: ${err.message}`, { cause: err });
  }
}
const tooSlow = (timeout) => new Error(`Codex ha tardado más de ${Math.round(timeout / 60000)} minutos y se ha cancelado la petición.`);

// Pide una imagen a Codex y la guarda en la carpeta de la sesión: por su servidor o, si no se puede, con
// codex exec, que la deja en su carpeta y hay que copiarla. Se para como todo lo de Codex
// (runCodex): con `signal`, si tarda demasiado o al cerrar la app.
// Devuelve { path } o lanza un error con un mensaje explicable al usuario.
async function generateImage({ description, shape, transparent, file, cwd, workDir, signal = null, timeout = GENERATE_TIMEOUT }) {
  if (!findCodex()) throw new Error('Codex no está instalado en este equipo.');
  if (typeof description !== 'string' || !description.trim()) throw new Error('Falta la descripción de la imagen.');
  const target = resolveOutput(cwd, file); // se comprueba antes de gastar una generación
  fs.mkdirSync(workDir, { recursive: true });
  const asked = { description: description.trim(), shape, transparent };
  const drawn = await drawByServer({ prompt: buildPrompt({ ...asked, byPath: false }), workDir, target, signal, timeout });
  if (drawn) return drawn;
  const started = Date.now() - 2000; // margen por la resolución del reloj del disco
  // La petición va por la entrada estándar («-»): así no hay límites ni comillas que escapar.
  // --ephemeral: no deja la petición en el historial de sesiones de Codex.
  // --sandbox read-only: Codex no puede cambiar nada del equipo; la imagen la guarda él en su carpeta.
  // La carpeta de trabajo, como directorio (con -C, una ruta con espacios se partiría en cmd.exe).
  // ¿Hay otra petición de imagen a la vez (otra pestaña)? Importa si Codex no dice de qué conversación es la suya.
  const mine = { shared: drawing.size > 0 };
  for (const other of drawing) other.shared = true;
  drawing.add(mine);
  let result;
  try {
    result = await runCodex({
      // Razonando en medio, como todo lo que ClaudHome pide a Codex (models.js); el modelo, el de Codex.
      args: ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '--json', '-c', `model_reasoning_effort="${CODEX_EFFORT}"`, '-'],
      cwd: workDir, stdin: buildPrompt(asked), signal, timeout, json: true,
    });
  } finally { drawing.delete(mine); }
  if (result.timedOut) throw tooSlow(timeout);
  if (result.aborted) throw new Error('Se ha cancelado la petición de la imagen.');
  // La imagen de esta petición: la que nombra Codex al contestar o, si no la nombra, la que haya
  // dejado en la carpeta de su conversación. Nunca «la más reciente de todas», que con dos pestañas
  // pidiendo a la vez puede ser la de la otra; solo si Codex no dice qué conversación es y además
  // no había otra petición en marcha.
  const named = result.message.replace(/^["'`]+|["'`]+$/g, '');
  let source = IMAGE_FILE.test(named) && fs.existsSync(named) ? named : null;
  const unsure = !source && !result.thread && mine.shared;
  if (!source && !unsure) source = newestGeneratedImage(started, result.thread);
  if (!source) {
    const reason = unsure ? 'Había otra imagen pidiéndose a la vez y no se sabe de qué petición es cada una: vuelve a pedirla.'
      : result.failure || result.message || result.log.trim().split(/\r?\n/).slice(-3).join(' ') || `Codex terminó con el código ${result.code}.`;
    throw new Error(`Codex no ha generado ninguna imagen. ${reason}`.slice(0, 800));
  }
  try {
    const final = freePath(target); // por si alguien creó ese archivo mientras tanto
    fs.mkdirSync(path.dirname(final), { recursive: true });
    fs.copyFileSync(source, final);
    return { path: final };
  } catch (err) {
    throw new Error(`La imagen se generó (${source}) pero no se pudo copiar a su destino: ${err.message}`, { cause: err });
  }
}

// La herramienta tal como la ve Claude en sus sesiones.
const IMAGE_TOOL = {
  name: 'generar_imagen',
  description: 'Genera una imagen nueva (ilustración, icono, logotipo, foto, textura, sprite, maqueta de pantalla…) '
    + 'con la suscripción de Codex del usuario y la guarda como PNG dentro de la carpeta de la sesión. '
    + 'Suele tardar entre 20 y 90 segundos. Devuelve la ruta del archivo; ábrelo con Read si necesitas ver el resultado. '
    + 'Cada llamada consume una generación del plan de Codex del usuario: úsala cuando haga falta una imagen de verdad, no para probar. '
    + 'Si necesitas varias, pídelas todas en el mismo mensaje: se dibujan a la vez.',
  annotations: AT_ONCE,
  inputSchema: {
    type: 'object',
    properties: {
      descripcion: {
        type: 'string',
        description: 'Qué debe mostrar la imagen: sujeto, estilo, colores, composición y cualquier texto que deba aparecer escrito.',
      },
      archivo: {
        type: 'string',
        description: 'Dónde guardarla, relativo a la carpeta de la sesión (por ejemplo "assets/portada.png"). Si se omite, se guarda como imagen-codex-<fecha>.png. No sobrescribe: si el archivo existe, se añade un número al nombre.',
      },
      formato: {
        type: 'string',
        enum: ['cuadrada', 'horizontal', 'vertical'],
        description: 'Proporción de la imagen.',
      },
      fondo_transparente: {
        type: 'boolean',
        description: 'true para pedir la imagen con fondo transparente.',
      },
    },
    required: ['descripcion'],
  },
};

// ── Revisión de código, segunda opinión y crítica de planes ──────────
// `codex exec review --uncommitted` revisa los cambios sin confirmar de un repositorio git:
// en solo lectura, sin pedir aprobaciones y sin guardar la sesión (--ephemeral), con el
// proveedor de OpenAI y sin claves de API del entorno. Que la sesión sea la de ChatGPT se
// comprueba justo antes (chatgptLogin).
// Devuelve { ok, code, text (lo que escribe al final: el veredicto y los hallazgos), log
// (todo lo demás, para el registro), seconds, aborted }.
const REVIEW_TIMEOUT = 12 * 60 * 1000;
// Entorno para Codex al revisar: sin claves de API (así usa la cuenta de ChatGPT y no
// factura aparte) y sin buscar programas en la carpeta del proyecto (codex.cmd lanza
// «node» sin ruta). Tampoco lleva otras credenciales del entorno (la de OpenRouter del escudo, las de
// GitHub, AWS, npm…): en solo lectura, Codex podría leerlas con una orden y citarlas a OpenAI (lo vio la
// revisión de seguridad del 2026-12-16). Codex no necesita ninguna: usa la sesión de ChatGPT de auth.json.
const SECRET_ENV = /^(?:OPENAI_API_KEY|CODEX_API_KEY|OPENROUTER_API_KEY|ANTHROPIC_API_KEY|GOOGLE_APPLICATION_CREDENTIALS|AWS_[A-Z0-9_]*|AZURE_[A-Z0-9_]*(?:KEY|SECRET|PASSWORD|TOKEN)[A-Z0-9_]*|[A-Z0-9_]*(?:_API_KEY|_APIKEY|_SECRET|_SECRET_KEY|_TOKEN|_PASSWORD|_PASSWD|_PWD)|GH_TOKEN|GITHUB_TOKEN|NPM_TOKEN|HF_TOKEN)$/i;
function reviewEnv() {
  const env = guardedEnv(); // el git que lanza, con las mismas protecciones que el de la app (git.js)
  for (const key of Object.keys(env)) if (SECRET_ENV.test(key)) delete env[key];
  return env;
}

// ¿Tiene Codex ahora mismo la sesión de ChatGPT? Se mira justo antes de cada revisión.
function chatgptLogin() {
  const exe = findCodex();
  if (!exe) return Promise.resolve(false);
  return gate.pass(() => new Promise((resolve) => {
    const l = launcher(exe);
    gate.track(execFile(l.command, [...l.prefix, 'login', 'status'], { encoding: 'utf8', windowsHide: true, timeout: 15000, shell: l.shell, env: reviewEnv() }, (error, stdout, stderr) => {
      const text = `${stdout || ''}\n${stderr || ''}`;
      resolve(!error && /logged in/i.test(text) && !/not logged in/i.test(text) && /chatgpt/i.test(text));
    }));
  }), { cancelled: () => false });
}
const activeRuns = new Set(); // cómo parar cada ejecución de Codex en marcha
// Codex como asesor, aislado: sin la configuración del usuario (sus servidores MCP, que no
// respetan el modo solo lectura) y sin las funciones que actúan fuera de él.
const OFF_FEATURES = ['computer_use', 'browser_use', 'browser_use_external', 'in_app_browser', 'apps', 'image_generation'];
const ISOLATED = ['--ignore-user-config', '--ignore-rules', ...OFF_FEATURES.flatMap((f) => ['-c', `features.${f}=false`])];
// Un ajuste de texto de config.toml (section null: fuera de cualquier [tabla]), o null.
function userSetting(text, section, key) {
  let current = null;
  for (const line of String(text).split(/\r?\n/)) {
    const table = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (table) { current = table[1].trim(); continue; }
    if (current !== section) continue;
    const m = new RegExp(`^\\s*${key}\\s*=\\s*"([\\w-]+)"`).exec(line);
    if (m) return m[1];
  }
  return null;
}

// Sin la configuración del usuario se pierden dos ajustes que hacen falta: dónde guarda su
// sesión (cli_auth_credentials_store) y la zona protegida de Windows ([windows] sandbox, sin
// la cual Codex bloquea hasta un «git status» y no puede leer el proyecto). Se pasan esos dos.
function isolation() {
  let text = '';
  try { text = fs.readFileSync(path.join(codexHome(), 'config.toml'), 'utf8'); } catch { /* sin config.toml */ }
  const args = [...ISOLATED];
  const store = userSetting(text, null, 'cli_auth_credentials_store');
  if (store) args.push('-c', `cli_auth_credentials_store="${store}"`);
  const sandbox = userSetting(text, 'windows', 'sandbox');
  if (sandbox) args.push('-c', `windows.sandbox="${sandbox}"`);
  return args;
}

// Lanza Codex con estos argumentos y, si se da, este texto por la entrada estándar.
// Siempre sin claves de API del entorno; se para con `signal`, al pasar `timeout` o al
// cerrar la app (stopReviews). Devuelve { ok, code, text (salida), log (errores y
// progreso, solo lo último), seconds, aborted, timedOut, blocked, partial }. Con `json` (codex exec --json)
// la salida se lee evento a evento y no se guarda: `text` queda vacío y se devuelven `message`
// (el último mensaje de Codex) y `failure` (su error).
// Si Codex se está actualizando, espera a que acabe (codex-gate.js): lo esperado cuenta en su plazo,
// que es el que conocen los avisos de Claude Code, y se puede cancelar. Si la actualización se
// alarga, no se lanza: se dice.
const NONE = { ok: false, code: null, text: '', log: '', message: '', failure: '', seconds: 0, aborted: false, timedOut: false };
const UPDATING = 'Codex se está actualizando y tarda más de lo normal. Vuelve a intentarlo dentro de unos minutos.';
function runCodex(options) {
  return gate.pass((waited) => startCodex({ ...options, timeout: Math.max(1000, options.timeout - waited) }), {
    signal: options.signal || null,
    cancelled: () => ({ ...NONE, aborted: true }),
    late: () => ({ ...NONE, failure: UPDATING, log: UPDATING }),
  });
}
function startCodex({ args, cwd, stdin = null, signal = null, timeout, json = false }) {
  return new Promise((resolve) => {
    const start = Date.now();
    const exe = findCodex();
    if (!exe) { resolve({ ...NONE, log: 'Codex no está instalado.' }); return; }
    if (signal && signal.aborted) { resolve({ ...NONE, aborted: true }); return; }
    const l = launcher(exe);
    // La ruta completa (sin nombres abreviados de Windows), que es la que la zona protegida reconoce.
    let dir = cwd;
    try { dir = fs.realpathSync.native(cwd); } catch { /* se usa tal cual */ }
    const child = gate.track(spawn(l.command, [...l.prefix, ...args], { cwd: dir, env: reviewEnv(), stdio: [stdin === null ? 'ignore' : 'pipe', 'pipe', 'pipe'], windowsHide: true, shell: l.shell }));
    let text = '';
    let log = '';
    let settled = false;
    let aborted = false;
    let timedOut = false;
    // Con un .cmd, lo que corre es cmd.exe: hay que terminar también lo que lanzó.
    const kill = () => {
      try {
        if (process.platform === 'win32' && child.pid) execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
        else child.kill();
      } catch { /* ya había salido */ }
    };
    const access = accessCounter();
    const tracker = json ? messageTracker() : null;
    const out = lineReader((line) => {
      const event = jsonEvent(line);
      if (event) { tracker.event(event); access.event(event); }
    });
    const err = lineReader((line) => access.logLine(line));
    const finish = (result) => {
      if (settled) return;
      settled = true;
      activeRuns.delete(stop);
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (json) out.end();
      err.end();
      resolve({ ...result, ...(tracker ? tracker.result() : {}), ...access.report(), seconds: Math.round((Date.now() - start) / 1000), aborted, timedOut });
    };
    const onAbort = () => { aborted = true; kill(); };
    const stop = () => onAbort();
    activeRuns.add(stop);
    const timer = setTimeout(() => { timedOut = true; kill(); log += '\n[ClaudHome] Codex ha tardado demasiado y se ha cancelado'; }, timeout);
    if (signal) {
      if (signal.aborted) { onAbort(); } else signal.addEventListener('abort', onAbort);
    }
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (json) out.push(chunk);
      else text = keepTail(text + chunk, MAX_TEXT);
    });
    child.stderr.on('data', (chunk) => {
      err.push(chunk);
      log = keepTail(log + chunk, MAX_LOG);
    });
    child.on('error', (error) => finish({ ok: false, code: null, text, log: `${log}\nNo se pudo ejecutar Codex: ${error.message}` }));
    child.on('close', (code) => finish({ ok: code === 0 && !aborted, code, text, log }));
    if (stdin !== null) {
      child.stdin.on('error', () => { /* Codex cerró la entrada antes de tiempo */ });
      child.stdin.end(stdin);
    }
  });
}

async function reviewChanges({ cwd, model, effort, signal, timeout = REVIEW_TIMEOUT }) {
  if (server) {
    const result = await server.review({ cwd: realDir(cwd), model, effort, signal, timeout });
    if (!result.unavailable) return result;
  }
  const args = ['exec', 'review', '--uncommitted', '--ephemeral', ...isolation(),
    '-c', 'history.persistence="none"', '-c', 'sandbox_mode="read-only"', '-c', 'model_provider="openai"'];
  // review_model manda sobre model en las revisiones: se fijan los dos.
  if (model) args.push('-c', `model="${model}"`, '-c', `review_model="${model}"`);
  if (effort) args.push('-c', `model_reasoning_effort="${effort}"`);
  return runCodex({ args, cwd, signal, timeout }); // ya trae blocked y partial (de su registro)
}

// ── Límites de uso de la cuenta ──────────────────────────────────────
// Huella de la sesión guardada de Codex (cambia al iniciar sesión con otra cuenta), para
// no mostrar el uso de una cuenta como si fuera de otra. null si no se sabe.
function authStamp() {
  try { return fs.statSync(path.join(codexHome(), 'auth.json')).mtimeMs; } catch { return null; }
}

// Lo que lleva gastado el plan de ChatGPT en Codex, sin gastar nada: se le pregunta a
// «codex app-server» por su protocolo (JSON-RPC por la entrada estándar) con
// account/rateLimits/read, y se cierra. Tarda alrededor de un segundo.

// De la respuesta de account/rateLimits/read: { pct, resetsAt (ms), windowMins, plan,
// reached, other } (other: la otra ventana, si la hay) o null.
function limitsFrom(result) {
  const limits = result && (result.rateLimits || (result.rateLimitsByLimitId && result.rateLimitsByLimitId.codex));
  if (!limits) return null;
  const windows = [limits.primary, limits.secondary].filter((w) => w && Number.isFinite(w.usedPercent));
  if (!windows.length) return null;
  // La ventana semanal si la hay; si no, la más larga.
  const main = windows.find((w) => w.windowDurationMins === 10080) || windows.reduce((a, b) => ((b.windowDurationMins || 0) > (a.windowDurationMins || 0) ? b : a));
  const other = windows.find((w) => w !== main) || null;
  const toWindow = (w) => ({ pct: w.usedPercent, resetsAt: Number.isFinite(w.resetsAt) ? w.resetsAt * 1000 : null, windowMins: w.windowDurationMins || null });
  const reached = Boolean(limits.rateLimitReachedType) || result.ordinaryUsageAllowed === false;
  // La ventana agotada (la que llega al 100 %), para decir cuándo se renueva esa y no otra;
  // si hay varias, la que se renueva más tarde (hasta entonces no se puede usar).
  const full = reached
    ? windows.filter((w) => w.usedPercent >= 100).sort((a, b) => (b.resetsAt || 0) - (a.resetsAt || 0))[0] || null
    : null;
  return {
    ...toWindow(main),
    plan: limits.planType || null,
    reached,
    reachedWindow: full ? toWindow(full) : null,
    other: other ? toWindow(other) : null,
  };
}

const killTree = (child, viaCmd) => {
  try {
    if (viaCmd && process.platform === 'win32' && child.pid) execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    else child.kill();
  } catch { /* ya había salido */ }
};

async function readLimits(timeout = 15000) {
  if (server) {
    const result = await server.request('account/rateLimits/read', undefined, timeout);
    if (result) return limitsFrom(result);
  }
  return gate.pass(() => new Promise((resolve) => {
    const exe = findCodex();
    if (!exe) { resolve(null); return; }
    const l = launcher(exe);
    let child;
    try {
      child = gate.track(spawn(l.command, [...l.prefix, 'app-server'], { cwd: os.homedir(), env: reviewEnv(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, shell: l.shell }));
    } catch { resolve(null); return; }
    let buf = '';
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      activeRuns.delete(stopRead);
      try { child.stdin.end(); } catch { /* ya cerrada */ }
      killTree(child, true); // también lo que lance (con npm, node lanza el Codex nativo)
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeout);
    const stopRead = () => finish(null); // al cerrar la app (stopReviews)
    activeRuns.add(stopRead);
    const send = (msg) => { try { child.stdin.write(`${JSON.stringify(msg)}\n`); } catch { finish(null); } };
    child.on('error', () => finish(null));
    child.on('close', () => finish(null));
    child.stdin.on('error', () => finish(null));
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > 1024 * 1024) { finish(null); return; }
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === 1) {
          if (msg.error) { finish(null); return; }
          send({ method: 'initialized' });
          send({ id: 2, method: 'account/rateLimits/read' }); // sin parámetros: las versiones antiguas no los admiten
        } else if (msg.id === 2) {
          finish(msg.error ? null : limitsFrom(msg.result));
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'claudhome', version: '1' } } });
  }), { cancelled: () => null });
}

// Para todo lo de Codex en marcha (al cerrar la app).
function stopReviews() {
  for (const stop of [...activeRuns]) stop();
  if (server) server.close();
}

// ── Segunda opinión ──────────────────────────────────────────────────
// Codex como asesor de Claude: lee el proyecto en solo lectura y responde a lo que Claude
// le plantea (código, seguridad, planes, flujos de trabajo, un problema que no sale…).
// Nunca cambia nada: opina, y quien decide y actúa es Claude.
const ANSWER_TIMEOUT = 9 * 60 * 1000; // por debajo de lo que espera el hook de los planes (hooks.js)
const MAX_PROMPT = 60000;
const SCOPES = { codigo: 'código', seguridad: 'seguridad', plan: 'plan o enfoque', flujo: 'flujo de trabajo', problema: 'un problema sin resolver', otro: 'otro' };

// Lo que se le pide a Codex cuando Claude quiere una segunda opinión.
function opinionPrompt({ question, scope, files }) {
  const list = (Array.isArray(files) ? files : []).filter((f) => typeof f === 'string' && f.trim()).slice(0, 30);
  return [
    'Eres el asesor de Claude Code, otro agente que trabaja en este mismo proyecto, y te pide una segunda opinión.',
    'Trabajas en solo lectura: lee los archivos y haz las consultas que necesites para entender el proyecto, pero no cambies nada.',
    `Ámbito: ${SCOPES[scope] || SCOPES.otro}.`,
    `Lo que te plantea Claude:\n${clipText(String(question).trim(), MAX_PROMPT)}`,
    list.length ? `Archivos que Claude considera relevantes:\n${list.map((f) => `- ${f}`).join('\n')}` : '',
    'Da tu análisis con independencia: qué harías tú y por qué, riesgos o puntos ciegos, alternativas, y en qué discrepas del planteamiento de Claude.',
    'Sé concreto (archivos, funciones, líneas, comandos) y responde en español, en menos de 600 palabras.',
  ].filter(Boolean).join('\n\n');
}

// Lo que se le pide a Codex para criticar un plan antes de que el usuario lo vea.
function planPrompt({ request, plan }) {
  return [
    'Eres el segundo revisor de Claude Code, otro agente que trabaja en este mismo proyecto. Claude ha preparado el plan de abajo y todavía no se lo ha presentado al usuario.',
    'Trabajas en solo lectura: lee los archivos que necesites para comprobar el plan contra el proyecto real, pero no cambies nada.',
    request ? `Petición del usuario:\n${clipText(String(request).trim(), 4000)}` : '',
    `Plan de Claude:\n${clipText(String(plan).trim(), MAX_PROMPT)}`,
    'Critícalo con independencia: riesgos, pasos que faltan o sobran, supuestos que no se cumplen en este proyecto, alternativas mejores y cuestiones de seguridad si las hay.',
    'Sé concreto (archivos, funciones, comandos) y breve: como mucho 500 palabras, en español. Si el plan te parece bien, dilo y señala solo lo que mejorarías.',
  ].filter(Boolean).join('\n\n');
}

// Del registro de eventos de `codex exec --json`: el último mensaje de Codex y el error, si lo hubo.
function lastAgentMessage(stdout) {
  const tracker = messageTracker();
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const event = jsonEvent(line);
    if (event) tracker.event(event);
  }
  return tracker.result();
}

// Pide a Codex una respuesta en solo lectura, en la carpeta del proyecto. Devuelve lo de
// runCodex con `text` = la respuesta de Codex y `failure` = su error, si lo hubo.
async function askCodex({ cwd, prompt, model, effort, signal, timeout = ANSWER_TIMEOUT }) {
  if (server) {
    const result = await server.ask({ cwd: realDir(cwd), prompt, model, effort, signal, timeout });
    if (!result.unavailable) return { ...result, ok: result.ok && Boolean(result.message), text: result.message };
  }
  // La carpeta va solo como directorio de trabajo: con -C y una ruta abreviada de Windows
  // (C:\Users\NOMBRE~1\…), la zona protegida le niega a Codex la lectura del proyecto.
  const args = ['exec', '--sandbox', 'read-only', '--ephemeral', '--skip-git-repo-check', '--json', ...isolation(),
    '-c', 'history.persistence="none"', '-c', 'model_provider="openai"'];
  if (model) args.push('-c', `model="${model}"`);
  if (effort) args.push('-c', `model_reasoning_effort="${effort}"`);
  args.push('-'); // la petición, por la entrada estándar: sin límites ni comillas que escapar
  // Las salidas de sus comandos van en el registro JSON (stdout): runCodex cuenta ahí los bloqueos.
  const result = await runCodex({ args, cwd, stdin: prompt, signal, timeout, json: true });
  return { ...result, ok: result.ok && Boolean(result.message), text: result.message };
}

// La herramienta tal como la ve Claude en sus sesiones.
const OPINION_TOOL = {
  name: 'segunda_opinion',
  description: 'Pide a Codex (OpenAI, su modelo más capaz, con razonamiento medio) una segunda opinión independiente. '
    + 'Codex es tu asesor en este proyecto: puede leer sus archivos, pero no cambia nada. '
    + 'Úsala ante decisiones importantes (arquitectura, enfoque de una tarea grande, cambios de seguridad o de infraestructura), '
    + 'y cuando prepares un plan para una tarea grande fuera del modo planificación: pídela con ámbito «plan» antes de empezar a ejecutarlo '
    + '(en modo planificación no hace falta: ClaudHome ya se lo envía a Codex al presentarlo), '
    + 'cuando lleves varios intentos sin resolver un problema, o cuando el usuario te la pida. No la uses para cosas sencillas. '
    + 'Tarda entre medio minuto y varios minutos y gasta del plan de ChatGPT del usuario. '
    + 'Devuelve su análisis: compáralo con el tuyo y dale al usuario una sola recomendación, señalando en qué coincidís y en qué no.',
  annotations: AT_ONCE,
  inputSchema: {
    type: 'object',
    properties: {
      pregunta: {
        type: 'string',
        description: 'Qué quieres que analice: el problema, la decisión o el plan, con el contexto necesario, lo que ya has pensado o probado y tu propuesta. Sin claves ni contraseñas.',
      },
      ambito: {
        type: 'string',
        enum: Object.keys(SCOPES),
        description: 'De qué trata: codigo, seguridad, plan, flujo (de trabajo), problema (algo que no sale) u otro.',
      },
      archivos: {
        type: 'array',
        items: { type: 'string' },
        description: 'Rutas de los archivos más relevantes, para que Codex empiece por ellos.',
      },
    },
    required: ['pregunta'],
  },
};

// Los hallazgos de una revisión: «- [P1] Título — ruta:líneas» y su explicación sangrada.
function parseReview(text) {
  const out = { summary: '', findings: [] };
  const raw = String(text || '').replace(/\r/g, '');
  // El resumen va antes del encabezado («Review comment:», «Full review comments:») o del primer hallazgo.
  const end = raw.search(/^(?:(?:Full )?review comments?:\s*$|- \[P\d\])/im);
  out.summary = (end >= 0 ? raw.slice(0, end) : raw).trim();
  let current = null;
  for (const line of raw.split('\n')) {
    const head = /^- \[P(\d)\]\s+(.+?)(?:\s+[—-]\s+(\S.*))?$/.exec(line);
    if (head) {
      current = { priority: Number(head[1]), title: head[2].trim(), location: (head[3] || '').trim(), body: '' };
      out.findings.push(current);
    } else if (current && /^\s+\S/.test(line)) {
      current.body = `${current.body} ${line.trim()}`.trim();
    }
  }
  return out;
}

module.exports = {
  detect, findCodex, generateImage, IMAGE_TOOL, reviewChanges, parseReview, stopReviews, chatgptLogin,
  askCodex, opinionPrompt, planPrompt, lastAgentMessage, lineReader, OPINION_TOOL, SCOPES, ISOLATED, launcher, userSetting,
  ANSWER_TIMEOUT, GENERATE_TIMEOUT, reviewEnv, readLimits, limitsFrom, authStamp, accessReport, sandboxConfigured, configPath,
  useServer, startServer,
  get server() { return server; },
};
