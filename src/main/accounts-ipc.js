// Canales de las cuentas de Claude (profiles.js): la lista con los últimos límites de cada una, usar
// una, añadir otra (su inicio de sesión lo hace Claude Code en la página de Anthropic) y quitarla. A la
// interfaz solo van correo, plan y límites: nunca rutas ni claves. Los registra ipc.js.
// @ts-check

/**
 * Lo que usan estos canales de cada pieza (solo esos métodos: uno mal escrito falla al comprobar tipos).
 * main.js añade a los perfiles inUse (account-env.js) y accountInfo.
 * @typedef {Pick<ReturnType<typeof import('./profiles').createProfiles>, 'list' | 'setActive' | 'active' | 'accountOf' | 'add' | 'login' | 'cancelLogin' | 'recheck' | 'remove'>
 *   & { inUse?: (id: string) => boolean, accountInfo: () => object }} AccountProfiles
 * @typedef {object} AccountsDeps
 * @property {{ ipcMain: import('electron').IpcMain }} electron
 * @property {AccountProfiles} profiles
 * @property {Pick<InstanceType<typeof import('./limits').Limits>, 'planOf' | 'setProfile'> | null} limits
 * @property {Pick<ReturnType<typeof import('./models').createModels>, 'publish' | 'refresh'> | null} models
 * @property {Pick<InstanceType<typeof import('./store').Store>, 'get'>} store
 * @property {Pick<InstanceType<typeof import('./tabs').Tabs>, 'map'>} tabs
 * @property {Pick<typeof import('./sessions'), 'standing'>} sessions
 */

/** @param {AccountsDeps} deps */
function registerAccountsIpc({ electron: { ipcMain }, profiles, limits, models, store, tabs, sessions }) {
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
}

module.exports = { registerAccountsIpc };
