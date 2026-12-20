// Canales de la conversación por voz (voice-call.js): poner o quitar la clave de OpenAI, abrir y colgar
// la llamada. La clave llega una vez, se guarda cifrada y nunca vuelve a la ventana. Como el escudo,
// solo se atiende a la ventana de ClaudHome (isTrusted). Los registra ipc.js.
// @ts-check

/**
 * @param {object} o
 * @param {Pick<import('electron').IpcMain, 'handle'>} o.ipcMain
 * @param {Pick<ReturnType<typeof import('./voice-call').createVoiceCall>, 'status' | 'start' | 'end'>} o.voice
 * @param {Pick<ReturnType<typeof import('./guard-key').createGuardKey>, 'ready' | 'has' | 'set' | 'clear'>} o.keys la clave de OpenAI
 * @param {(event: any) => boolean} o.isTrusted ¿viene de la ventana de ClaudHome?
 * @param {(text: string) => void} [o.log]
 */
function registerVoiceIpc({ ipcMain, voice, keys, isTrusted, log = () => {} }) {
  const check = async (e) => { if (!isTrusted(e)) throw new Error('no permitido'); await keys.ready(); };

  ipcMain.handle('voice:callStatus', async (e) => { await check(e); return voice.status(); });

  ipcMain.handle('voice:setKey', async (e, token) => {
    await check(e);
    const first = !keys.has();
    try {
      const stored = await keys.set(typeof token === 'string' ? token : '');
      if (!stored) return { ...(await voice.status()), ok: false, error: 'Mientras se guardaba, la clave se ha quitado o cambiado: queda lo último que hiciste.' };
    } catch (err) {
      log('voz: no se ha guardado la clave de OpenAI (forma o cifrado)');
      return { ...(await voice.status()), ok: false, error: err.message };
    }
    log(`voz: clave de OpenAI ${first ? 'guardada' : 'cambiada'} (cifrada)`);
    return { ...(await voice.status()), ok: true };
  });

  ipcMain.handle('voice:clearKey', async (e) => {
    await check(e);
    try { keys.clear(); } catch (err) { return { ...(await voice.status()), ok: false, error: `No se ha podido borrar: ${err.message}` }; }
    log('voz: clave de OpenAI quitada');
    return { ...(await voice.status()), ok: true };
  });

  // La oferta de la conexión de audio (SDP) de la ventana → la respuesta de OpenAI.
  ipcMain.handle('voice:start', async (e, tabId, offer) => { await check(e); return voice.start(String(tabId || ''), typeof offer === 'string' ? offer : ''); });
  ipcMain.handle('voice:end', async (e, tabId) => { await check(e); return voice.end(String(tabId || '')); });
}

module.exports = { registerVoiceIpc };
