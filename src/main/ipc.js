// Comunicación con la interfaz: registra los canales que atiende el proceso principal (los que usa
// preload.js). Cada área tiene su archivo: las sesiones (session-ipc.js), las cuentas
// (accounts-ipc.js), Codex y SuperPowers (advisor-ipc.js), los paneles (panels-ipc.js), el contexto
// (context-ipc.js), los ajustes (settings-ipc.js) y el escudo (guard-ipc.js). Aquí queda lo común:
// la ventana, los diálogos, el portapapeles, las notificaciones, el «Log» y abrir archivos, con las
// dos reglas que comparten (fromApp y openTarget). Cada canal hace poco: delega en el módulo de lo
// suyo. Se registran una vez, al arrancar, con todo ya creado.
const fs = require('fs');
const os = require('os');
const { openAction } = require('./open-file');
const { createGuardIpc } = require('./guard-ipc');
const { validKey } = require('./guard-key');
const { registerSessionIpc } = require('./session-ipc');
const { registerAccountsIpc } = require('./accounts-ipc');
const { registerAdvisorIpc } = require('./advisor-ipc');
const { registerPanelsIpc } = require('./panels-ipc');
const { registerContextIpc } = require('./context-ipc');
const { registerSettingsIpc } = require('./settings-ipc');

// deps: las piezas que crea main.js. Cada área toma de ahí lo suyo.
function registerIpc(deps) {
  const {
    electron: { app, ipcMain, dialog, Notification, clipboard, shell },
    DEV, store, wm, pasteboard, logsDir, appLog, send, sessions, shellList, review, netlog, guardKeys,
  } = deps;
  // Abre una ruta solo si no puede ejecutar nada; si no, la enseña en el Explorador (open-file.js).
  const openTarget = (target) => {
    const how = openAction(target);
    if (how === 'open') shell.openPath(target);
    else if (how === 'show') shell.showItemInFolder(target);
    return how !== null;
  };

  registerSessionIpc(deps);
  registerAccountsIpc(deps);
  registerAdvisorIpc(deps);
  registerPanelsIpc(deps);
  registerContextIpc(deps);
  registerSettingsIpc(deps);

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

  ipcMain.on('log', (_e, text) => appLog(`interfaz: ${String(text).slice(0, 600)}`));

  // «Agentes de seguridad» (el escudo): el token de OpenRouter solo se acepta de la ventana de ClaudHome,
  // de su marco principal y de su página local; nunca vuelve a la interfaz (guard-ipc.js).
  const fromApp = (e) => Boolean(e && wm.win && !wm.win.isDestroyed() && e.sender === wm.win.webContents
    && e.senderFrame && e.senderFrame === e.sender.mainFrame && /^file:/i.test(e.senderFrame.url));
  const envKey = () => (validKey(process.env.OPENROUTER_API_KEY) ? process.env.OPENROUTER_API_KEY.trim() : null);
  createGuardIpc({ ipcMain, keys: guardKeys, store, isTrusted: fromApp, envKey, onOff: () => review.stopGuard(), log: appLog });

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

  // «Log»: lo que ha visto Claude y lo que sale hacia internet.
  ipcMain.handle('netlog:get', () => (netlog ? netlog.entries() : []));
  ipcMain.on('netlog:openFile', () => {
    const file = netlog && netlog.todayFile();
    if (file && openTarget(file)) return;
    fs.mkdirSync(logsDir(), { recursive: true });
    shell.openPath(logsDir());
  });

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
