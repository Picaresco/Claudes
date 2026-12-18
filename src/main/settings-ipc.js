// Canales de los ajustes de la app: registro de depuración, micrófono para dictar, modo día o noche,
// botón «Resumido», modelo predeterminado de Claude Code y actualización desde GitHub. Los registra ipc.js.
// @ts-check
const { saveDefaultModel } = require('./claude-config');
const { modeOf } = require('./theme');

/**
 * Lo que usan estos canales de cada pieza (solo esos métodos: uno mal escrito falla al comprobar tipos).
 * @typedef {object} SettingsDeps
 * @property {{ ipcMain: import('electron').IpcMain }} electron
 * @property {Pick<InstanceType<typeof import('./store').Store>, 'get' | 'set'>} store
 * @property {Pick<ReturnType<typeof import('./window').createWindowManager>, 'setTheme'>} wm
 * @property {Pick<ReturnType<typeof import('./applog').createAppLog>, 'enabled'>} logger
 * @property {() => string} logsDir
 * @property {(text: string) => void} appLog
 * @property {Pick<ReturnType<typeof import('./style').createStyle>, 'brief'>} style
 * @property {Pick<ReturnType<typeof import('./models').createModels>, 'claude'> | null} models
 * @property {Pick<InstanceType<typeof import('./updater').Updater>, 'info' | 'changes' | 'start'>} updater
 * @property {() => void} restartToUpdate
 */

/** @param {SettingsDeps} deps */
function registerSettingsIpc({ electron: { ipcMain }, store, wm, logger, logsDir, appLog, style, models, updater, restartToUpdate }) {
  // Registro de depuración: estado e interruptor.
  const debugInfo = () => ({ enabled: logger.enabled, dir: logsDir() });
  ipcMain.handle('debug:get', debugInfo);
  ipcMain.handle('debug:set', (_e, on) => {
    if (logger.enabled && !on) appLog('registro de depuración desactivado');
    logger.enabled = Boolean(on);
    store.set('debugLogs', logger.enabled);
    if (logger.enabled) appLog('registro de depuración activado');
    return debugInfo();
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

  // Botón «Resumido»: vale para todas las pestañas desde su siguiente mensaje.
  ipcMain.handle('brief:get', () => ({ enabled: style.brief }));
  ipcMain.handle('brief:set', (_e, on) => {
    style.brief = Boolean(on);
    store.set('briefMode', style.brief);
    appLog(`respuestas ${style.brief ? 'resumidas' : 'con explicaciones'} (botón «Resumido»)`);
    return { enabled: style.brief };
  });

  // Modelo y esfuerzo como predeterminados de Claude Code (la casilla del panel de la barra inferior).
  ipcMain.handle('model:saveDefault', (_e, choice) => {
    const res = saveDefaultModel(choice || {}, models ? models.claude() : undefined);
    appLog(res.ok ? `modelo predeterminado de Claude Code: ${choice.model}${choice.effort ? `, esfuerzo ${choice.effort}` : ''}` : `no se ha guardado el modelo predeterminado: ${res.error}`);
    return res;
  });

  // Actualización desde GitHub.
  ipcMain.handle('update:get', () => updater.info());
  ipcMain.handle('update:changes', () => updater.changes());
  ipcMain.handle('update:start', () => {
    updater.start(); // tarda minutos: el avance llega por update:changed
    return updater.info();
  });
  ipcMain.on('update:restart', restartToUpdate);
}

module.exports = { registerSettingsIpc };
