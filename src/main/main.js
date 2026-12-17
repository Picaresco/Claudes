// Proceso principal de ClaudHome: crea las piezas en orden y las une. Cada pieza vive en su módulo:
// la ventana (window.js), los procesos de terminal (ptys.js), el arranque de la sesión de cada pestaña
// (launch.js), los avisos de Claude Code (hooks.js y hook-routes.js), lo que pasa a varias piezas a la
// vez en una sesión (session-events.js), el git de SuperPowers (git-here.js), el entorno de los
// ayudantes (account-env.js), el cierre (shutdown.js), lo que se sabe de cada pestaña (tabs.js) y de
// Codex (codex-state.js), y los canales con la interfaz (ipc.js y los *-ipc.js de cada área).
const { app, BrowserWindow, ipcMain, dialog, Notification, Menu, clipboard, shell, screen, net, nativeImage, powerMonitor, session, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');
const pty = require('node-pty');
const { Store } = require('./store');
const { createHookServer } = require('./hook-routes');
const { createMcp } = require('./mcp');
const sessions = require('./sessions');
const codex = require('./codex');
const { Updater } = require('./updater');
const { createPreview } = require('./preview');
const { createContext } = require('./context');
const { createInstructions } = require('./instructions');
const { createCards, savedItems } = require('./context-cards');
const { createReader, shrinkWith, windowsPdf } = require('./context-read');
const { createWeb } = require('./web-page');
const { NetLog, OWN_MCP, isPublicHost } = require('./netlog');
const { Limits } = require('./limits');
const { createProfiles } = require('./profiles');
const { SystemUsage } = require('./system-usage');
const { Growth, norm: normPath } = require('./growth');
const { createReview, isGitRepo } = require('./review');
const { createReviewGit } = require('./review-git');
const { Secrets } = require('./secrets');
const { createTestReminder, detectTests } = require('./testcheck');
const { createClaims } = require('./claims');
const { createLoops } = require('./loops');
const { createCodexState } = require('./codex-state');
const { appCodexUpdate, updateEnabled } = require('./codex-update');
const { createCodexMedia, electronPrepare, MEDIA_TOOL } = require('./codex-media');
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
const { createPlanTracker, planMemory } = require('./plan');
const { createAutoBackground } = require('./auto-background');
const { createSuperpowers } = require('./superpowers');
const { createShellChanges } = require('./shell-changes');
const { boot } = require('./boot');
const { createInterruptWatch } = require('./interrupted');
const { INTERRUPT_HOOK, atLeast, claudeVersion } = require('./claude-version');
const { createCapture, hardenNetwork, CAPTURE_TOOL, inside } = require('./capture');
const { createIdeas } = require('./ideas');
const { createPowerStats } = require('./power-stats');
const digest = require('./workflow-digest');
const { maskSecrets } = require('./secrets');
const { worktreeRoots } = require('./worktrees');
const { jsonIn, command, blockArgs, blockInput, streamText, createRunner } = require('./haiku');
const { Tabs } = require('./tabs');
const { createStopFlow } = require('./stop-flow');
const { createGuard } = require('./guard');
const { createGuardKey, validKey } = require('./guard-key');
const { createAppLog, localStamp } = require('./applog');
const { gitBash, shellList, childEnv } = require('./shells');
const { createPtys } = require('./ptys');
const { createLauncher } = require('./launch');
const { createHandoff } = require('./handoff');
const { createClipboard } = require('./clipboard');
const { createWindowManager } = require('./window');
const { createStyle } = require('./style');
const { userSettings, configDir } = require('./claude-config');
const { createThemes, ownTheme, modeOf } = require('./theme');
const { createModels, probeClaude, probeCodex } = require('./models');
const { createGitHere } = require('./git-here');
const { createHelperEnv, createInUse } = require('./account-env');
const { ptyEvents, shellFound, reviewEvents } = require('./session-events');
const { quitApp, afterCrash } = require('./shutdown');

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
let handoff = null; // conversaciones que Claude Code tiene en su servicio de segundo plano (handoff.js)
let models = null; // los modelos que ofrecen ahora Claude Code y Codex (models.js)
let codexUpdate = null; // Codex al día: su última versión, instalada sola (codex-update.js)
let codexMedia = null; // «entender_medio»: lo que se oye y se ve en un audio o un vídeo (codex-media.js)
let systemUsage = null; // CPU y memoria del equipo en los últimos 2 minutos (system-usage.js)
let growth = null; // aviso de archivos de código que crecen mucho (growth.js)
let review = null; // Codex como segundo revisor del código (review.js)
let guardKeys = null; // el token de OpenRouter de los «Agentes de seguridad», cifrado (guard-key.js)
let secrets = null; // aviso de claves y contraseñas escritas en los archivos (secrets.js)
let testcheck = null; // pruebas antes de terminar (testcheck.js)
let claims = null; // lo que dice Claude al terminar, contrastado con lo visto (claims.js)
let loops = null; // la misma orden fallando una y otra vez (loops.js)
let superpowers = null; // SuperPowers por pestaña: pasada final y cómo trabajar (superpowers.js)
let shellChanges = null; // …y lo que cambian sus órdenes de terminal en el proyecto (shell-changes.js)
let maybeInterrupted = null; // ¿ha parado el usuario a Claude? (interrupted.js)
let claudeProbe = { key: null, promise: Promise.resolve() }; // la última vez que se miró la versión de Claude Code
let capture = null; // capturas de pantalla para la revisión visual de SuperPowers (capture.js)
let ideas = null; // ideas para el proyecto de SuperPowers (ideas.js)
let powerStats = null; // lo que aporta SuperPowers en cada proyecto (power-stats.js)
let reviewGit = null; // «Codex no puede revisar aquí»: ofrecer git donde falta (review-git.js)
const capturesDir = () => path.join(app.getPath('userData'), 'capturas');
let optimizePrep = null; // «Optimiza»: la preparación en segundo plano (optimize-prep.js)
let optimizeGuard = null; // y su guardia (optimize-guard.js)
let optimizeHints = null; // «Optimiza»: cuándo, con qué permiso y qué mejora hay lista (optimize-hint.js)
let optimizeChecker = null; // la segunda mirada de Haiku (optimize-check.js)
let narrator = null; // panel «Actividad»: lo que hace Claude, contado por Haiku (narrator.js)
let workflow = null; // botón «Workflow»: el mapa del proyecto (workflow.js)
let planTracker = null; // el plan de cada pestaña, al pie del panel «Actividad» (plan.js)

const logsDir = () => path.join(app.getPath('userData'), 'logs');
const logger = createAppLog(logsDir); // registro de depuración (applog.js)
const appLog = logger.log;
const tabs = new Tabs(); // lo que se sabe de cada pestaña (tabs.js)
// Lo que se decide cuando Claude va a terminar: pasada, pruebas, contraste y revisión (stop-flow.js).
const stopFlow = createStopFlow({ tabs, parts: () => ({ superpowers, testcheck, claims, review, ideas, powerStats }) });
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

// Lo que se avisa a la interfaz desde los procesos: si el de Claude sale sin avisar, también lo saben
// el panel «Actividad», el plan y los demás (session-events.js).
const ptys = createPtys({
  pty,
  send: ptyEvents({ send, turnsOpen, parts: () => ({ narrator, planTracker, autoBackground, shellChanges }) }),
  log: appLog,
  label: tabLabel,
});
// Ctrl+B por el usuario cuando escribe con una orden larga en marcha (auto-background.js).
const autoBackground = createAutoBackground({
  write: (tabId, data) => ptys.write(tabId, data),
  log: (tabId) => appLog(`${tabLabel(tabId)}: has escrito con una orden en marcha; ClaudHome la pasa a segundo plano (Ctrl+B)`),
});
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

// El entorno de las preguntas a Haiku y Sonnet: con la cuenta del usuario, nunca con una clave de API
// (account-env.js). Si esa cuenta ya no está, null: no se pregunta.
const haikuEnv = createHelperEnv({ profiles: () => profiles, childEnv });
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

// Modo día o noche (botón del sol y la luna): el tema de Claude Code con que se abre cada sesión
// (theme.js). Se queda con él hasta que se vuelve a abrir.
const themes = createThemes({
  mode: () => modeOf(store && store.get('appTheme', 'night')),
  own: () => ownTheme({ configDir: configDir(), home: require('os').homedir(), custom: Boolean(process.env.CLAUDE_CONFIG_DIR) }),
});

// Ajustes de Claude Code que Claudes añade a la sesión de una pestaña. `allow` son
// las reglas para leer sin preguntar los documentos del contexto del proyecto. `launching`: la
// sesión se está abriendo (elige su tema); si no, se rehacen los de una ya abierta (conserva el suyo).
function sessionSettings(tabId, allow = [], launching = false) {
  const mine = userSettings();
  // Dictado activado y los plugins integrados que toquen (style.js).
  // (El dictado arranca en modo «mantener»: el botón del micrófono decide si le llega la tecla; settings-ipc.js.)
  const settings = { voice: { enabled: true, mode: 'hold' }, ...style.sessionSettings(mine) };
  // Sin idioma, Claude Code dicta en inglés. Ese mismo ajuste fija el idioma de las
  // respuestas; si el usuario ya ha elegido uno, se respeta el suyo.
  if (!(typeof mine.language === 'string' && mine.language.trim())) settings.language = 'spanish';
  if (allow.length) settings.permissions = { allow };
  // Línea de estado que solo le pasa a la app el uso del contexto (no muestra nada).
  // Si el usuario tiene la suya, se respeta y la pestaña se queda sin indicador.
  if (!mine.statusLine) settings.statusLine = { type: 'command', command: hookServer.statusLineCommand(tabId), padding: 0 };
  const theme = launching ? themes.forLaunch(tabId) : themes.forTab(tabId);
  if (theme) settings.theme = theme;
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

// El git local de SuperPowers y de «Codex asesora» (git-here.js): crearlo, si se puede, y el aviso de
// los cambios en carpetas que quedaron fuera de su foto.
const { powerGit, tellLeftOut, gitUnsuitable, gitHere } = createGitHere({ tabs, codexState, review: () => review, log: appLog, send, label: tabLabel });

// El arranque de la sesión de una pestaña vive en launch.js. startingWith: la cuenta con la que
// está arrancando cada pestaña (mientras arranca aún no hay proceso, y su cuenta no se puede quitar).
const { createPty, startingWith } = createLauncher({
  DEV, ptys, tabs, appLog, tabLabel, style, codexState, logger, logsDir, autoBackground, capturesDir, checkClaudeVersion, sessionSettings, powerGit, CODEX_SERVER,
  // Lo que se crea después de abrir la app: se lee en cada arranque.
  get profiles() { return profiles; },
  get handoff() { return handoff; },
  get contexts() { return contexts; },
  get hookServer() { return hookServer; },
  get models() { return models; },
  get review() { return review; },
  get superpowers() { return superpowers; },
  get planTracker() { return planTracker; },
  get optimizeHints() { return optimizeHints; },
});

// ── Arranque ───────────────────────────────────────────────────────

// Lo que se para al cerrar o al caerse la interfaz (shutdown.js), al momento: lo que aún no se ha
// creado llega como null.
const shutdownParts = () => ({
  app, ptys, profiles, codex, codexState, codexUpdate, optimizeChecker, optimizePrep, optimizeGuard, ideas,
  stopCards, narrator, workflow, hookServer, limits, systemUsage, updater, store,
});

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
      onCrash: () => afterCrash(shutdownParts), // shutdown.js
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
    // Codex al día (codex-update.js): al arrancar y cada 6 horas instala solo su última versión, para
    // que salgan sus modelos nuevos. Desde el código no (las pruebas no tocan el Codex del equipo), salvo que se pida.
    codexMedia = createCodexMedia({
      prepare: electronPrepare({ BrowserWindow, session }), server: () => codex.server, model: () => models.codexMedia(), enabled: () => Boolean(review && review.enabled && codexState.advisorUsable()),
      tabs, busy: (delta, tabId, what) => codexState.adviseBusy(delta, tabId, what, 'opinion'), record: (r) => { if (netlog) netlog.record(r); }, log: appLog, tempRoot: () => path.join(app.getPath('temp'), 'Claudes-medios'),
    });
    codexUpdate = appCodexUpdate({
      app, codex, codexState, store, models: () => models, log: appLog,
      enabled: () => updateEnabled(app),
    });
    // El token de OpenRouter de los «Agentes de seguridad», cifrado en la carpeta de datos (guard-key.js).
    guardKeys = createGuardKey({ safeStorage, file: path.join(app.getPath('userData'), 'openrouter.key') });
    guardKeys.ready(); // se descifra ya, una vez: hasta entonces el escudo solo tiene la variable de entorno
    // Codex como segundo revisor (review.js): se crea antes que el servidor de hooks.
    review = createReview({
      model: () => models.codexModel('review'),
      securityModel: () => models.codexSecurity(), // lo de seguridad, con el que no se niega (models.js)
      fitEffort: (model, effort) => models.codexEffort(model, effort),
      // El escudo: DeepSeek y GLM por OpenRouter (guard.js), con el interruptor «Agentes de seguridad» de la
      // rueda y el token guardado cifrado (guard-key.js); si no, el de la variable OPENROUTER_API_KEY.
      guard: createGuard({
        log: appLog,
        enabled: () => store.get('guardEnabled', false) === true,
        key: () => guardKeys.get() || (validKey(process.env.OPENROUTER_API_KEY) ? process.env.OPENROUTER_API_KEY.trim() : null),
      }),
      onGuard: (event) => codexState.guard(event),
      tabs, store, usable: codexState.advisorUsable, codex, log: appLog, logsDir,
      // El resultado también le llega al panel «Actividad» y a stop-flow.js (session-events.js).
      send: reviewEvents({ send, parts: () => ({ narrator, stopFlow }) }),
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
    // Con SuperPowers, lo que cambia una orden de la terminal también cuenta como un cambio del turno:
    // tiene su pasada final y, si es código, la revisión de Codex (que lo trata como una edición).
    shellChanges = createShellChanges({
      folderOf: (tabId) => (tabs.get(tabId) || {}).folder || null,
      wanted: (tabId) => superpowers.on(tabId),
      found: shellFound({ tabs, parts: () => ({ superpowers, review, testcheck, narrator }) }), // session-events.js
      log: appLog,
    });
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
          cwd, model, effort: models.codexEffort(model), timeout: 3 * 60 * 1000,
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
          cwd, prompt, model: improveModel, effort: models.codexEffort(improveModel), signal, timeout: 12 * 60 * 1000,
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
    planTracker = createPlanTracker({ send, folderOf: (tabId) => (tabs.get(tabId) || {}).folder || null, log: appLog, memory: planMemory(store) });
    // Los avisos de Claude Code y su reparto (hook-routes.js): las piezas se piden al llegar cada aviso,
    // porque algunas se crean después de arrancar el servidor (el «Log», por ejemplo).
    const hooks = createHookServer(path.join(app.getPath('userData'), 'hooks'), {
      tabs, turnsOpen, send, log: appLog, isClosing, tellLeftOut,
      opinionTool: `mcp__${CODEX_SERVER}__${codex.OPINION_TOOL.name}`,
      logHooks: DEV && Boolean(process.env.CLAUDES_LOG_HOOKS),
      parts: () => ({
        netlog, autoBackground, review, testcheck, superpowers, shellChanges, claims, loops, contexts,
        optimizeHints, narrator, planTracker, limits, growth, secrets, style, stopFlow,
      }),
    });
    hookServer = hooks.server;
    const userStopped = hooks.userStopped;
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
    // Antes de retomar una conversación se mira si la tiene abierta el servicio de segundo plano de
    // Claude Code, con cada cuenta (cada una tiene el suyo). Desde la carpeta de la app, como la versión.
    handoff = createHandoff({
      findClaude: sessions.findClaude,
      accounts: () => profiles.list().map((p) => ({ id: p.id, env: profiles.envFor(p.id) })),
      env: () => childEnv({}),
      log: appLog,
      cwd: app.getPath('userData'),
    });
    const accountInfo =() => { const all = profiles.list(); const active = all.find((p) => p.active) || {}; return { email: active.email || null, count: all.length, index: Math.max(0, all.indexOf(active)) }; };
    limits.setProfile(profiles.active(), accountInfo());
    profiles.refresh().then(() => { limits.setProfile(profiles.active(), accountInfo()); send('profiles:update', profiles.list()); }).catch((err) => appLog(`perfiles: ${err.message}`));
    profiles.accountInfo = accountInfo;
    // ¿Sigue abierta alguna sesión que arrancó con ese perfil? Mientras tanto, su carpeta no se borra (account-env.js).
    profiles.inUse = createInUse({ startingWith, tabs, ptys });
    systemUsage = new SystemUsage({ send });
    // Tras cada edición de Claude, los avisos de buenas prácticas (los da hook-routes.js): si el archivo
    // ha crecido hasta un escalón (growth.js) o si lleva una clave escrita (secrets.js).
    growth = new Growth({ store, log: appLog });
    secrets = new Secrets({ store, log: appLog });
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
            superpowers.captured(tabId, shot.images, shot.widths); // la pasada final sabe que ha mirado la pantalla, y a qué anchos
            if (narrator) narrator.captured(tabId, shot.files); // y el panel «Actividad», sus miniaturas
            if (planTracker && Array.isArray(shot.files)) planTracker.captured(tabId, shot.files.length); // y el punto del plan
            logCdn(tabId, shot);
            return shot;
          });
        }
        if (name === MEDIA_TOOL.name) return codexMedia.understand(tabId, args, signal);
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
    codexState.start(); codex.startServer(appLog); // y el Codex compartido, que se abre al primer uso (codex-api.js)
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
      sessions, shellList, createPty, sessionSettings, codex, codexState, review, guardKeys, style, limits, systemUsage, web,
      previewer, netlog, updater, restartToUpdate, optimizeHints, narrator, workflow, planTracker, ideas, powerStats, gitHere, reviewGit, maybeInterrupted, profiles, instructions, autoBackground, models, shellChanges,
    });
    limits.start();
    systemUsage.start();
    powerMonitor.on('resume', () => systemUsage.restart()); // tras una suspensión, de cero
    await wm.create();
    // Con la ventana ya abierta (no retrasa el arranque): ¿hay modelos nuevos de Anthropic o de OpenAI?
    models.refresh();
    codexUpdate.start(); // ¿y una versión nueva de Codex? (y cada 6 horas, las dos cosas otra vez)
  };
  app.whenReady().then(() => boot(start, { app, dialog, logsDir }));

  // Al cerrar la última ventana se para todo y se sale (shutdown.js).
  app.on('window-all-closed', () => quitApp(shutdownParts));
}
