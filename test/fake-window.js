// Una ventana de Electron de mentira para probar src/main/window.js. `state.answers` son las
// respuestas a las preguntas, en orden; lo que pasa se va apuntando en `state`. `load` hace de la
// carga de la interfaz y `created` es lo que devuelve crear la ventana.
const { EventEmitter } = require('events');
const { createWindowManager } = require('../src/main/window');

function fakeWindow({ onCrash = async () => {}, now, load = () => undefined } = {}) {
  const state = { sent: [], questions: [], answers: [], cancelled: 0, closed: 0, reloads: 0, logs: [] };
  let current = null;
  class BrowserWindow extends EventEmitter {
    constructor() {
      super();
      current = this;
      this.webContents = new EventEmitter();
      this.webContents.send = (...args) => state.sent.push(args);
      this.webContents.setWindowOpenHandler = () => {};
      // Los permisos (el micrófono de la conversación por voz): se apuntan los manejadores.
      this.webContents.session = { setPermissionRequestHandler: (fn) => { state.permissionRequest = fn; }, setPermissionCheckHandler: (fn) => { state.permissionCheck = fn; } };
      this.webContents.reload = () => { state.reloads += 1; };
    }
    loadFile() { return load(); }
    maximize() {}
    show() {}
    isDestroyed() { return false; }
    isMinimized() { return false; }
    close() {
      let stopped = false;
      this.emit('close', { preventDefault: () => { stopped = true; } });
      if (!stopped) { state.closed += 1; this.emit('closed'); }
    }
  }
  const dialog = { showMessageBox: async (_win, options) => { state.questions.push(options); return { response: state.answers.shift() }; } };
  const wm = createWindowManager({
    electron: { app: {}, BrowserWindow, dialog, screen: { getAllDisplays: () => [] } },
    store: { get: (_k, d) => d, set() {}, flush() {} },
    log: (text) => state.logs.push(text), dev: false, onCloseCancelled: () => { state.cancelled += 1; }, onCrash,
    ...(now ? { now } : {}),
  });
  const created = wm.create();
  return { wm, state, created, get win() { return current; } };
}

// Deja que se resuelvan las promesas pendientes.
const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => { setImmediate(resolve); }); };

module.exports = { fakeWindow, settle };
