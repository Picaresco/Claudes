// Proceso principal de Claudes: arranque, sesiones de las pestañas y avisos de los hooks.
// Cada pieza vive en su módulo: la ventana (window.js), los procesos de terminal (ptys.js),
// las consolas y su entorno (shells.js), el portapapeles (clipboard.js), el estilo de las
// respuestas y los plugins (style.js), el registro de depuración (applog.js), lo que se
// sabe de cada pestaña (tabs.js), lo que se sabe de Codex (codex-state.js) y los canales
// con la interfaz (ipc.js).
const { app, BrowserWindow, ipcMain, dialog, Notification, Menu, clipboard, shell, screen, net, nativeImage, powerMonitor, session } = require('electron');
const fs = require('fs');
const path = require('path');
const pty = require('node-pty');
const { Store } = require('./store');
const { HookServer } = require('./hooks');
const { createMcp } = require('./mcp');
const sessions = require('./sessions');
const codex = require('./codex');
const { Updater } = require('./updater');
const { createPreview } = require('./preview');
const { createContext, readRule } = require('./context');
const { createInstructions } = require('./instructions');
const { createCards, savedItems } = require('./context-cards');
const { createReader, shrinkWith, windowsPdf } = require('./context-read');
const { createWeb } = require('./web-page');
const { NetLog, OWN_MCP, isPublicHost } = require('./netlog');
const { Limits } = require('./limits');
const { createProfiles } = require('./profiles');
const { SystemUsage } = require('./system-usage');
const { Growth, EDIT_TOOLS, isCode, norm: normPath } = require('./growth');
const { createReview, isGitRepo } = require('./review');
const { ensureRepo, describeLeft, unsuitable, networkDrives } = require('./git-init');
const { createReviewGit } = require('./review-git');
const { Secrets } = require('./secrets');
const { createTestReminder, detectTests } = require('./testcheck');
const { createClaims } = require('./claims');
const { createLoops } = require('./loops');
const { createCodexState } = require('./codex-state');
const { registerIpc } = require('./ipc');
const { projectHead, prepState, saveState, startGit, gitExe } = require('./optimize');
const { guardedEnv, runGit } = require('./git');
const { createPreparer } = require('./optimize-prep');
const { createGuardServer } = require('./optimize-guard');
const { applyOffer, undoApplied } = require('./optimize-apply');
const { measureRepo } = require('./structure');
const { createOptimizeHints } = require('./optimize-hint');
const { createChecker } = require('./optimize-check');
const { createNarrator } = require('./narrator');
const { createWorkflow } = require('./workflow');
const { createPlanTracker, savedTasks, PLAN_NOTE } = require('./plan');
const { isAgentReport } = require('./turns');
const { createAutoBackground } = require('./auto-background');
const { createSuperpowers, powerEffort, powerEnv } = require('./superpowers');
const { boot } = require('./boot');
const { isFolder } = require('./open-file');
const { createInterruptWatch, trackSession } = require('./interrupted');
const { INTERRUPT_HOOK, atLeast, claudeVersion } = require('./claude-version');
const { createCapture, hardenNetwork, CAPTURE_TOOL, tabDir, inside } = require('./capture');
const { createIdeas } = require('./ideas');
const { createPowerStats } = require('./power-stats');
const digest = require('./workflow-digest');
const { maskSecrets } = require('./secrets');
const { worktreeRoots } = require('./worktrees');
const { jsonIn, command, blockArgs, blockInput, streamText, createRunner } = require('./haiku');
const { compactTarget, compactEnv } = require('./project-card');
const { Tabs } = require('./tabs');
const { createAppLog, localStamp, safeFileName } = require('./applog');
const { gitBash, shellList, shellCommand, childEnv, claudeCommand } = require('./shells');
const { createPtys } = require('./ptys');
const { createClipboard } = require('./clipboard');
const { createWindowManager } = require('./window');
const { createStyle } = require('./style');
const { userSettings, usageFrom, modelFrom, defaultModel } = require('./claude-config');
const { createModels, probeClaude, probeCodex } = require('./models');

// Permite probar la app con una carpeta de datos aparte, sin tocar la real.
if (process.env.CLAUDES_USER_DATA) app.setPath('userData', path.resolve(process.env.CLAUDES_USER_DATA));
app.setAppUserModelId('com.claudes.app');

const DEV = !app.isPackaged;

let store = null;
let wm = null; // la ventana (window.js)
let hookServer = null;
let updater = null;
let previewer = null;
let contexts = null; // contexto del proyecto de cada pestaña (context.js)
let instructions = null; // instrucciones para todos los proyectos (instructions.js)
let stopCards = () => {}; // corta lo que esté preparando las fichas del contexto
let netlog = null; // «Log»: lo que ha visto Claude y lo que sale hacia internet (netlog.js)
let limits = null; // límites de uso del plan y tokens gastados en cada periodo (limits.js)
let profiles = null; // con qué cuenta de Claude trabajan las sesiones (profiles.js)
let models = null; // los modelos que ofrecen ahora Claude Code y Codex (models.js)
let systemUsage = null; // CPU y memoria del equipo en los últimos 2 minutos (system-usage.js)
let growth = null; // aviso de archivos de código que crecen mucho (growth.js)
let review = null; // Codex como segundo revisor del código (review.js)
let secrets = null; // aviso de claves y contraseñas escritas en los archivos (secrets.js)
let testcheck = null; // pruebas antes de terminar (testcheck.js)
let claims = null; // lo que dice Claude al terminar, contrastado con lo visto (claims.js)
let loops = null; // la misma orden fallando una y otra vez (loops.js)
let superpowers = null; // SuperPowers por pestaña: pasada final y cómo trabajar (superpowers.js)
let maybeInterrupted = null; // ¿ha parado el usuario a Claude? (interrupted.js)
let claudeProbe = { key: null, promise: Promise.resolve() }; // la última vez que se miró la versión de Claude Code
let capture = null; // capturas de pantalla para la revisión visual de SuperPowers (capture.js)
let ideas = null; // ideas para el proyecto de SuperPowers (ideas.js)
let powerStats = null; // lo que aporta SuperPowers en cada proyecto (power-stats.js)
let reviewGit = null; // «Codex no puede revisar aquí»: ofrecer git donde falta (review-git.js)
const capturesDir = () => path.join(app.getPath('userData'), 'capturas');
// Una tarea que ha cambiado algo termina: se mide con o sin SuperPowers (power-stats.js).
// early: lo pide el final de la revisión de Codex, que puede llegar con la pasada final a medias.
function measureTurn(tabId, early = false) {
  if (!superpowers || !powerStats) return;
  const ended = superpowers.turnEnded(tabId, testcheck.verdict(tabId), { early });
  const folder = (tabs.get(tabId) || {}).folder;
  if (ended && folder) powerStats.record(folder, ended);
}
// Lo que dice la revisión de Codex cuando ya no hay nada más (si encuentra algo, Claude sigue).
const REVIEW_FINAL = new Set(['clean', 'nothing', 'skipped', 'secret', 'error', 'aborted', 'blocked']);
let optimizePrep = null; // «Optimiza»: la preparación en segundo plano (optimize-prep.js)
let optimizeGuard = null; // y su guardia (optimize-guard.js)
let optimizeHints = null; // «Optimiza»: cuándo, con qué permiso y qué mejora hay lista (optimize-hint.js)
let optimizeChecker = null; // la segunda mirada de Haiku (optimize-check.js)
let narrator = null; // panel «Actividad»: lo que hace Claude, contado por Haiku (narrator.js)
let workflow = null; // botón «Workflow»: el mapa del proyecto (workflow.js)
let planTracker = null; // el plan de cada pestaña, al pie del panel «Actividad» (plan.js)
// Avisos tras una edición: el hook espera 2 s; cada aviso tiene 1,5 s para decidir (si se
// pasa, no anota nada) y a los 1,7 s se contesta con lo que haya.
const NOTICE_BUDGET = 1500;
const NOTICE_LIMIT = 1700;

const logsDir = () => path.join(app.getPath('userData'), 'logs');
const logger = createAppLog(logsDir); // registro de depuración (applog.js)
const appLog = logger.log;
const tabs = new Tabs(); // lo que se sabe de cada pestaña (tabs.js)
// Lo que una captura de pantalla ha descargado de CDN públicos (estilos, fuentes…) queda en el «Log».
function logCdn(tabId, shot) {
  if (!netlog || !shot || !Array.isArray(shot.cdn) || !shot.cdn.length) return;
  netlog.record({ tabId, kind: 'web', target: shot.cdn.join(', '), detail: 'Captura de pantalla: estilos, fuentes o guiones de CDN públicos (solo descargas)', dest: shot.cdn.join(', '), external: true });
}

const tabLabel = (id) => tabs.label(id);
// Pestañas con un turno de Claude en marcha (de UserPromptSubmit a Stop): «Optimiza» no aplica una
// mejora en una carpeta donde Claude está trabajando.
const turnsOpen = new Set();

// Avisa a la interfaz por un canal (cuando ya hay ventana).
const send = (channel, ...args) => { if (wm) wm.send(channel, ...args); };

// Si el proceso de Claude de una pestaña termina sin avisar de que paraba, el panel
// «Actividad» deja de decir que está trabajando.
const ptys = createPtys({
  pty,
  send: (channel, ...args) => {
    if (channel === 'pty:exit' && narrator && typeof args[0] === 'string' && !args[0].includes(':')) {
      narrator.exited(args[0]);
      planTracker.exited(args[0]); // y el tiempo de su punto deja de correr
      turnsOpen.delete(args[0]); // ni trabaja ya (para «Optimiza»)
      autoBackground.forget(args[0]); // ni tiene una orden en marcha
    }
    send(channel, ...args);
  },
  log: appLog,
  label: tabLabel,
});
// Ctrl+B por el usuario cuando escribe con una orden larga en marcha (auto-background.js).
const autoBackground = createAutoBackground({
  write: (tabId, data) => ptys.write(tabId, data),
  log: (tabId) => appLog(`${tabLabel(tabId)}: has escrito con una orden en marcha; ClaudHome la pasa a segundo plano (Ctrl+B)`),
});
// Las preguntas a Haiku («Optimiza» y el panel «Actividad») van siempre con la cuenta de
// Claude del usuario (su plan), nunca con una clave de API ni a través de Bedrock o Vertex,
// que se cobran aparte: sin la cuenta, no se pregunta y la app sigue sin Haiku.
// profile: la cuenta con la que se hizo aquello por lo que se pregunta («Actividad» e «Ideas» lo
// apuntan al recogerlo: una sesión que trabaja al cambiar de cuenta sigue con la anterior hasta
// terminar, y lo suyo no sale por la nueva). Sin decirla, la que está en uso. Si esa cuenta ya no
// está, null: no se pregunta.
// ¿Conoce Claude Code el hook Interrupt? Se mira al abrir la app y otra vez si cambia el ejecutable
// (otra ruta, fecha o tamaño) o pasa una hora: una vuelta atrás a una versión anterior a la 2.1.335
// bloquearía el arranque de las pestañas con un evento que no conoce. Se lanza desde la carpeta de la
// app y sin buscar programas en la carpeta de trabajo (como claudeCommand). Mientras se mira, sin él.
function checkClaudeVersion() {
  const exe = sessions.findClaude();
  let stamp = '';
  try { const st = fs.statSync(exe); stamp = `${st.mtimeMs}|${st.size}`; } catch { /* sin ejecutable */ }
  const key = `${exe}|${stamp}|${Math.floor(Date.now() / 3600000)}`;
  if (key === claudeProbe.key) return claudeProbe.promise;
  if (hookServer) hookServer.interruptHook = false;
  const env = childEnv({ NoDefaultCurrentDirectoryInExePath: '1' });
  const promise = claudeVersion(exe, env, { cwd: app.getPath('userData') }).then((version) => {
    if (claudeProbe.promise !== promise || !hookServer) return;
    hookServer.interruptHook = atLeast(version, INTERRUPT_HOOK);
    appLog(`Claude Code ${version ? version.join('.') : 'de versión desconocida'}: ${hookServer.interruptHook ? 'con' : 'sin'} el hook Interrupt`);
  }).catch(() => { /* sin versión: sigue el apaño de siempre */ });
  claudeProbe = { key, promise };
  return promise;
}

const haikuEnv = (profile) => {
  const own = profiles ? profiles.envOf(profile) : {};
  if (!own) return null;
  // Como en claudeCommand: si Claude es un .cmd, no buscar «node» en la carpeta de trabajo.
  const env = childEnv({ NoDefaultCurrentDirectoryInExePath: '1', ...own });
  for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']) delete env[name];
  return env;
};
const pasteboard = createClipboard({ clipboard, dir: () => path.join(app.getPath('temp'), 'Claudes-pegado'), stamp: localStamp });
// Plugins de las sesiones e interruptor «Resumido» (style.js).
const style = createStyle({
  srcDir: path.join(__dirname, '..', 'plugins'),
  dstDir: path.join(app.getPath('userData'), 'plugins'),
  userSettings,
  gitBash,
  tabs,
  log: appLog,
  label: tabLabel,
});

// ── Codex ──────────────────────────────────────────────────────────

// Servidor MCP de la app para Codex: las herramientas se ven como mcp__claudhome-codex__segunda_opinion
// y mcp__claudhome-codex__generar_imagen.
const CODEX_SERVER = OWN_MCP;
// Lo que se sabe de Codex y lo que está haciendo ahora mismo (codex-state.js).
const codexState = createCodexState({
  codex,
  tabs,
  send,
  log: appLog,
  persist: (on) => store.set('codexImages', on),
  workDir: () => path.join(app.getPath('temp'), 'Claudes-codex'),
  netlog: () => netlog, // se crea más tarde
});
// ── Ajustes de cada sesión ─────────────────────────────────────────

// Ajustes de Claude Code que Claudes añade a la sesión de una pestaña. `allow` son
// las reglas para leer sin preguntar los documentos del contexto del proyecto.
function sessionSettings(tabId, allow = []) {
  const mine = userSettings();
  // Dictado activado y los plugins integrados que toquen (style.js).
  // (El dictado arranca en modo «mantener»: el botón del micrófono decide si le llega la tecla; ipc.js.)
  const settings = { voice: { enabled: true, mode: 'hold' }, ...style.sessionSettings(mine) };
  // Sin idioma, Claude Code dicta en inglés. Ese mismo ajuste fija el idioma de las
  // respuestas; si el usuario ya ha elegido uno, se respeta el suyo.
  if (!(typeof mine.language === 'string' && mine.language.trim())) settings.language = 'spanish';
  if (allow.length) settings.permissions = { allow };
  // Línea de estado que solo le pasa a la app el uso del contexto (no muestra nada).
  // Si el usuario tiene la suya, se respeta y la pestaña se queda sin indicador.
  if (!mine.statusLine) settings.statusLine = { type: 'command', command: hookServer.statusLineCommand(tabId), padding: 0 };
  return settings;
}

// ── Actualización ──────────────────────────────────────────────────
// La interfaz enseña los cambios y solo con «Update» se genera la versión nueva,
// en segundo plano. Al terminar, Claudes se reinicia para instalarla.

// Cierra Claudes por el camino normal (pregunta si hay sesiones trabajando) y,
// al salir, el instalador pone la versión nueva y vuelve a abrirlo. Si en esa
// pregunta se elige «Cancelar», la versión queda lista y se instala al cerrar.
function restartToUpdate() {
  if (!updater || updater.state.status !== 'ready') return;
  updater.relaunch = true;
  if (wm) wm.close();
}

// ── Sesiones de las pestañas ───────────────────────────────────────

// ¿Está guardando su estado para cerrarse? (lo dice la interfaz: ui/status.js)
const isClosing = (tabId) => Boolean((tabs.get(tabId) || {}).closing);

// La cuenta con la que está arrancando cada pestaña: mientras arranca (espera al contexto, a la
// versión de Claude Code…) aún no hay proceso, y su cuenta no se puede quitar (profiles.inUse).
const startingWith = new Map();
let launches = 0; // sesiones arrancadas desde que se abrió la app
async function createPty(o) {
  try {
    return await launchPty(o);
  } finally {
    startingWith.delete(o && o.id);
    ptys.unclaim(o && o.id);
  }
}

async function launchPty(o) {
  if (!o || typeof o.id !== 'string' || typeof o.cwd !== 'string') return { ok: false, error: 'Petición no válida.' };
  if (!(await isFolder(o.cwd))) return { ok: false, error: `La carpeta no existe: ${o.cwd}` };

  await ptys.kill(o.id);
  const base = { cwd: o.cwd, cols: o.cols, rows: o.rows };

  if (o.kind === 'shell') {
    const sh = shellCommand(o.shell);
    ptys.spawn(o.id, sh.file, sh.args, { ...base, env: childEnv(sh.env) });
    appLog(`terminal extra de ${tabLabel(o.id)} arranca: ${path.basename(sh.file)} en ${o.cwd}`);
    return { ok: true };
  }

  const tab = tabs.ensure(o.id);
  tab.closing = false;
  tab.launch = (launches += 1); // cada arranque es otro proceso: lo que diga no se compara con lo que dijo el anterior (limits.js)
  if (typeof o.name === 'string' && o.name) tab.name = o.name;
  // SuperPowers (botón de la barra, por pestaña): lo leen la pasada final y la revisión de Codex.
  const powers = o.superpowers === true;
  tab.superpowers = powers;
  const exe = sessions.findClaude();
  if (!exe) {
    appLog(`sesión ${tabLabel(o.id)}: no se encuentra claude en el equipo`);
    return { ok: false, error: 'No encuentro Claude Code en este equipo (el comando «claude» no está instalado o no está en el PATH).' };
  }
  // La cuenta con la que arranca (y con la que se queda, aunque se cambie mientras arranca).
  const profile = profiles ? profiles.active() : 'principal';
  startingWith.set(o.id, profile);
  const chosen = sessions.plan({ cwd: o.cwd, sessionId: o.sessionId, mode: o.mode, exclude: o.exclude, fresh: o.fresh, profile });
  // Dos pestañas nuevas pueden elegir la misma a la vez (la interfaz aún no sabe cuál ha elegido la
  // otra): se la queda la primera, hasta que arranca.
  if (!ptys.claim(chosen.sessionId, o.id)) return { ok: false, error: 'Esa conversación se está abriendo ahora mismo en otra pestaña.' };
  if (ptys.holder(chosen.sessionId, o.id)) return { ok: false, error: 'Esa conversación ya está abierta en otra pestaña.' };
  // Si esa conversación la tiene todavía un Claude que no llegó a cerrarse (el de una pestaña ya
  // cerrada), no se abre otro encima: escribirían los dos en ella.
  const held = await ptys.release(chosen.sessionId, o.id);
  if (held) {
    appLog(`sesión ${tabLabel(o.id)}: no arranca, su conversación la tiene aún el proceso ${held.pid}, que no ha salido`);
    return { ok: false, error: `El Claude anterior de esta conversación todavía no se ha cerrado (proceso ${held.pid}). Espera unos segundos y vuelve a intentarlo; si sigue igual, cierra ClaudHome y ábrelo de nuevo.` };
  }
  // Plan del panel «Actividad» (plan.js): la lista de tareas de Claude Code, que viene apagada
  // con los modelos nuevos. Si el usuario la ha apagado él mismo, se respeta y no se le pide.
  const ownTodo = process.env.CLAUDE_CODE_ENABLE_TODO_TOOLS;
  const planOn = ownTodo === undefined || /^(1|true|yes|on)$/i.test(ownTodo.trim());
  // Contexto del proyecto de la pestaña: resumen para Claude y permiso para leer sus documentos
  // (delante, cómo llevar el plan).
  let ctx = { promptFile: null, allow: [] };
  try {
    ctx = await contexts.prepare(o.id, o.name, o.context, planOn ? PLAN_NOTE : '', { session: chosen.sessionId, resumed: chosen.resumed });
  } catch (err) {
    appLog(`contexto de ${tabLabel(o.id)}: no se pudo preparar (${err.message})`);
  }
  // Con SuperPowers: la herramienta de capturas sin preguntar y poder volver a abrir sus imágenes.
  const allow = [...ctx.allow];
  if (powers) {
    allow.push(`mcp__${CODEX_SERVER}__${CAPTURE_TOOL.name}`);
    const rule = readRule(tabDir(capturesDir(), o.id), true); // solo las de esta pestaña
    if (rule) allow.push(rule);
  }
  // La primera pestaña espera a saber la versión de Claude Code (como mucho 3 s): si no, arrancaría sin el hook.
  await Promise.race([checkClaudeVersion(), new Promise((resolve) => { setTimeout(resolve, 3000); })]);
  const args = [...chosen.args, '--settings', hookServer.settingsFile(o.id, sessionSettings(o.id, allow))];
  tab.interruptHook = Boolean(hookServer.interruptHook); // con él, interrupted.js no mira (ya llega el aviso)
  // El modelo y el esfuerzo elegidos para esta pestaña (barra inferior): solo para esta sesión.
  if (typeof o.model === 'string' && /^[\w.[\]-]{2,60}$/.test(o.model)) args.push('--model', o.model);
  // Con SuperPowers, alto como mínimo.
  const effort = powers ? powerEffort(o.effort, defaultModel(models ? models.claude() : undefined).effort) : o.effort;
  if (['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) args.push('--effort', effort);
  // Solo al ejecutar desde el código: arrancar en un modo de permisos (p. ej. «plan»), para las pruebas.
  if (DEV && process.env.CLAUDES_TEST_PERMISSION_MODE) args.push('--permission-mode', process.env.CLAUDES_TEST_PERMISSION_MODE);
  // …y sin Claude in Chrome (el navegador real del usuario), para que una sesión de prueba no lo use.
  if (DEV && process.env.CLAUDES_TEST_NO_CHROME) args.push('--no-chrome');
  tab.usage = null;
  if (review) review.sessionStarted(o.id); // con su primer mensaje sabrá cuándo pedir la segunda opinión
  if (superpowers) superpowers.sessionStarted(o.id); // y cómo trabajar con SuperPowers
  if (ctx.promptFile) args.push('--append-system-prompt-file', ctx.promptFile);
  const plugins = style.sessionPlugins();
  // SuperPowers: sus habilidades (src/plugins/superpowers).
  const powerPlugin = powers ? style.superpowersPlugin() : null;
  if (powerPlugin) plugins.push(powerPlugin);
  // El plan ya está en el panel: la lista de tareas no se despliega en la conversación.
  const planPlugin = planOn ? style.planPlugin() : null;
  if (planPlugin) plugins.push(planPlugin);
  // Y al retomarla (p. ej. al volver a abrir la app), el panel recupera el plan que tenga guardado.
  if (chosen.resumed && planTracker) planTracker.restore(o.id, chosen.sessionId, await savedTasks(chosen.sessionId));
  for (const plugin of plugins) args.push('--plugin-dir', plugin.dir);
  style.started(o.id, plugins);
  const extraEnv = { CLAUDE_CODE_FORCE_SYNC_OUTPUT: '1', CLAUDES_TAB_ID: o.id, ...(powers ? powerEnv() : {}) };
  if (ownTodo === undefined) extraEnv.CLAUDE_CODE_ENABLE_TODO_TOOLS = '1';
  // Autocompactar (tarjeta del proyecto): de serie, «Automático» (null: no se pone la variable y
  // decide Claude Code); con un porcentaje, al llegar la conversación a ese % del contexto Claude
  // Code la resume sola. Lo lee al arrancar: un cambio con la sesión abierta se aplica al
  // reiniciarla. Si el usuario ya tiene la variable puesta, manda la suya.
  const compact = compactTarget(o.compact);
  const ownCompact = process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE !== undefined;
  if (!ownCompact && compact !== null) extraEnv.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE = compactEnv(compact, Number(o.ctxSize));

  // Con Codex instalado, la sesión arranca con las herramientas de la app: «segunda_opinion»
  // (que se niega si no hay sesión de ChatGPT o el asesor está apagado: así sirve aunque se
  // inicie sesión después) y «generar_imagen» si las imágenes están activadas.
  if (!codexState.state.checkedAt) await codexState.refresh();
  // SuperPowers con Codex, recién encendido con el botón (nunca al abrir una pestaña): si la carpeta
  // no tiene git, uno local con una foto de partida, para que Codex pueda revisar (git-init.js).
  const git = powers && o.initGit === true && codexState.usable() ? await powerGit(o.cwd) : null;
  const withMcp = Boolean(codexState.state.installed) || powers; // con SuperPowers, por la de capturas
  const withCodex = withMcp && codexState.state.enabled; // con la herramienta de imágenes
  tab.folder = o.cwd;
  if (withMcp) {
    args.push('--mcp-config', hookServer.mcpFile(o.id, CODEX_SERVER));
  }

  // Registro de depuración de Claude Code para este arranque.
  let logFile = null;
  if (logger.enabled) {
    fs.mkdirSync(logsDir(), { recursive: true });
    logFile = path.join(logsDir(), `${localStamp()}-${safeFileName(o.name)}.log`);
    args.push('--debug-file', logFile);
    tab.log = logFile;
  }
  appLog(`sesión ${tabLabel(o.id)} arranca: ${chosen.resumed ? 'retoma' : chosen.fresh ? 'conversación nueva (por el cambio de cuenta)' : 'conversación nueva'} ${chosen.sessionId} en ${o.cwd}`
    + `${withMcp ? ` · con Codex (segunda opinión${withCodex ? ' e imágenes' : ''})` : ''}${ctx.text ? ` · con contexto (${ctx.allow.length} permisos de lectura)` : ''}`
    + `${planOn ? ' · con lista de tareas' : ''} · autocompactar ${ownCompact ? 'con la variable del usuario' : compact === null ? 'automático (lo decide Claude Code)' : `al ${compact} %`}`
    + `${o.model || effort ? ` · modelo ${o.model || 'predeterminado'}${effort ? `, esfuerzo ${effort}` : ''}` : ''}`
    + `${powers ? ' · con SuperPowers' : ''}`
    + `${plugins.length ? ` · plugins: ${plugins.map((p) => p.name).join(', ')}` : ''}`
    + `${logFile ? ` · registro ${path.basename(logFile)}` : ''} · ${path.basename(exe)}`);
  // Nunca con otra cuenta que la decidida: si ya no está (su carpeta se borró), no arranca.
  if (profiles && !profiles.has(profile)) return { ok: false, error: 'La cuenta de Claude con la que iba a arrancar ya no está. Pulsa Intro para arrancar con la que está en uso.' };
  tab.profile = profile;
  const cmd = claudeCommand(exe, args, childEnv({ ...extraEnv, ...(profiles ? profiles.envFor(profile) : {}) }));
  autoBackground.forget(o.id);
  // Otra vez, ya sin esperas por delante: mientras se preparaba, otra pestaña puede haber pasado a tenerla.
  if (ptys.holder(chosen.sessionId, o.id)) {
    appLog(`sesión ${tabLabel(o.id)}: al final no arranca, su conversación acaba de abrirse en otra pestaña`);
    return { ok: false, error: 'Esa conversación ya está abierta en otra pestaña.' };
  }
  tab.session = chosen.sessionId; // solo cuando de verdad arranca: si no, la pestaña contaría como suyos los tokens de una conversación que no ha abierto
  // tag: de quién es el proceso, por si no sale al cerrar su pestaña (la conversación puede cambiar con /clear).
  ptys.spawn(o.id, cmd.file, cmd.args, { ...base, env: cmd.env, tag: () => ({ session: tab.session, profile }) });
  if (optimizeHints) optimizeHints.refresh(o.id); // si conviene optimizar este proyecto
  // compact: el autocompactar con el que arranca (null si manda la variable del usuario); repo: con
  // SuperPowers, si la carpeta tiene git (sin él, Codex no revisa); git: lo hecho al encenderlo.
  return { ok: true, sessionId: chosen.sessionId, resumed: chosen.resumed, codex: withCodex, compact: ownCompact ? null : compact, repo: powers ? isGitRepo(o.cwd) : null, git };
}

// SuperPowers con Codex: git local con una foto de partida si la carpeta no tiene, para que Codex
// pueda revisar (git-init.js). Devuelve { state, reason, excluded y unchecked (cuántos), left (la
// frase de las carpetas que se quedan fuera por su nombre, o ''), repo }.
// label: quién lo pide, para el registro ('SuperPowers' o 'Codex asesora').
async function powerGit(folder, label = 'SuperPowers') {
  const git = await ensureRepo(folder, { log: appLog, label });
  if (git.state === 'skipped' || git.state === 'failed') appLog(`git local de ${label} en ${folder}: no se crea (${git.reason})`);
  return { state: git.state, reason: git.reason || '', excluded: (git.excluded || []).length, unchecked: (git.unchecked || []).length, left: describeLeft(git.left), repo: isGitRepo(folder) };
}

// ¿Por qué no se debe crear git en esa carpeta? (null si se puede.) Lo mismo que mirará git-init.js al
// crearlo, sin tocar nada: para ofrecer «Crear git aquí» solo donde va a poder hacerse.
async function gitUnsuitable(folder) {
  const full = path.resolve(folder);
  let real;
  try { real = fs.realpathSync.native(full); } catch { return 'no se puede leer la carpeta'; }
  const why = unsuitable(real) || unsuitable(full);
  if (why) return why;
  const drive = path.parse(full).root.slice(0, 2).toUpperCase();
  return /^[A-Z]:$/.test(drive) && (await networkDrives()).includes(drive) ? 'es una unidad de red' : null;
}

// «Crear git aquí» (ventanita de SuperPowers): para una pestaña que se abrió con SuperPowers ya
// encendido en una carpeta sin git. La interfaz solo lo ofrece con Claude parado: con Claude
// trabajando, la foto de partida se llevaría cambios a medias que Codex ya no vería.
async function gitHere(tabId) {
  const tab = tabs.get(String(tabId));
  if (!tab || !tab.superpowers || !tab.folder) return { state: 'failed', reason: 'la pestaña no tiene SuperPowers encendido' };
  if (!codexState.usable()) return { state: 'failed', reason: 'Codex no está disponible con tu cuenta de ChatGPT' };
  return powerGit(tab.folder);
}

// ── Arranque ───────────────────────────────────────────────────────

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (wm) wm.show(); });
  hardenNetwork(app); // antes de que arranque Chromium

  const start = async () => {
    Menu.setApplicationMenu(null); // los atajos del menú por defecto chocarían con la terminal
    store = new Store(path.join(app.getPath('userData'), 'state.json'), {
      // Al arrancar aún no hay ventana: la interfaz lo pide con app:info (stateProblem).
      onProblem: (problem) => {
        appLog(`ERROR con el estado guardado (${problem.kind}): ${problem.detail}`);
        if (wm) send('state:problem', problem);
      },
    });
    logger.enabled = store.get('debugLogs', true) !== false; // activado salvo que se haya apagado
    logger.clean();
    setInterval(() => logger.clean(), 6 * 3600 * 1000).unref(); // la app puede pasar semanas abierta
    wm = createWindowManager({
      electron: { app, BrowserWindow, dialog, screen },
      store,
      log: appLog,
      dev: DEV,
      onCloseCancelled: () => { if (updater) updater.relaunch = false; }, // ya no se cierra: tampoco se reinicia
      // La interfaz se ha caído: las sesiones se retoman al recargarla.
      onCrash: () => {
        if (workflow) workflow.closeAll(); // los mapas que tenía abiertos ya no lo están
        if (profiles) profiles.cancelAll(); // la interfaz nueva no sabría qué inicio de sesión era suyo
        return ptys.closeAll();
      },
    });
    appLog(`──── Claudes ${app.getVersion()} arranca (Electron ${process.versions.electron}, ${app.isPackaged ? 'ejecutable' : 'desde el código'}) ────`);
    process.on('uncaughtException', (err) => {
      appLog(`ERROR sin capturar en el proceso principal: ${(err && err.stack) || err}`);
      dialog.showErrorBox('Error en ClaudHome', String((err && err.stack) || err));
    });
    process.on('unhandledRejection', (reason) => {
      appLog(`promesa rechazada sin capturar en el proceso principal: ${(reason && reason.stack) || reason}`);
    });
    // Los modelos de ahora: de momento, lo que se supo en el último arranque; en cuanto la ventana
    // está abierta se pregunta otra vez (abajo). Con la cuenta de Claude en uso y sin claves de API.
    const modelsDir = () => path.join(app.getPath('temp'), 'Claudes-modelos');
    models = createModels({
      store, send, log: appLog,
      profile: () => (profiles ? profiles.active() : 'principal'),
      askClaude: () => probeClaude({ exe: sessions.findClaude(), env: haikuEnv(), cwd: modelsDir() }),
      askCodex: () => probeCodex({
        exe: codex.findCodex(), launcher: codex.launcher, env: codex.reviewEnv(), cwd: modelsDir(), version: app.getVersion(),
        // Con un catálogo de modelos propio en su config.toml, no se pregunta: las consultas no lo usan.
        custom: () => { try { return /^[ \t]*model_catalog_json[ \t]*=/m.test(fs.readFileSync(codex.configPath(), 'utf8')); } catch { return false; } },
      }),
      codexLogin: () => codex.authStamp(),
      // ¿El usuario ha cambiado a qué modelo lleva cada familia? (en su entorno o en el `env` de sus ajustes)
      remapped: () => {
        const mine = userSettings();
        const names = [...Object.keys(process.env), ...Object.keys(mine && mine.env && typeof mine.env === 'object' ? mine.env : {})];
        return names.some((name) => /^ANTHROPIC_DEFAULT_[A-Z0-9]+_MODEL$/.test(name));
      },
    });
    // Codex como segundo revisor (review.js): se crea antes que el servidor de hooks.
    review = createReview({
      model: () => models.codexModel('review'),
      fitEffort: (model, effort) => models.codexEffort(model, effort),
      tabs, store, usable: codexState.advisorUsable, codex, log: appLog, logsDir,
      // El resultado también le llega al panel «Actividad» (si no hay nada, la tarea termina ahí),
      // en orden con los avisos de los hooks, que el panel también procesa con setImmediate.
      send: (channel, ...args) => {
        if (channel === 'review:result' && narrator) setImmediate(() => narrator.review(args[0], args[1]));
        // Lo que encuentra Codex en las tareas con SuperPowers, para medir lo que aporta; y si
        // no encuentra nada (o no revisa), la tarea termina ahí y se mide.
        const result = channel === 'review:result' && args[1] && typeof args[1].state === 'string' ? args[1] : null;
        const reviewed = result ? tabs.get(args[0]) : null;
        // (Sin contar dos veces lo que repite la segunda ronda: superpowers.codexFound.)
        if (reviewed && result.state === 'found' && reviewed.superpowers && powerStats) powerStats.codexFound(reviewed.folder, superpowers.codexFound(args[0], result.count, result.ids));
        if (reviewed && REVIEW_FINAL.has(result.state) && !(result.state === 'blocked' && result.op !== 'review')) measureTurn(args[0], true);
        send(channel, ...args);
      },
      detailedLogs: () => logger.enabled, // la salida completa, solo con la depuración activada
      // Lo que lleve claves no se envía a Codex.
      checkSecrets: (cwd, signal) => (secrets ? secrets.reviewInput(cwd, signal) : { ok: false, files: [] }),
      checkLogin: () => codex.chatgptLogin(), // justo antes de cada revisión
      netlog: () => netlog, // se crea más tarde
      sandboxMissing: () => codexState.state.sandbox === false,
      onBusy: codexState.adviseBusy, // el indicador de la barra superior y, al terminar, el uso
      extraFor: (tabId) => Boolean(superpowers && superpowers.on(tabId)), // SuperPowers incluye la revisión final
    });
    testcheck = createTestReminder({ tabs, log: appLog });
    claims = createClaims({ tabs, log: appLog });
    loops = createLoops({ tabs, log: appLog });
    superpowers = createSuperpowers({ tabs, log: appLog });
    powerStats = createPowerStats({ store });
    reviewGit = createReviewGit({
      store, tabs, usable: () => codexState.usable(), isRepo: isGitRepo, unsuitable: gitUnsuitable,
      busy: (tabId) => turnsOpen.has(tabId), create: (folder) => powerGit(folder, 'Codex asesora'), log: appLog,
    });
    capture = createCapture({ electron: { BrowserWindow, session }, dir: capturesDir, log: appLog });
    // Las capturas se borran a los dos días aunque no se haga ninguna más: al abrir y cada 6 horas.
    setTimeout(() => capture.prune(), 30 * 1000).unref();
    setInterval(() => capture.prune(), 6 * 3600 * 1000).unref();
    // Ideas para el proyecto: Sonnet aparte propone y, si puede, Codex da su visto bueno.
    ideas = createIdeas({
      store, tabs, send, log: appLog,
      findClaude: sessions.findClaude,
      env: haikuEnv,
      workDir: () => path.join(app.getPath('temp'), 'Claudes-haiku'),
      material: (folder) => digest.material(folder, { kind: 'refresh' }),
      record: (entry) => { if (netlog) netlog.record(entry); },
      codexCheck: async (folder, idea, text, tabId) => {
        if (!codexState.advisorUsable() || !(await codex.chatgptLogin())) return null;
        const cwd = path.join(app.getPath('temp'), 'Claudes-haiku');
        fs.mkdirSync(cwd, { recursive: true });
        const model = review.MODEL; // el de ahora: el mismo en lo que se anota y en lo que se pide
        if (netlog) netlog.record({ tabId, kind: 'idea', target: `${folder} (visto bueno de Codex)`, detail: `${model} · ¿merece la pena la idea «${idea.title}»?`, dest: 'OpenAI (Codex)', external: true });
        const result = await codexState.during({ kind: 'advise', icon: 'opinion', what: 'visto bueno a una idea', tabId }, () => codex.askCodex({
          cwd, model, effort: models.codexEffort(model, 'low'), timeout: 3 * 60 * 1000,
          prompt: [
            `Otro asistente propone esta mejora para el proyecto «${path.basename(folder)}». Mira con criterio, en el material de abajo, si el problema existe de verdad y si la mejora merece la pena ahora para quien usa el proyecto.`,
            maskSecrets(`Idea: ${idea.title}\nPor qué: ${idea.why}\nQué hacer: ${idea.todo}\nArchivos: ${idea.files.join(', ') || '(no dice)'}`),
            `Material del proyecto (recortado; lo que parecía una clave va tapado):\n${text}`,
            'Responde solo con este JSON: {"coincide": true o false, "motivo": "una frase en español"}',
          ].join('\n\n'),
        }));
        const answer = result.ok ? jsonIn(result.text) : null;
        return answer && typeof answer.coincide === 'boolean' ? { agrees: answer.coincide, why: String(answer.motivo || '').slice(0, 200) } : null;
      },
      // La captura de «ahora» de una idea visual, para la tarjeta.
      capture: async (tabId, card, folder) => {
        const shot = await capture.take(tabId, { objetivo: card.page, anchos: [card.width] }, { roots: [folder] });
        logCdn(tabId, shot);
        return shot.files[0] ? { file: shot.files[0], width: card.width } : null;
      },
    });
    // «Optimiza» con mejora comprobada (optimize-hint.js): cuando las señales lo piden, Haiku lee
    // lo que más ha cambiado y el medidor estructural y propone una mejora (optimize-check.js); con
    // el permiso del usuario para ese proyecto, ClaudHome la prepara y la comprueba en segundo plano
    // (optimize-prep.js), con la guardia (optimize-guard.js) como único permiso, y solo la ofrece si
    // gana de verdad. Lo que se envía queda en el «Log».
    optimizeChecker = createChecker({
      findClaude: sessions.findClaude,
      env: haikuEnv,
      workDir: () => path.join(app.getPath('temp'), 'Claudes-haiku'),
      log: appLog,
    });
    optimizeGuard = createGuardServer({ log: appLog });
    await optimizeGuard.start();
    optimizePrep = createPreparer({
      findClaude: sessions.findClaude,
      // Con la cuenta del usuario y con el git de las órdenes protegido como el de la app.
      env: () => guardedEnv(haikuEnv()),
      guard: optimizeGuard,
      bash: gitBash,
      log: appLog,
      // Fuera de OneDrive y con una ruta corta (node_modules); en pruebas, con los datos aparte.
      root: () => (process.env.CLAUDES_USER_DATA ? path.join(app.getPath('userData'), 'mejoras') : path.join(process.env.LOCALAPPDATA || app.getPath('userData'), 'Claudes-mejoras')),
      netlog: ({ detail, dest, size = 0 }) => { if (netlog) netlog.record({ kind: 'mejora', target: detail, detail, dest, external: dest === 'OpenAI', size }); },
      // La revisión del cambio, con Codex si está disponible (si no, Sonnet sin herramientas).
      reviewWith: async ({ cwd, prompt, signal }) => {
        if (!codexState.advisorUsable() || !(await codex.chatgptLogin())) return null;
        const improveModel = review.MODEL; // el de ahora, con un esfuerzo que admita
        const result = await codexState.during({ kind: 'advise', icon: 'opinion', what: 'revisión de una mejora', tabId: null }, () => codex.askCodex({
          cwd, prompt, model: improveModel, effort: models.codexEffort(improveModel, 'medium'), signal, timeout: 12 * 60 * 1000,
        }));
        return result.ok ? result.text : null;
      },
    });
    const busyIn = (key) => [...tabs.map].filter(([id, tab]) => tab.folder && normPath(tab.folder) === key && turnsOpen.has(id)).map(([id]) => tabLabel(id));
    // Todo «Optimiza» con el mismo git: el de junto a su bash o el del PATH (nunca uno del proyecto).
    const appGit = (args, options = {}) => runGit(args, { exe: gitExe(gitBash), ...options });
    optimizeHints = createOptimizeHints({
      store, tabs, send, log: appLog, preparer: optimizePrep,
      project: (folder) => projectHead(folder, { gitBash }),
      apply: (offer, key) => applyOffer({ offer, gitBash, git: appGit, busy: () => busyIn(key) }),
      undo: (applied, key) => undoApplied({ applied, gitBash, git: appGit, busy: () => busyIn(key) }),
      // ¿Se puede preparar? Y, con el clic del usuario, guardar el estado o activar git (optimize.js),
      // con Claude parado en esa carpeta y en la rama que decía la tarjeta.
      readiness: (folder) => prepState(folder, { gitBash }),
      keep: (folder, kind, { key = null, branch = null } = {}) => {
        const working = key ? busyIn(key) : [];
        if (working.length) return { ok: false, reason: `Claude está trabajando en «${working[0]}»: espera a que termine` };
        return kind === 'git' ? startGit(folder, { gitBash, log: appLog }) : saveState(folder, { gitBash, log: appLog, branch });
      },
      check: async ({ folder, files, signals, tabId }) => {
        const [structure, tests] = await Promise.all([measureRepo(folder).catch(() => null), detectTests(folder).catch(() => null)]);
        const answer = await optimizeChecker.check({ folder, files, signals, structure, tests: tests && tests.command });
        for (const file of answer.files || []) if (netlog) netlog.record({ tabId, kind: 'archivo', target: path.join(folder, file), detail: 'Haiku: ¿qué mejora se podría preparar?', dest: 'Anthropic' });
        return answer;
      },
    });
    optimizeHints.restore(); // las mejoras que quedaron listas antes de cerrar
    // Panel «Actividad»: activada en la rueda de opciones, Haiku cuenta lo que va haciendo Claude
    // (también con la columna oculta).
    narrator = createNarrator({
      tabs, send, log: appLog,
      findClaude: sessions.findClaude,
      env: haikuEnv, // con la cuenta que el narrador apuntó en cada paso
      workDir: () => path.join(app.getPath('temp'), 'Claudes-haiku'),
      enabled: store.get('activityEnabled', true) !== false,
    });
    planTracker = createPlanTracker({ send, folderOf: (tabId) => (tabs.get(tabId) || {}).folder || null, log: appLog });
    // El usuario ha parado a Claude (Esc o un permiso rechazado): con Claude Code 2.1.335 o posterior
    // llega el hook Interrupt; con las anteriores, lo descubre interrupted.js. Se le dice a todo.
    // `by`: quién lo ha parado según el hook (user, otra sesión o el sistema); sin hook, el usuario.
    const userStopped = (tabId, { by = 'user', why = '' } = {}) => {
      appLog(`${by === 'user' ? 'el usuario ha parado' : 'se ha parado'} a Claude en ${tabLabel(tabId)}${why ? ` (${why})` : ''}`);
      turnsOpen.delete(tabId);
      review.interrupted(tabId);
      // En el orden de llegada, como los demás avisos: después del mensaje que se haya parado.
      setImmediate(() => narrator.event(tabId, { event: 'Interrupted', by }));
      planTracker.event(tabId, { event: 'Interrupted' });
      send('hook', tabId, { event: 'Interrupted' });
    };
    hookServer = new HookServer(path.join(app.getPath('userData'), 'hooks'), (tabId, event) => {
      if (DEV && process.env.CLAUDES_LOG_HOOKS) console.log('[hook]', event.event, event.prompt ? `«${event.prompt}»` : '');
      appLog(`hook de ${tabLabel(tabId)}: ${event.event}${event.toolName ? ` ${event.toolName}` : ''}${event.notificationType ? ` ${event.notificationType}` : ''}`);
      // El «Log» escribe en disco y puede leer la carpeta del proyecto: se hace después de
      // contestar al hook (setImmediate conserva el orden de llegada).
      if (netlog) setImmediate(() => netlog.fromHook(tabId, event));
      autoBackground.hook(tabId, event); // antes que nada: también el Interrupt, que vuelve aquí abajo
      // Un agente parado (p. ej. un permiso suyo rechazado) no para el turno principal.
      if (event.event === 'Interrupt') {
        if (!event.fromAgent) userStopped(tabId, { by: event.source || 'user', why: [event.source, event.reason].filter(Boolean).join(', ') });
        return;
      }
      // Lo que necesita la revisión de Codex: si el turno ha editado código y, al pararse,
      // si se va a revisar (la interfaz no lo da por terminado mientras tanto).
      // El informe de un agente (o el aviso de una tarea terminada) llega como un mensaje, pero no
      // empieza un turno nuevo: lo que el turno lleva hecho sigue contando (turns.js).
      if (event.event === 'UserPromptSubmit' && isAgentReport(event)) event.agentReport = true;
      const known = tabs.get(tabId);
      if (known) trackSession(known, event);
      contexts.noticed(tabId, event); // si Claude sigue trabajando, ya sabe lo que se le contó del contexto
      const newTurn = event.event === 'UserPromptSubmit' && !event.agentReport;
      if (newTurn) turnsOpen.add(tabId);
      if (event.event === 'StopFailure') turnsOpen.delete(tabId); // el Stop, al contestarlo (puede retenerse)
      if (newTurn) {
        review.turnStarted(tabId, event.prompt, event.request);
        testcheck.turnStarted(tabId, event.prompt);
        superpowers.turnStarted(tabId, event.prompt, event.request);
        claims.turnStarted(tabId);
        loops.turnStarted(tabId);
      }
      if (event.event === 'PostToolUse') {
        review.toolUsed(tabId, event.toolName, event.toolInput && event.toolInput.file, event.cwd);
        superpowers.toolUsed(tabId, event.toolName, event.toolInput && event.toolInput.file, event.cwd);
      }
      // «Optimiza»: cada cambio de código cuenta (se cuenta después de contestar).
      if (event.event === 'PostToolUse' && EDIT_TOOLS.has(event.toolName) && event.toolInput && event.toolInput.file) {
        const file = event.toolInput.file;
        setImmediate(() => { optimizeHints.edited(tabId, file, event.cwd).catch(() => { /* se contará con el siguiente */ }); });
      }
      // Pruebas antes de terminar: qué se cambia, qué pruebas se pasan y cómo acaban.
      if (event.event === 'PreToolUse') testcheck.toolStarting(tabId, event.toolName, event.toolUseId);
      // Conversación resumida: con el siguiente mensaje se le recuerda cuándo pedir a Codex.
      if (event.event === 'PostCompact') { review.compacted(tabId); superpowers.compacted(tabId); }
      if (event.event === 'PostToolUse' || event.event === 'PostToolUseFailure') {
        event.testRuns = testcheck.toolUsed(tabId, event.toolName, event.toolInput, {
          // También la que Claude Code pasa sola a segundo plano: aún no ha terminado (no hay resultado).
          cwd: event.cwd, failed: event.event === 'PostToolUseFailure', background: event.background || Boolean(event.narr && event.narr.leftRunning), shell: event.shell, toolUseId: event.toolUseId,
        });
        // La misma orden fallando una y otra vez: al tercer fallo seguido, que pare (se le dice al contestar).
        // (Solo un cambio de código vuelve a contar: una nota o el README entre intentos, no.)
        if (event.event === 'PostToolUse' && EDIT_TOOLS.has(event.toolName) && event.toolInput && typeof event.toolInput.file === 'string' && isCode(event.toolInput.file)) loops.edited(tabId);
        event.loopAsk = loops.used(tabId, {
          toolName: event.toolName, toolUseId: event.toolUseId, cwd: event.cwd, agentId: event.narr && event.narr.agentId,
          command: event.shell && event.shell.command ? event.shell.command : event.toolInput && event.toolInput.command,
          failed: event.event === 'PostToolUseFailure', interrupted: Boolean((event.shell && event.shell.interrupted) || (event.narr && event.narr.interrupted)),
        });
      }
      delete event.shell; // la orden entera y su salida no van al registro ni a la interfaz
      // Al pararse: primero, las pruebas (que las pase si cambió código sin pasarlas, o que
      // no termine sin más si han fallado); después (en el siguiente Stop), la revisión de
      // Codex. Si el turno se para con las pruebas sin pasar, la interfaz se lo dice al usuario.
      // Con SuperPowers, antes que todo eso, la pasada final (una vez por turno, si cambió algo):
      // en ella pasa las pruebas, así que el recordatorio de pruebas llega después solo si no lo hizo.
      // Al cerrarla con «Guardar estado y cerrar», no se le pide nada más: solo el resumen.
      if (event.event === 'Stop' && !isClosing(tabId)) {
        event.superAsk = superpowers.willAsk(tabId);
        // Codex revisa mientras Claude hace la pasada final (lo que encuentre, al terminarla).
        if (event.superAsk) review.startEarly(tabId);
        // Tras la pasada final (que ya pide las pruebas), no se le vuelve a pedir pasarlas.
        event.testsAsk = !event.superAsk && !(tabs.get(tabId) || {}).superAsked && testcheck.willAsk(tabId);
        // Lo que dice de las pruebas, contrastado con lo visto: si las da por buenas y fallaron, se
        // le retiene una vez (como al recordatorio, y Codex revisa en el siguiente Stop); si no
        // cuadra de otra forma, solo un aviso en el panel.
        event.testFacts = testcheck.facts(tabId); // también para el panel (el contraste a fondo de SuperPowers)
        const said = event.superAsk || event.testsAsk ? null : claims.atStop(tabId, event.narr && event.narr.last, event.testFacts);
        event.claimAsk = Boolean(said && said.ask);
        event.claimWarn = said && said.warn ? said.warn : null;
        const held = event.superAsk || event.testsAsk || event.claimAsk; // ClaudHome le pide algo más: sigue
        event.reviewing = !held && review.willReview(tabId, event);
        event.testsFailing = held ? null : testcheck.failing(tabId);
        // El resumen de la pasada (panel «Actividad»): cuando ya no queda nada que pedirle.
        if (!held) {
          const verdict = testcheck.verdict(tabId);
          // Para medir lo que aporta SuperPowers: cada tarea que ha cambiado algo, con o sin él,
          // al terminar de verdad (si Codex va a revisar, al saber lo que dice).
          if (!event.reviewing) measureTurn(tabId);
          const pass = superpowers.summary(tabId, { tests: verdict, codex: event.reviewing, facts: testcheck.facts(tabId) });
          if (pass) {
            event.superPass = pass;
            ideas.turnDone(tabId, (tabs.get(tabId) || {}).spRequest || '');
          }
        }
      }
      // Con /clear la pestaña pasa a otra conversación: los hooks llevan la actual.
      const tab = tabs.get(tabId);
      if (event.sessionId && tab && tab.folder) tab.session = event.sessionId;
      if (event.cwd && tab) tab.cwd = event.cwd; // donde trabaja ahora (para preguntar a Codex)
      // La carpeta del agente que va a pedir una segunda opinión (puede ser un subagente en otra copia).
      if (event.event === 'PreToolUse' && event.toolName === `mcp__${CODEX_SERVER}__${codex.OPINION_TOOL.name}` && tab) tab.opinionCwd = event.cwd;
      if (limits && (event.event === 'Stop' || event.event === 'StopFailure')) limits.refreshSoon();
      // El panel «Actividad», después de contestar al hook (lee el registro de la conversación) y
      // en el orden de llegada, con lo que ya se sabe de Stop (pruebas, revisión).
      const forActivity = { ...event };
      // Los cambios del plan llegan dos veces (relayed, hooks.js): se cuentan una. El plan mira las dos.
      if (!event.relayed) setImmediate(() => narrator.event(tabId, forActivity));
      if (planTracker) planTracker.event(tabId, forActivity); // el plan, al pie del panel

      delete event.narr; // solo para el panel «Actividad»
      delete event.testRuns; // solo para la ficha del plan
      send('hook', tabId, event);
    });
    // Sin el hook Interrupt (Claude Code anterior a la 2.1.335) no hay aviso: se mira el registro y el título.
    maybeInterrupted = createInterruptWatch({ tabs, stopped: (tabId) => userStopped(tabId) });
    // ¿Conoce Claude Code el hook Interrupt? Mientras no se sabe, las pestañas arrancan sin él.
    checkClaudeVersion();
    // Solo para pruebas: los mensajes se bloquean antes de llegar al modelo (no gastan tokens).
    hookServer.blockPrompts = DEV && Boolean(process.env.CLAUDES_BLOCK_PROMPTS);
    // Contexto del proyecto (context.js). Cada documento, carpeta o enlace lleva una ficha con lo que
    // contiene (context-cards.js): la prepara Haiku aparte, con la cuenta del usuario, y lo que se le
    // envía queda en el «Log».
    const web = createWeb({ net });
    const pdf = windowsPdf();
    const cardRunner = createRunner({ env: haikuEnv, workDir: () => path.join(app.getPath('temp'), 'Claudes-haiku'), timeout: 3 * 60 * 1000 });
    const cards = createCards({
      dir: () => path.join(app.getPath('userData'), 'fichas'),
      reader: createReader({ pdf, web, shrink: shrinkWith(nativeImage) }),
      ask: async (system, blocks) => {
        const exe = sessions.findClaude();
        return exe ? streamText((await cardRunner.run(command(exe, blockArgs(system)), blockInput(blocks))).stdout) : null;
      },
      record: (item, names, tabId) => {
        if (!netlog) return;
        const host = item.url ? new URL(item.url).hostname : '';
        const outside = isPublicHost(host);
        netlog.record({
          tabId, kind: 'ficha', target: item.url || item.path, dest: outside ? `${host} y Anthropic` : 'Anthropic', external: outside,
          detail: `Para que Claude sepa qué contiene (Haiku)${names.length ? `. Archivos: ${names.join(', ')}` : ''}`,
        });
      },
      log: appLog,
      onReady: (key) => contexts.cardChanged(key),
    });
    stopCards = () => { cards.stop(); cardRunner.stop(); pdf.stop(); };
    // Las de lo que ya no está en ninguna pestaña, ni abierta ni en «Recientes», se borran: al abrir
    // y cada 6 horas.
    const pruneCards = () => {
      const items = savedItems(store.get('ui', null));
      if (items) cards.prune(items).catch((err) => appLog(`fichas: no se han podido limpiar (${err.message})`));
    };
    setTimeout(pruneCards, 60 * 1000).unref();
    setInterval(pruneCards, 6 * 3600 * 1000).unref();
    instructions = createInstructions({ store });
    contexts = createContext({
      app, log: appLog, cards, store, generalText: () => instructions.text(),
      // Mientras la sesión espera a sus fichas, se dice en su terminal; se borra antes de que arranque Claude.
      onWait: (tabId, waiting) => send('pty:data', tabId, waiting ? '\x1b[2m  Preparando el contexto del proyecto…\x1b[0m' : '\r\x1b[2K'),
    });
    // Uso del contexto de cada sesión: se avisa a la interfaz cuando cambia el porcentaje.
    // Límites de uso del plan: llegan con los mismos datos, en cualquier pestaña. También
    // se cuentan los tokens de la conversación de cada pestaña.
    limits = new Limits({ store, send, log: appLog, openSessions: () => tabs.sessions() });
    // Perfiles de Claude Code (una cuenta cada uno): sus carpetas al día antes de que arranque
    // ninguna sesión; el correo de cada uno, después, sin esperar.
    // CLAUDES_PROFILES_DIR: para probar desde el código con cuentas de verdad sin tocar las de la app
    // instalada. Solo junto con CLAUDES_USER_DATA (si no, la lista guardada sería la de la app de
    // siempre) y en ruta absoluta (las pestañas arrancan en la carpeta de su proyecto).
    const profilesDir = process.env.CLAUDES_USER_DATA && process.env.CLAUDES_PROFILES_DIR ? path.resolve(process.env.CLAUDES_PROFILES_DIR) : undefined;
    profiles = createProfiles({ store, log: appLog, findClaude: sessions.findClaude, env: () => childEnv({}), root: profilesDir, onLogin: (info) => send('profiles:loginStarted', info) });
    profiles.ensure();
    const accountInfo = () => { const all = profiles.list(); const active = all.find((p) => p.active) || {}; return { email: active.email || null, count: all.length, index: Math.max(0, all.indexOf(active)) }; };
    limits.setProfile(profiles.active(), accountInfo());
    profiles.refresh().then(() => { limits.setProfile(profiles.active(), accountInfo()); send('profiles:update', profiles.list()); }).catch((err) => appLog(`perfiles: ${err.message}`));
    profiles.accountInfo = accountInfo;
    // ¿Sigue abierta alguna sesión que arrancó con ese perfil? (también una pestaña que se está
    // cerrando, o una que no ha salido al pararla): mientras tanto, su carpeta no se borra.
    profiles.inUse = (id) => [...startingWith.values()].includes(id) || [...tabs.map].some(([tabId, tab]) => tab.profile === id && ptys.has(tabId))
      || ptys.lingering().some((held) => held.profile === id); // la de una pestaña ya cerrada cuyo proceso no ha salido
    systemUsage = new SystemUsage({ send });
    // Cada arranque de una pestaña lleva su número en la dirección de su línea de estado.
    hookServer.launchOf = (tabId) => (tabs.get(tabId) || {}).launch;
    hookServer.onStatus = (tabId, data, launch = null) => {
      const tab = tabs.get(tabId);
      if (!tab || (launch !== null && launch !== tab.launch)) return; // de una pestaña ya olvidada (cerrada, con su proceso aún saliendo) o de su proceso anterior, que llega tarde
      // Los límites son de la cuenta con la que arrancó esa sesión (hasta que arranca, aún no la tiene).
      if (tab.profile) limits.fromStatus(data, tab.profile, `${tabId}#${tab.launch}`);
      limits.refreshSoon();
      // El modelo y el esfuerzo de la sesión (barra inferior), cuando cambian.
      const model = modelFrom(data);
      const known = tab && tab.model;
      if (model && tab && (!known || known.name !== model.name || known.effort !== model.effort || known.fast !== model.fast)) {
        tab.model = model;
        send('session:model', tabId, model);
      }
      const usage = usageFrom(data);
      if (!usage) return;
      const last = tab && tab.usage;
      if (last && last.pct === usage.pct && last.size === usage.size) return;
      if (tab) tab.usage = usage;
      send('session:usage', tabId, usage);
    };
    // Con cada mensaje, lo que la sesión tenga que saber: el estilo del botón «Resumido» si ha
    // cambiado, cuándo pedir ayuda a Codex… y, en una respuesta aparte, lo que ha cambiado del
    // contexto del proyecto (también al vaciarse o resumirse la conversación).
    // Y tras cada edición de Claude, los avisos de buenas prácticas: si el archivo ha
    // crecido hasta un escalón (growth.js) o si lleva una clave escrita (secrets.js).
    growth = new Growth({ store, log: appLog });
    secrets = new Secrets({ store, log: appLog });
    hookServer.respond = async (tabId, eventName, event, signal) => {
      // Antes de cada herramienta que puede cambiar algo, el plan mira lo que cambió la anterior
      // (plan-files.js): como mucho 1,5 s, y casi siempre ya está mirado.
      if (eventName === 'PreToolUse') {
        if (planTracker) await planTracker.ready(tabId, event);
        return null;
      }
      // Al pararse Claude: la revisión de Codex, si toca.
      if (eventName === 'Stop') {
        if (isClosing(tabId)) return null; // al cerrarse, su proceso termina y el turno se da por acabado (ptys)
        let answer;
        if (event.superAsk) answer = await superpowers.answer(tabId, testcheck.facts(tabId));
        else if (event.testsAsk) answer = await testcheck.answer(tabId);
        else answer = await (event.claimAsk ? claims.answer(tabId) : review.onStop(tabId, event, signal));
        // El turno solo acaba si no se le retiene (para «Optimiza»: no aplicar con Claude trabajando).
        if (!(answer && answer.decision === 'block')) turnsOpen.delete(tabId);
        return answer;
      }
      // La tercera vez seguida que falla la misma orden: que pare y piense (loops.js).
      if (eventName === 'PostToolUseFailure') return event && event.loopAsk ? loops.answer(tabId) : null;
      // Al presentar un plan: la crítica de Codex, si toca.
      if (eventName === 'PlanReview') return review.onPlan(tabId, event, signal);
      if (eventName === 'ContextUpdate') {
        contexts.refresh(tabId); // por si ha cambiado algún documento (se sabrá con el siguiente mensaje)
        return contexts.pendingUpdate(tabId, { session: event.sessionId, signal });
      }
      if (eventName === 'ContextStart') {
        contexts.restarted(tabId, { source: event.source, session: event.sessionId });
        return contexts.pendingUpdate(tabId, { event: 'SessionStart', session: event.sessionId, signal });
      }
      if (eventName === 'PostToolUse') {
        const tab = tabs.get(tabId);
        const file = event && EDIT_TOOLS.has(event.toolName) && event.toolInput && event.toolInput.file;
        // Una ruta relativa se resuelve con la carpeta de trabajo de la sesión (puede ser
        // una subcarpeta); el proyecto, para recordar lo avisado, es la carpeta de la pestaña.
        if (!file || !tab || !tab.folder) return null;
        // Cada aviso con su propio límite, por debajo del de la respuesta: si uno se retrasa,
        // el otro llega igual. Lo que acaba fuera de plazo no se anota (lo comprueban antes).
        const within = (promise) => Promise.race([promise, new Promise((resolve) => { setTimeout(resolve, NOTICE_LIMIT, null); })]);
        const notices = (await Promise.all([
          within(growth.edited(tab.folder, file, { base: event.cwd, budget: NOTICE_BUDGET, defer: true })),
          within(secrets.edited(tab.folder, file, { base: event.cwd, budget: NOTICE_BUDGET, defer: true })),
        ])).filter(Boolean);
        // Solo se anota lo avisado si el aviso llega a Claude (si no, se repetirá).
        if (signal && signal.aborted) return null;
        notices.forEach((n) => n.commit());
        const notice = notices.map((n) => n.notice).join('\n\n');
        return notice ? { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: notice } } : null;
      }
      if (eventName !== 'UserPromptSubmit') return null;
      const parts = [];
      const styleText = style.update(tabId);
      if (styleText) parts.push(styleText);
      // «Codex asesora»: cuándo pedir la segunda opinión (o que se ha apagado), si la sesión no lo sabe.
      const advisor = event && event.agentReport ? null : review.advisorNote(tabId, event && event.prompt, event && event.sessionId);
      if (advisor) parts.push(advisor);
      // SuperPowers: cómo trabajar (habilidades, agentes, pasada final), si la sesión no lo sabe.
      const powers = event && event.agentReport ? null : superpowers.note(tabId, event);
      if (powers) parts.push(powers);
      // SuperPowers y una petición que parece un fallo: reproducirlo antes de arreglarlo.
      const bug = event && event.agentReport ? null : superpowers.bugHint(tabId);
      if (bug) parts.push(bug);
      return parts.length ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: parts.join('\n\n') } } : null;
    };
    hookServer.mcp = createMcp({
      name: 'claudes-codex',
      version: app.getVersion(),
      // La segunda opinión siempre; las imágenes, si están activadas; las capturas de pantalla,
      // solo en las pestañas con SuperPowers (también al llamarla: mcp.js mira la lista).
      tools: (tabId) => [...codexState.tools(), ...(superpowers && superpowers.on(tabId) ? [CAPTURE_TOOL] : [])],
      callTool: async (tabId, name, args, signal) => {
        if (name === CAPTURE_TOOL.name) {
          const tab = tabs.get(tabId) || {};
          // Las páginas de la carpeta del proyecto y de sus copias de trabajo de git (las ideas se
          // prueban en una). La carpeta en la que trabaja la sesión solo sirve para las rutas
          // relativas, y solo si es una de ellas: no abre otras.
          const roots = [tab.folder, ...await worktreeRoots(tab.folder)].filter(Boolean);
          const base = tab.cwd && inside(tab.cwd, roots) ? tab.cwd : tab.folder;
          return capture.take(tabId, args, { roots, base, signal }).then((shot) => {
            superpowers.captured(tabId, shot.images); // la pasada final sabe que ha mirado la pantalla
            if (narrator) narrator.captured(tabId, shot.files); // y el panel «Actividad», sus miniaturas
            if (planTracker && Array.isArray(shot.files)) planTracker.captured(tabId, shot.files.length); // y el punto del plan
            logCdn(tabId, shot);
            return shot;
          });
        }
        return name === codex.OPINION_TOOL.name ? review.secondOpinion(tabId, args, signal) : codexState.drawImage(tabId, args, signal);
      },
    });
    const innerMcp = hookServer.mcp;
    hookServer.mcp = (tabId, body, signal) => {
      const methods = [].concat(body).map((m) => (m && m.method) || '?').join(', ');
      if (DEV && process.env.CLAUDES_LOG_HOOKS) console.log('[mcp]', methods);
      appLog(`MCP de ${tabLabel(tabId)}: ${methods}`);
      return innerMcp(tabId, body, signal);
    };
    await hookServer.start();
    pasteboard.cleanOld();
    previewer = createPreview({ app, nativeImage });
    previewer.cleanTemp();
    codexState.restore({ enabled: store.get('codexImages', false) });
    style.brief = store.get('briefMode', false) === true;
    codexState.refresh().catch(() => { /* se reintentará al consultar el estado */ });
    codexState.start();
    updater = new Updater({
      app, net, shell, log: appLog, logsDir,
      onChange: (info) => {
        send('update:changed', info);
        // Solo para pruebas automáticas: actualizar en cuanto haya versión nueva.
        if (process.env.CLAUDES_UPDATE_AUTO && info.status === 'available') setImmediate(() => updater.start());
      },
      onReady: restartToUpdate, // ya se aceptó con «Update»
    });
    updater.noteAttempt(store.get('updateAttempt', null));
    store.set('updateAttempt', null);
    updater.schedule();
    // «Log»: lo que ha visto Claude y lo que sale hacia internet, a partir de los hooks.
    netlog = new NetLog({
      logsDir,
      send,
      tabName: (id) => (tabs.get(id) || {}).name || null,
      cwdOf: (id) => (tabs.get(id) || {}).folder || null,
    });
    // «Workflow»: el mapa del proyecto, con Codex si está (no gasta del plan de Claude) o con
    // Claude Code en un proceso aparte. Independiente de la sesión de la pestaña.
    workflow = createWorkflow({
      codexState, codex,
      model: () => models.codexModel('map'),
      fitEffort: (model, effort) => models.codexEffort(model, effort),
      findClaude: sessions.findClaude,
      env: haikuEnv,
      workDir: () => path.join(app.getPath('temp'), 'Claudes-workflow'),
      dir: () => path.join(app.getPath('userData'), 'workflow'),
      send, log: appLog,
      netlog: () => netlog,
      engine: DEV && ['codex', 'claude'].includes(process.env.CLAUDES_WORKFLOW_ENGINE) ? process.env.CLAUDES_WORKFLOW_ENGINE : null,
      // Sin Codex, con el plan de Claude al 80 % o más, el mapa no se rehace solo.
      planBusy: () => {
        const plan = limits ? limits.snapshot().plan : null;
        return Boolean(plan && ['five_hour', 'seven_day'].some((k) => plan[k] && plan[k].pct >= 80));
      },
    });
    const pluginNames = style.prepare();
    appLog(`plugins preparados (el de SuperPowers y el del plan, solo en sus pestañas): ${pluginNames.join(', ') || 'ninguno'}${gitBash ? '' : ' (sin Git Bash, sin el explicativo)'}`);
    registerIpc({
      electron: { app, ipcMain, dialog, Notification, Menu, clipboard, shell },
      DEV, store, wm, ptys, pasteboard, hookServer, contexts, tabs, logger, logsDir, appLog, send,
      sessions, shellList, createPty, sessionSettings, codex, codexState, review, style, limits, systemUsage, web,
      previewer, netlog, updater, restartToUpdate, optimizeHints, narrator, workflow, planTracker, ideas, powerStats, gitHere, reviewGit, maybeInterrupted, profiles, instructions, autoBackground, models,
    });
    limits.start();
    systemUsage.start();
    powerMonitor.on('resume', () => systemUsage.restart()); // tras una suspensión, de cero
    await wm.create();
    // Con la ventana ya abierta (no retrasa el arranque): ¿hay modelos nuevos de Anthropic o de OpenAI?
    models.refresh();
  };
  app.whenReady().then(() => boot(start, { app, dialog, logsDir }));

  app.on('window-all-closed', () => {
    ptys.killAll();
    if (profiles) profiles.cancelAll(); // no queda abierta la ventana de Claude Code de un inicio de sesión
    codex.stopReviews(); // una revisión de Codex en marcha no sigue tras cerrar
    codexState.stop();
    if (optimizeChecker) optimizeChecker.stop(); // una pregunta a Haiku en marcha no sigue tras cerrar
    if (optimizePrep) optimizePrep.stop(); // ni la preparación de una mejora (la oferta lista se conserva)
    if (optimizeGuard) optimizeGuard.stop();
    if (ideas) ideas.stop(); // ni la de las ideas
    stopCards(); // ni las de las fichas del contexto
    if (narrator) narrator.stop();
    if (workflow) workflow.stop(); // un mapa a medias no sigue tras cerrar
    if (hookServer) hookServer.stop();
    if (limits) limits.stop();
    if (systemUsage) systemUsage.stop();
    // Con una versión nueva lista, se instala ahora que Claudes se cierra.
    const attempt = updater ? updater.installOnQuit() : null;
    if (attempt && store) store.set('updateAttempt', attempt);
    if (store) store.flush();
    app.quit();
  });
}
