// Canales de la conversación por voz (voice-call.js): preparar Whisper local, abrir y colgar la llamada,
// pasar a texto un trozo de voz, la decisión, lo que dice el compañero y su voz (Piper), e instalar la voz de Windows en
// español o abrir sus ajustes. Solo se atiende a la ventana de ClaudHome (isTrusted). Los registra ipc.js.
// @ts-check

const MAX_WAV = 2 * 1024 * 1024; // un trozo nunca pasa de 18 s (unos 600 kB)

/**
 * @param {object} o
 * @param {Pick<import('electron').IpcMain, 'handle'>} o.ipcMain
 * @param {Pick<ReturnType<typeof import('./voice-call').createVoiceCall>, 'status' | 'install' | 'installVoice' | 'speak' | 'screen' | 'capture' | 'allowScreen' | 'aside' | 'start' | 'end' | 'heard' | 'decide' | 'talk' | 'unsaid'>} o.voice
 * @param {(event: any) => boolean} o.isTrusted ¿viene de la ventana de ClaudHome?
 * @param {Pick<import('electron').Shell, 'openExternal'>} o.shell
 */
function registerVoiceIpc({ ipcMain, voice, isTrusted, shell }) {
  const check = (e) => { if (!isTrusted(e)) throw new Error('no permitido'); };
  const tab = (id) => String(id || '');
  ipcMain.handle('voice:callStatus', (e) => { check(e); return voice.status(); });
  ipcMain.handle('voice:install', (e) => { check(e); return voice.install(); });
  ipcMain.handle('voice:start', (e, tabId, token) => { check(e); return voice.start(tab(tabId), String(token || '').slice(0, 64)); });
  ipcMain.handle('voice:end', (e, tabId, token) => { check(e); return voice.end(tab(tabId), String(token || '').slice(0, 64)); });
  ipcMain.handle('voice:heard', (e, tabId, wav) => {
    check(e);
    if (!(wav instanceof Uint8Array) || wav.length > MAX_WAV) return { ok: false, text: '', ms: 0 };
    return voice.heard(tab(tabId), wav);
  });
  ipcMain.handle('voice:decide', (e, tabId, text, recent) => { check(e); return voice.decide(tab(tabId), String(text || '').slice(0, 4000), Array.isArray(recent) ? recent : []); });
  // shot: con la foto de la pantalla de hace poco (la que guarda voice-call.js: la ventana no da rutas).
  // opts: { shot, app, needs } (con la foto de hace poco; lo que hay abierto en ClaudHome; si espera al usuario).
  ipcMain.handle('voice:talk', (e, tabId, id, text, screen, opts) => { check(e); const o = opts && typeof opts === 'object' ? opts : {}; return voice.talk(tab(tabId), String(id || ''), String(text || '').slice(0, 4000), String(screen || '').slice(0, 80), { shot: o.shot === true, app: String(o.app || '').slice(0, 400), needs: o.needs === true, more: o.more === true }); });
  // Una frase del compañero → su WAV con la voz de Piper (o null: la ventana usa la de Windows).
  ipcMain.handle('voice:speak', (e, tabId, text) => { check(e); return voice.speak(tab(tabId), String(text || '').slice(0, 600)); });
  // La pregunta y las opciones que la ventana ha leído de la pantalla para un aviso de Claude (voice:needs).
  ipcMain.handle('voice:screen', (e, tabId, id, text) => { check(e); return voice.screen(tab(tabId), String(id || '').slice(0, 40), String(text || '').slice(0, 2000)); });
  // La foto de la pantalla (solo en la llamada y con permiso) y el permiso para hacerla.
  ipcMain.handle('voice:capture', (e, tabId, token) => { check(e); return voice.capture(tab(tabId), String(token || '').slice(0, 64)); });
  ipcMain.handle('voice:allowScreen', (e, on) => { check(e); return voice.allowScreen(on === true); });
  // La respuesta de Claude a una pregunta al vuelo (/btw), leída de la pantalla.
  ipcMain.handle('voice:aside', (e, tabId, question, answer) => { check(e); return voice.aside(tab(tabId), String(question || '').slice(0, 600), String(answer || '').slice(0, 2500)); });
  ipcMain.handle('voice:unsaid', (e, tabId) => { check(e); return voice.unsaid(tab(tabId)); });
  // La voz de Windows en español: instalarla (pide permiso de administrador; orden fija) o abrir sus ajustes.
  ipcMain.handle('voice:installVoice', (e) => { check(e); return voice.installVoice(); });
  ipcMain.handle('voice:openVoices', (e) => { check(e); shell.openExternal('ms-settings:speech'); return true; });
}

module.exports = { registerVoiceIpc };
