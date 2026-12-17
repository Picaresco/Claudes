// Canales de las sesiones de las pestañas: abrir, escribir, cerrar y lo que la interfaz cuenta de cada
// una (si Claude está quieto, si se ha podido parar, si se está cerrando). Los registra ipc.js.
const { trackTitle } = require('./interrupted');

function registerSessionIpc({ electron: { ipcMain }, ptys, createPty, autoBackground, contexts, hookServer, shellChanges, tabs, maybeInterrupted, appLog }) {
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
}

module.exports = { registerSessionIpc };
