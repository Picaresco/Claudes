// Comunicación con la interfaz: los canales que atiende el proceso principal (los que
// usa preload.js). Cada uno hace poco: delega en el módulo de lo suyo (ptys.js, codex-state.js,
// updater.js, context.js…). Se registran una vez, al arrancar, con todo ya creado.
const fs = require('fs');
const os = require('os');
const { saveDefaultModel } = require('./claude-config');
const { modeOf } = require('./theme');
const { repoUrl } = require('./project-card');
const { openAction, revealTarget, isFolder } = require('./open-file');
const { trackTitle } = require('./interrupted');
const { createGuardIpc } = require('./guard-ipc');
const { validKey } = require('./guard-key');

function registerIpc({
  electron: { app, ipcMain, dialog, Notification, clipboard, shell },
  DEV, store, wm, ptys, pasteboard, hookServer, contexts, tabs, logger, logsDir, appLog, send,
  sessions, shellList, createPty, sessionSettings, codex, codexState, review, style, limits, systemUsage, web,
  previewer, netlog, updater, restartToUpdate, optimizeHints, narrator, workflow, planTracker, ideas, powerStats, gitHere, reviewGit, maybeInterrupted, profiles, instructions, autoBackground, models, shellChanges, guardKeys,
}) {
  // Abre una ruta solo si no puede ejecutar nada; si no, la enseña en el Explorador (open-file.js).
  const openTarget = (target) => {
    const how = openAction(target);
    if (how === 'open') shell.openPath(target);
    else if (how === 'show') shell.showItemInFolder(target);
    return how !== null;
  };

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    home: os.homedir(),
    shells: shellList(),
    claudeFound: Boolean(sessions.findClaude()),
    windowsBuild: Number(os.release().split('.')[2]) || 0,
    dev: DEV,
    crashed: wm.takeCrash(), // la interfaz se cayó y se ha recargado (window.js)
    stateProblem: store.problem, // no se ha podido leer o guardar el estado (store.js)
    // Minutos sin actividad tras los que se duerme una sesión que no estás viendo.
    sleepMinutes: Number(process.env.CLAUDES_SLEEP_MINUTES) > 0 ? Number(process.env.CLAUDES_SLEEP_MINUTES) : 45,
    // Animación de arranque. Para pruebas: CLAUDES_NO_SPLASH la quita y, desde el código,
    // CLAUDES_SPLASH_AT=<ms> la deja quieta en ese instante.
    splash: !process.env.CLAUDES_NO_SPLASH,
    splashAt: DEV && Number.isFinite(Number(process.env.CLAUDES_SPLASH_AT)) && process.env.CLAUDES_SPLASH_AT !== undefined
      ? Number(process.env.CLAUDES_SPLASH_AT) : null,
  }));

  ipcMain.handle('state:load', () => store.get('ui', null));
  ipcMain.on('state:save', (_e, state) => {
    if (state && typeof state === 'object' && Array.isArray(state.tabs)) store.set('ui', state);
  });

  ipcMain.handle('pty:create', async (_e, options) => {
    try {
      return await ptys.inOrder(options && options.id, () => createPty(options));
    } catch (err) {
      return { ok: false, error: `No se pudo iniciar: ${err && err.message ? err.message : err}` };
    }
  });
  ipcMain.on('pty:write', (_e, id, data) => ptys.write(id, data));
  // Salida ordenada de Claude Code al cerrar: las pulsaciones se dan desde aquí (ptys.js dice por qué). → ¿ha salido?
  ipcMain.handle('pty:leave', (_e, id) => (typeof id === 'string' ? ptys.leave(id) : false));
  // Has escrito con una orden larga en marcha: Ctrl+B solo si sigue siendo esa misma (auto-background.js).
  ipcMain.handle('pty:autoBackground', (_e, id, toolUseId) => (typeof id === 'string' && typeof toolUseId === 'string' ? autoBackground.push(id, toolUseId) : false));
  ipcMain.on('pty:resize', (_e, id, cols, rows) => ptys.resize(id, cols, rows));
  ipcMain.handle('pty:kill', (_e, id) => {
    const isSession = typeof id === 'string' && !id.includes(':'); // y no una terminal extra
    if (isSession) contexts.hurry(id); // si está arrancando, que no espere a las fichas de su contexto
    return ptys.inOrder(id, async () => {
      await ptys.kill(id);
      if (!isSession) return;
      hookServer.forget(id);
      // (Al cerrarla la app no llega el aviso de que su proceso ha salido: la foto de su carpeta se suelta aquí.)
      if (shellChanges) shellChanges.forget(id);
      await contexts.forget(id);
      tabs.forget(id);
    });
  });

  // Registro de depuración: estado, interruptor y acceso a los archivos.
  const debugInfo = () => ({ enabled: logger.enabled, dir: logsDir() });
  ipcMain.handle('debug:get', debugInfo);
  ipcMain.handle('debug:set', (_e, on) => {
    if (logger.enabled && !on) appLog('registro de depuración desactivado');
    logger.enabled = Boolean(on);
    store.set('debugLogs', logger.enabled);
    if (logger.enabled) appLog('registro de depuración activado');
    return debugInfo();
  });
  ipcMain.on('log', (_e, text) => appLog(`interfaz: ${String(text).slice(0, 600)}`));

  // Codex: cómo está (como mucho una comprobación por minuto, salvo que se pida) y el
  // interruptor de imágenes.
  ipcMain.handle('codex:status', (_e, refresh) => codexState.status(refresh));
  ipcMain.handle('codex:setEnabled', (_e, on) => codexState.setEnabled(on));

  // «Optimiza» con mejora comprobada (optimize-hint.js): el estado de la pestaña, la respuesta al
  // permiso, el interruptor de la rueda, aplicar o descartar la mejora lista y parar la preparación.
  const optimizeFolder = (tabId) => (tabs.get(tabId) || {}).folder || null;
  const CONSENT = new Set(['si', 'guardar', 'ahora-no', 'nunca']);
  ipcMain.handle('optimize:hint', (_e, tabId) => optimizeHints.hint(String(tabId)));
  // Con «guardar», lo que decía la tarjeta que vio el usuario: solo se hace si sigue siendo así.
  const card = (x) => (x && typeof x === 'object' ? { kind: String(x.kind), branch: x.branch == null ? null : String(x.branch), files: Number(x.files) || 0, first: Boolean(x.first) } : null);
  ipcMain.handle('optimize:consent', (_e, tabId, answer, expected) => (CONSENT.has(answer) ? optimizeHints.consent(String(tabId), answer, card(expected)) : optimizeHints.hint(String(tabId))));
  ipcMain.handle('optimize:allow', (_e, tabId, on) => optimizeHints.setAllowed(String(tabId), Boolean(on)));
  ipcMain.handle('optimize:apply', (_e, tabId, expected) => optimizeHints.applyReady(String(tabId), typeof expected === 'string' ? expected : null));
  ipcMain.handle('optimize:discard', (_e, tabId) => optimizeHints.discard(String(tabId)));
  ipcMain.handle('optimize:undo', (_e, tabId) => optimizeHints.undoLast(String(tabId)));
  ipcMain.handle('optimize:stop', (_e, tabId) => optimizeHints.stop(String(tabId)));

  // Cuentas de Claude (profiles.js): la lista con los últimos límites de cada una, usar una, añadir
  // otra (su inicio de sesión lo hace Claude Code en la página de Anthropic) y quitarla. A la
  // interfaz solo van correo, plan y límites: nunca rutas ni claves.
  const accounts = () => profiles.list().map((p) => ({ ...p, limits: limits ? limits.planOf(p.id) : null }));
  const profileId = (id) => (typeof id === 'string' && /^[\w-]{1,40}$/.test(id) ? id : '');
  ipcMain.handle('profiles:list', () => accounts());
  ipcMain.handle('profiles:use', (_e, id) => {
    const result = profiles.setActive(profileId(id));
    if (result.ok && limits) limits.setProfile(profiles.active(), profiles.accountInfo());
    // Otra cuenta puede ofrecer otros modelos: la ventana pasa ya a lo que se sabe de ella y se pregunta otra vez.
    if (result.ok && models) { models.publish(); models.refresh({ codex: false }); }
    return { ...result, accounts: accounts() };
  });
  // Antes de cambiar a esa cuenta: de esas pestañas ({ id, cwd, sessionId }), por cuáles preguntará
  // Claude Code al retomar su conversación (ask) y cuáles deja seguir (free); de las que no se sabe, en
  // ninguna (sessions.js). Solo se miran pestañas que la app conoce (las guardadas, también las dormidas,
  // y las que tienen sesión), y solo salen sus identificadores: de las cuentas, nada.
  ipcMain.handle('profiles:crossing', (_e, id, list) => {
    const saved = ((store.get('ui', null) || {}).tabs || []).filter((tab) => tab && typeof tab === 'object');
    const known = (tab) => saved.some((x) => x.id === tab.id && x.cwd === tab.cwd && x.sessionId === tab.sessionId)
      || [...tabs.map].some(([tabId, x]) => tabId === tab.id && x.folder === tab.cwd && x.session === tab.sessionId);
    return sessions.standing(list, profiles.accountOf(profileId(id)), known);
  });
  // El intento del asistente de cuentas (para cancelarlo): lo elige la interfaz antes de pedirlo.
  const attemptKey = (key) => (typeof key === 'string' && /^[\w-]{1,64}$/.test(key) ? key : null);
  ipcMain.handle('profiles:add', async (_e, email, key) => {
    const result = await profiles.add({ email: typeof email === 'string' ? email.trim().slice(0, 200) : null, key: attemptKey(key) });
    if (limits) limits.setProfile(profiles.active(), profiles.accountInfo());
    if (models) models.refresh({ codex: false });
    return { ...result, accounts: accounts() };
  });
  // email: el que se pidió en el asistente, para rellenarlo al volver a intentarlo (no se da por bueno).
  ipcMain.handle('profiles:login', async (_e, id, key, email) => {
    const result = await profiles.login(profileId(id), { key: attemptKey(key), email: typeof email === 'string' && email.trim() ? email.trim().slice(0, 200) : null });
    // Si es la que está en uso y ha entrado otra cuenta, la barra tiene que decirlo.
    if (limits) limits.setProfile(profiles.active(), profiles.accountInfo());
    if (models) models.refresh({ codex: false });
    return { ...result, accounts: accounts() };
  });
  ipcMain.handle('profiles:cancelLogin', (_e, key) => { const k = attemptKey(key); return k ? profiles.cancelLogin(k) : false; });
  // Lo de esa tarjeta y las de su misma cuenta, al momento (no lo guardado al abrir la app).
  ipcMain.handle('profiles:recheck', async (_e, id) => { await profiles.recheck(profileId(id)); return accounts(); });
  const inUse = (id) => Boolean(profiles.inUse && profiles.inUse(id));
  ipcMain.handle('profiles:inUse', (_e, id) => inUse(profileId(id)));
  ipcMain.handle('profiles:remove', async (_e, id) => {
    // Nunca con una sesión que aún la usa (la interfaz espera antes; esto es por si acaso).
    if (inUse(profileId(id))) return { ok: false, inUse: true, reason: 'Una sesión todavía la está usando: se podrá quitar cuando termine.', accounts: accounts() };
    const result = await profiles.remove(profileId(id));
    if (limits) limits.setProfile(profiles.active(), profiles.accountInfo());
    return { ...result, accounts: accounts() };
  });

  // SuperPowers: la idea para el proyecto que espera respuesta y lo que decide el usuario (ideas.js).
  ipcMain.handle('ideas:get', (_e, tabId) => ideas.get(String(tabId)));
  // …y lo que ha aportado en el proyecto de la pestaña (tarjeta del proyecto; power-stats.js).
  ipcMain.handle('superpowers:stats', (_e, tabId) => powerStats.get((tabs.get(String(tabId)) || {}).folder));
  // «Crear git aquí»: git local para que Codex pueda revisar (main.js, gitHere; git-init.js).
  ipcMain.handle('superpowers:git', (_e, tabId) => gitHere(String(tabId)));
  // «Codex no puede revisar aquí» (review-git.js): ¿se ofrece crear git?, y la respuesta a la tarjeta.
  ipcMain.handle('review:gitOffer', (_e, tabId) => reviewGit.offer(String(tabId)));
  ipcMain.handle('review:gitAnswer', (_e, tabId, choice) => (['crear', 'luego', 'nunca'].includes(choice) ? reviewGit.answer(String(tabId), choice) : { state: 'failed', reason: 'respuesta desconocida', repo: false }));
  ipcMain.handle('ideas:act', (_e, tabId, id, action) => (['try', 'later', 'no'].includes(action) ? ideas.act(String(tabId), String(id), action) : { ok: false }));

  // Botón «Workflow» (workflow.js): el mapa del proyecto de la pestaña, aparte de su sesión.
  ipcMain.handle('workflow:open', (_e, tabId) => workflow.open(optimizeFolder(String(tabId)), String(tabId)));
  ipcMain.on('workflow:close', (_e, tabId) => workflow.close(optimizeFolder(String(tabId))));
  ipcMain.handle('workflow:redo', (_e, tabId) => workflow.redo(optimizeFolder(String(tabId))));
  // Pulsar una pieza del mapa: su archivo (o su carpeta, si ya no está), seleccionado en el
  // Explorador. Nunca se abre, y solo dentro del proyecto (open-file.js).
  ipcMain.on('workflow:reveal', (_e, tabId, rel) => {
    const target = revealTarget(optimizeFolder(String(tabId)), rel);
    if (target) shell.showItemInFolder(target);
  });

  // Micrófono para dictar: la interfaz lo aplica a las teclas; aquí solo se recuerda.
  // (Cada sesión arranca con el dictado de Claude Code en modo «mantener»: graba mientras se
  // mantiene pulsada la barra espaciadora. Este botón decide si esas repeticiones le llegan;
  // apagado, una pulsación larga es un solo espacio y nunca se graba.)
  let voiceEnabled = store.get('voiceDictation', false) === true;
  ipcMain.handle('voice:get', () => ({ enabled: voiceEnabled }));
  ipcMain.handle('voice:set', (_e, on) => {
    voiceEnabled = Boolean(on);
    store.set('voiceDictation', voiceEnabled);
    appLog(`micrófono para dictar ${voiceEnabled ? 'activado' : 'desactivado'}`);
    return { enabled: voiceEnabled };
  });

  // Modo día o noche (botón del sol y la luna). Se guarda al momento (la sesión que se abra justo
  // después ya sale con su tema) y cambia el fondo de la ventana; lo demás lo pinta la interfaz.
  ipcMain.on('theme:now', (e) => { e.returnValue = modeOf(store.get('appTheme', 'night')); });
  ipcMain.handle('theme:set', (_e, mode) => {
    const next = modeOf(mode);
    store.set('appTheme', next);
    wm.setTheme();
    appLog(`modo ${next === 'day' ? 'día' : 'noche'}`);
    return { mode: next };
  });

  // Actualización desde GitHub.
  ipcMain.handle('update:get', () => updater.info());
  ipcMain.handle('update:changes', () => updater.changes());
  ipcMain.handle('update:start', () => {
    updater.start(); // tarda minutos: el avance llega por update:changed
    return updater.info();
  });
  ipcMain.on('update:restart', restartToUpdate);

  // Botón «Resumido»: vale para todas las pestañas desde su siguiente mensaje.
  // Interruptor «Codex asesora»: apagarlo vale al momento; encenderlo, desde el siguiente turno.
  const reviewInfo = () => ({ enabled: review.enabled, usable: codexState.advisorUsable(), model: review.MODEL, effort: review.EFFORT, sandbox: codexState.state.sandbox !== false, codexConfig: codex.configPath() });
  ipcMain.handle('review:get', () => reviewInfo());

  // «Agentes de seguridad» (el escudo): el token de OpenRouter solo se acepta de la ventana de ClaudHome,
  // de su marco principal y de su página local; nunca vuelve a la interfaz (guard-ipc.js).
  const fromApp = (e) => Boolean(e && wm.win && !wm.win.isDestroyed() && e.sender === wm.win.webContents
    && e.senderFrame && e.senderFrame === e.sender.mainFrame && /^file:/i.test(e.senderFrame.url));
  const envKey = () => (validKey(process.env.OPENROUTER_API_KEY) ? process.env.OPENROUTER_API_KEY.trim() : null);
  createGuardIpc({ ipcMain, keys: guardKeys, store, isTrusted: fromApp, envKey, onOff: () => review.stopGuard(), log: appLog });
  ipcMain.handle('review:set', (_e, on) => {
    review.enabled = Boolean(on) && codexState.advisorUsable();
    appLog(`revisión de Codex ${review.enabled ? 'activada' : 'desactivada'}`);
    return reviewInfo();
  });

  // Panel «Actividad»: activada o no (rueda de opciones: si no, Haiku no cuenta nada), la
  // columna a la vista u oculta (la pestaña lateral; oculta, sigue contando) y lo de cada pestaña.
  const activityState = () => ({ enabled: narrator.isEnabled(), open: store.get('activityOpen', true) !== false });
  ipcMain.handle('activity:get', (_e, tabId) => (typeof tabId === 'string' ? narrator.get(tabId) : activityState()));
  // Al cerrar la pestaña (no al dormirla: dormida conserva lo contado).
  ipcMain.on('activity:forget', (_e, tabId) => {
    if (typeof tabId !== 'string') return;
    narrator.forget(tabId);
    planTracker.forget(tabId);
  });
  // El plan de la pestaña (plan.js), al pie del panel: lo que haya al abrirlo o cambiar de pestaña.
  ipcMain.handle('plan:get', (_e, tabId) => (typeof tabId === 'string' ? planTracker.get(tabId) : null));
  // Y todo lo de cada punto, para la ficha «Ver detalle» (plan-detail.js).
  ipcMain.handle('plan:detail', (_e, tabId) => (typeof tabId === 'string' ? planTracker.detail(tabId) : null));
  // Tarjeta del proyecto: la dirección del proyecto en GitHub, para compartirla (project-card.js).
  // La carpeta de la sesión de la pestaña o, si aún no ha arrancado, la que dice la interfaz
  // (solo si es una carpeta que existe).
  ipcMain.handle('tab:repo', async (_e, tabId, cwd) => {
    const tab = typeof tabId === 'string' ? tabs.get(tabId) : null;
    let folder = tab && tab.folder;
    if (!folder && typeof cwd === 'string' && cwd && await isFolder(cwd)) folder = cwd;
    return folder ? repoUrl(folder) : null;
  });
  ipcMain.handle('activity:setEnabled', (_e, on) => {
    store.set('activityEnabled', narrator.setEnabled(on));
    return activityState();
  });
  ipcMain.handle('activity:setOpen', (_e, on) => {
    store.set('activityOpen', Boolean(on));
    return activityState();
  });

  // Los modelos de ahora (models.js): las familias de Claude para la tarjeta de la pestaña, los de
  // Codex y los cambios de los que aún no se ha avisado.
  ipcMain.handle('models:get', () => (models ? models.snapshot() : null));
  ipcMain.on('models:seen', () => { if (models) models.seen(); });

  // Modelo y esfuerzo como predeterminados de Claude Code (la casilla del panel de la barra inferior).
  ipcMain.handle('model:saveDefault', (_e, choice) => {
    const res = saveDefaultModel(choice || {}, models ? models.claude() : undefined);
    appLog(res.ok ? `modelo predeterminado de Claude Code: ${choice.model}${choice.effort ? `, esfuerzo ${choice.effort}` : ''}` : `no se ha guardado el modelo predeterminado: ${res.error}`);
    return res;
  });

  ipcMain.handle('brief:get', () => ({ enabled: style.brief }));
  ipcMain.handle('brief:set', (_e, on) => {
    style.brief = Boolean(on);
    store.set('briefMode', style.brief);
    appLog(`respuestas ${style.brief ? 'resumidas' : 'con explicaciones'} (botón «Resumido»)`);
    return { enabled: style.brief };
  });

  // Límites de uso del plan (5 horas y semanal) y tokens gastados en cada periodo.
  ipcMain.handle('limits:get', () => (limits ? limits.snapshot() : null));
  // CPU y memoria del equipo en los últimos 2 minutos.
  ipcMain.handle('system:get', () => (systemUsage ? systemUsage.snapshot() : null));

  ipcMain.on('status:summary', (_e, value) => {
    wm.setBusy(value && value.working);
  });

  const liveNotifications = new Set(); // sin esta referencia, el clic de una notificación se pierde
  ipcMain.on('notify', (_e, o) => {
    if (!o || !Notification.isSupported()) return;
    const notification = new Notification({ title: String(o.title || 'ClaudHome'), body: String(o.body || ''), silent: true });
    liveNotifications.add(notification);
    notification.on('click', () => { wm.show(); send('notify:click', o.tabId); });
    notification.on('close', () => liveNotifications.delete(notification));
    notification.on('failed', (_event, error) => {
      liveNotifications.delete(notification);
      console.error('La notificación no se pudo mostrar:', error);
      appLog(`notificación «${o.title}»: Windows no la ha mostrado (${error})`);
    });
    notification.on('show', () => {
      if (DEV) console.log('[notificación mostrada]', o.title);
      appLog(`notificación mostrada: «${o.title}»`);
    });
    notification.show();
    if (wm.win && !wm.win.isFocused()) wm.win.flashFrame(true);
  });

  // Vista previa de los archivos sobre los que se pasa el ratón en la terminal.
  ipcMain.handle('preview:file', (_e, target) => previewer.preview(target));
  ipcMain.handle('preview:existing', (_e, list) => previewer.existing(list));

  // Contexto del proyecto: datos de cada elemento para el panel (y los justos para el botón),
  // cambios, lo que recibe Claude y los diálogos para añadir archivos o carpetas.
  ipcMain.handle('context:describe', (_e, items) => contexts.describe(items));
  ipcMain.handle('context:look', (_e, items) => contexts.look(items));
  ipcMain.handle('context:prompt', async (_e, tabId, name, context) => (await contexts.build(String(tabId), name, context)).text);
  ipcMain.handle('context:update', async (_e, tabId, name, context) => {
    if (typeof tabId !== 'string') return false;
    const result = await contexts.update(tabId, name, context);
    // Con la sesión abierta se reescriben sus ajustes con los permisos nuevos (por si
    // Claude Code los recarga); el resumen se lo da el hook con el siguiente mensaje.
    if (ptys.has(tabId)) hookServer.settingsFile(tabId, sessionSettings(tabId, result.allow));
    return true;
  });
  ipcMain.handle('context:link', (_e, url) => web.linkInfo(url));

  // Instrucciones para todos los proyectos (rueda › Instrucciones para Claude). Al cambiarlas, cada
  // pestaña con la sesión abierta se las cuenta a Claude con su siguiente mensaje (context.js las lee
  // al momento en cada uno).
  const instructionsChanged = () => {
    const now = instructions.get();
    send('instructions:changed', now);
    return now;
  };
  ipcMain.handle('instructions:get', () => instructions.get());
  ipcMain.handle('instructions:set', (_e, text) => { instructions.set(text); return instructionsChanged(); });
  ipcMain.handle('instructions:reset', () => { instructions.reset(); return instructionsChanged(); });

  // «Log»: lo que ha visto Claude y lo que sale hacia internet.
  ipcMain.handle('netlog:get', () => (netlog ? netlog.entries() : []));
  ipcMain.on('netlog:openFile', () => {
    const file = netlog && netlog.todayFile();
    if (file && openTarget(file)) return;
    fs.mkdirSync(logsDir(), { recursive: true });
    shell.openPath(logsDir());
  });
  ipcMain.handle('context:pick', async (_e, kind) => {
    const folder = kind === 'folder';
    const result = await dialog.showOpenDialog(wm.win, {
      title: folder ? 'Añadir una carpeta al contexto del proyecto' : 'Añadir archivos al contexto del proyecto',
      properties: folder ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections'],
    });
    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle('fs:isDir', (_e, target) => typeof target === 'string' && isFolder(target));

  ipcMain.handle('dialog:pickFolder', async (_e, startAt) => {
    const result = await dialog.showOpenDialog(wm.win, {
      title: 'Elige la carpeta de la sesión',
      defaultPath: typeof startAt === 'string' && fs.existsSync(startAt) ? startAt : os.homedir(),
      properties: ['openDirectory'],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle('dialog:confirm', async (_e, o) => {
    if (DEV && process.env.CLAUDES_AUTO_CONFIRM) return true; // solo para pruebas automáticas
    const result = await dialog.showMessageBox(wm.win, {
      type: 'question',
      message: String(o.message || ''),
      detail: String(o.detail || ''),
      buttons: [String(o.confirmLabel || 'Aceptar'), 'Cancelar'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    return result.response === 0;
  });


  ipcMain.handle('dialog:choose', async (_e, o) => {
    if (DEV && process.env.CLAUDES_AUTO_CONFIRM) return 0; // solo para pruebas automáticas
    const buttons = Array.isArray(o.buttons) ? o.buttons.map(String) : ['Aceptar', 'Cancelar'];
    const result = await dialog.showMessageBox(wm.win, {
      type: 'question',
      message: String(o.message || ''),
      detail: String(o.detail || ''),
      buttons,
      // El botón de Intro: el primero, salvo que se pida otro (en lo que borra algo, el que no borra).
      defaultId: Number.isInteger(o.defaultId) && o.defaultId >= 0 && o.defaultId < buttons.length ? o.defaultId : 0,
      cancelId: buttons.length - 1,
      noLink: true,
    });
    return result.response;
  });

  ipcMain.on('app:closeNow', () => {
    wm.closeNow();
  });
  ipcMain.on('app:closeCancelled', () => wm.closeCancelled());
  // Una tecla que puede haber parado a Claude (Esc, Ctrl+C, la respuesta a un permiso).
  // El título de la terminal dice si Claude está quieto o trabajando (interrupted.js).
  ipcMain.on('session:resting', (_e, tabId, resting) => {
    const tab = tabs.get(String(tabId));
    if (tab) trackTitle(tab, resting === true);
  });
  ipcMain.on('session:maybeInterrupted', (_e, tabId) => {
    maybeInterrupted(String(tabId)).catch((err) => appLog(`no se ha podido mirar si se ha parado a Claude: ${err.message}`));
  });
  ipcMain.on('session:closing', (_e, tabId, on) => {
    const tab = tabs.get(String(tabId));
    if (tab) tab.closing = on === true;
  });

  ipcMain.handle('clipboard:read', () => pasteboard.read());
  ipcMain.on('clipboard:write', (_e, text) => {
    if (typeof text === 'string') clipboard.writeText(text).catch(() => { /* portapapeles ocupado */ });
  });

  if (DEV) {
    ipcMain.on('dev:input', (_e, event) => {
      if (wm.win && event && typeof event === 'object') wm.win.webContents.sendInputEvent(event);
    });
  }
  ipcMain.on('shell:openPath', (_e, target) => {
    if (typeof target !== 'string') return;
    if (/^https?:\/\//i.test(target)) shell.openExternal(target);
    else openTarget(target);
  });
}

module.exports = { registerIpc };
