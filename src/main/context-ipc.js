// Canales del contexto del proyecto (panel «Contexto»): datos de cada elemento para el panel (y los
// justos para el botón), cambios, lo que recibe Claude y el diálogo para añadir archivos o carpetas;
// las instrucciones para todos los proyectos y la vista previa de los archivos de la terminal. Los
// registra ipc.js.
const { isFolder } = require('./open-file');

function registerContextIpc({ electron: { ipcMain, dialog }, wm, contexts, ptys, hookServer, sessionSettings, web, instructions, previewer, send }) {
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
  ipcMain.handle('context:pick', async (_e, kind) => {
    const folder = kind === 'folder';
    const result = await dialog.showOpenDialog(wm.win, {
      title: folder ? 'Añadir una carpeta al contexto del proyecto' : 'Añadir archivos al contexto del proyecto',
      properties: folder ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections'],
    });
    return result.canceled ? [] : result.filePaths;
  });
  ipcMain.handle('fs:isDir', (_e, target) => typeof target === 'string' && isFolder(target));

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

  // Vista previa de los archivos sobre los que se pasa el ratón en la terminal.
  ipcMain.handle('preview:file', (_e, target) => previewer.preview(target));
  ipcMain.handle('preview:existing', (_e, list) => previewer.existing(list));
}

module.exports = { registerContextIpc };
