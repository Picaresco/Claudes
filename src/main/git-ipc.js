// Canales del panel «Git» (git-history.js): la historia del proyecto de una pestaña, sus ramas y el
// detalle de un commit. Solo leen. Atienden solo a la ventana de ClaudHome (isTrusted) y miran siempre la carpeta de
// la pestaña: la ventana no pasa rutas. Los registra ipc.js.
// @ts-check
const { createGitHistory, FULL_HASH } = require('./git-history');

/**
 * @param {object} o
 * @param {Pick<import('electron').IpcMain, 'handle'>} o.ipcMain
 * @param {Pick<InstanceType<typeof import('./tabs').Tabs>, 'get'>} o.tabs
 * @param {(event: any) => boolean} o.isTrusted ¿viene de la ventana de ClaudHome?
 * @param {Pick<ReturnType<typeof createGitHistory>, 'history' | 'branches' | 'commit'>} [o.git] (main.js le da el git de la app)
 */
function registerGitIpc({ ipcMain, tabs, isTrusted, git = createGitHistory() }) {
  const check = (e) => { if (!isTrusted(e)) throw new Error('no permitido'); };
  const folderOf = (tabId) => (tabs.get(String(tabId || '')) || {}).folder || null;
  // Los hashes de lo último que se ha leído de cada pestaña: el detalle solo se da de uno de ellos.
  /** @type {Map<string, { folder: string, hashes: Set<string> }>} */
  const seen = new Map();
  const asked = new Map(); // la última petición de cada pestaña: una que acaba tarde no pisa la lista de otra más nueva

  ipcMain.handle('git:history', async (e, tabId, opts) => {
    check(e);
    const folder = folderOf(tabId);
    if (!folder) return { ok: false, reason: 'nogit' };
    const o = opts && typeof opts === 'object' ? opts : {};
    const mine = (asked.get(String(tabId)) || 0) + 1;
    asked.set(String(tabId), mine);
    const res = await git.history(folder, { scope: String(o.scope || 'all'), limit: Number(o.limit) || undefined });
    const list = res && res.ok ? /** @type {{ commits?: { hash: string }[] }} */ (res).commits : null;
    if (Array.isArray(list) && asked.get(String(tabId)) === mine) seen.set(String(tabId), { folder, hashes: new Set(list.map((c) => c.hash)) });
    return res;
  });
  ipcMain.handle('git:branches', async (e, tabId) => {
    check(e);
    const folder = folderOf(tabId);
    return folder ? git.branches(folder) : { ok: false };
  });
  ipcMain.handle('git:commit', async (e, tabId, hash) => {
    check(e);
    const folder = folderOf(tabId);
    const h = String(hash || '');
    const known = seen.get(String(tabId));
    if (!folder || !FULL_HASH.test(h) || !known || known.folder !== folder || !known.hashes.has(h)) return { ok: false };
    return git.commit(folder, h);
  });
}

module.exports = { registerGitIpc };
