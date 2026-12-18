// Lo que la rueda de opciones puede hacer con los «Agentes de seguridad» (el escudo): encenderlos o
// apagarlos y poner, importar o quitar el token de OpenRouter. El token llega una vez, se guarda cifrado
// (guard-key.js) y nunca vuelve a la interfaz ni va al registro ni a state.json (ahí solo «guardEnabled»).
// Solo se atiende a la ventana de ClaudHome (isTrusted), no a otra página que se cargara en la app.

// @ts-check

// Mientras se guardaba, se ha quitado el token o se ha puesto otro: manda lo último, y no se enciende nada.
const SUPERSEDED = 'Mientras se guardaba, el token se ha quitado o se ha cambiado por otro: queda lo último que hiciste.';

/**
 * @param {object} o
 * @param {Pick<import('electron').IpcMain, 'handle'>} o.ipcMain
 * @param {Pick<ReturnType<typeof import('./guard-key').createGuardKey>, 'ready' | 'has' | 'get' | 'set' | 'clear' | 'canStore' | 'legacy' | 'removeLegacy'>} o.keys guard-key.js
 * @param {Pick<InstanceType<typeof import('./store').Store>, 'get' | 'set'> & { flush?: () => boolean | void }} o.store state.json
 * @param {(event: any) => boolean} o.isTrusted ¿viene de la ventana de ClaudHome?
 * @param {() => string | null} [o.envKey] la de la variable OPENROUTER_API_KEY, si la hay (la misma regla que usa el escudo en main.js)
 * @param {() => void} [o.onOff] corta las delegaciones en marcha (review.stopGuard)
 * @param {(text: string) => void} [o.log] registro de la app
 */
function createGuardIpc({ ipcMain, keys, store, isTrusted, envKey = () => null, onOff = () => {}, log = () => {} }) {
  const enabled = () => store.get('guardEnabled', false) === true;
  // hasKey: hay con qué trabajar (la guardada o la de la variable); stored: la guardada y cifrada.
  const hasKey = () => keys.has() || Boolean(envKey());
  // legacySame: la copia en claro de antes es el mismo token que el guardado (solo entonces se ofrece borrarla).
  const info = () => { const old = keys.legacy(); return { enabled: enabled() && hasKey(), hasKey: hasKey(), stored: keys.has(), legacy: Boolean(old), legacySame: Boolean(old && old === keys.get()), canStore: keys.canStore() }; };
  // Antes de contestar, el token guardado ya leído (se descifra una vez, al arrancar: keys.ready).
  const check = async (e) => { if (!isTrusted(e)) throw new Error('no permitido'); await keys.ready(); };
  // Devuelve si ha quedado guardado en disco: si no, vale para esta sesión, pero al reiniciar podría
  // volver lo de antes (y eso se dice).
  const turn = (on) => {
    const was = enabled();
    store.set('guardEnabled', Boolean(on));
    const saved = store.flush ? store.flush() !== false : true; // al momento: un cierre de golpe no lo deshace
    if (was && !on) onOff(); // lo que esté en marcha se corta igual
    log(`agentes de seguridad ${on ? 'encendidos' : 'apagados'}${saved ? '' : ' (sin poder guardarlo en disco)'}`);
    return saved;
  };
  const withSave = (saved, res) => (saved ? res : { ...res, saveError: true });

  ipcMain.handle('guard:get', async (e) => { await check(e); return info(); });

  // Encender sin token no enciende nada: la interfaz pide el token (needsKey).
  ipcMain.handle('guard:set', async (e, on) => {
    await check(e);
    if (on && !hasKey()) return { ...info(), needsKey: true };
    return withSave(turn(Boolean(on)), info());
  });

  // Guardar el primer token enciende los agentes («Guardar y encender»); cambiarlo no toca el
  // interruptor. Un error dice por qué, sin repetir lo escrito.
  ipcMain.handle('guard:setKey', async (e, token) => {
    await check(e);
    const first = !keys.has();
    let stored;
    try { stored = await keys.set(typeof token === 'string' ? token : ''); } catch (err) {
      log('agentes de seguridad: no se ha guardado el token (forma o cifrado)');
      return { ...info(), ok: false, error: err.message };
    }
    if (!stored) return { ...info(), ok: false, error: SUPERSEDED };
    log(`agentes de seguridad: token de OpenRouter ${first ? 'guardado' : 'cambiado'} (cifrado)`);
    const saved = first ? turn(true) : true;
    return withSave(saved, { ...info(), ok: true });
  });

  // La clave de antes, en claro en .openrouter\clave.env: se guarda cifrada (la copia en claro sigue
  // ahí hasta que se borre con guard:removeLegacy).
  ipcMain.handle('guard:importLegacy', async (e) => {
    await check(e);
    const old = keys.legacy();
    if (!old) return { ...info(), ok: false, error: 'No hay ninguna clave en .openrouter\\clave.env.' };
    let stored;
    try { stored = await keys.set(old); } catch (err) { return { ...info(), ok: false, error: err.message }; }
    if (!stored) return { ...info(), ok: false, error: SUPERSEDED };
    log('agentes de seguridad: importada la clave de .openrouter\\clave.env (cifrada)');
    return withSave(turn(true), { ...info(), ok: true });
  });

  ipcMain.handle('guard:removeLegacy', async (e) => {
    await check(e);
    // Solo si es el mismo token que el guardado (comprobado ahora, por si el archivo ha cambiado mientras
    // se preguntaba): si no, borrarlo perdería una clave que ClaudHome no tiene.
    const old = keys.legacy();
    if (old && old !== keys.get()) return { ...info(), ok: false, error: 'El token de .openrouter\\clave.env no es el que tiene guardado ClaudHome, así que no se borra.' };
    try { keys.removeLegacy(); } catch (err) {
      log(`agentes de seguridad: no se ha podido borrar la copia en claro (${err.code || 'error'})`);
      return { ...info(), ok: false, error: `No se ha podido borrar .openrouter\\clave.env (${err.message}). Ciérralo si lo tienes abierto y vuelve a intentarlo.` };
    }
    log('agentes de seguridad: borrada la copia en claro de .openrouter\\clave.env');
    return { ...info(), ok: true };
  });

  // Quitar el token apaga los agentes aunque el borrado falle (y entonces se dice).
  ipcMain.handle('guard:clearKey', async (e) => {
    await check(e);
    /** @type {any} */
    let error = null;
    try { keys.clear(); } catch (err) { error = err; }
    const saved = turn(false);
    if (error) {
      log(`agentes de seguridad: no se ha podido borrar el token guardado (${error.code || 'error'})`);
      return { ...info(), ok: false, error: `No se ha podido borrar el token guardado (${error.message}). Los agentes quedan apagados.` };
    }
    log('agentes de seguridad: token de OpenRouter quitado');
    return withSave(saved, { ...info(), ok: true });
  });

  return { info, enabled: () => enabled() && hasKey() };
}

module.exports = { createGuardIpc };
