// El paso a Codex. En Windows no se puede cambiar un programa mientras está en marcha, así que para
// actualizar Codex (codex-update.js) hace falta saber dos cosas: cuántos procesos suyos ha lanzado la
// app y siguen vivos, y que no arranque ninguno mientras se instala.
//   · track(child): cuenta ese proceso hasta que se cierra del todo.
//   · pass(start, { signal, cancelled, late }): lanza Codex. Sin cambio en marcha, en el acto; con
//     uno, cuando termine. Si el cambio se alarga no se lanza: se contesta late() (Codex está a medio
//     instalar, y los avisos de Claude Code tienen su plazo).
//   · exclusive(task): cambia Codex, solo si no hay ninguno en marcha.
// Lo que se espera como mucho. Instalar son unos segundos; con esto, una revisión que haya esperado
// (90 s), mire la sesión (15 s) y revise (12 min) contesta antes de que el aviso de Claude Code deje
// de esperarla (14 min 30 s, hooks.js).
const MAX_WAIT = 90 * 1000;

function createGate({ maxWait = MAX_WAIT, now = Date.now, timers = { set: setTimeout, clear: clearTimeout } } = {}) {
  let live = 0;
  let held = null; // mientras se cambia Codex: quién espera a que acabe
  const idle = new Set();

  function track(child) {
    if (!child || typeof child.once !== 'function') return child;
    live += 1;
    let over = false;
    const done = () => {
      if (over) return;
      over = true;
      live -= 1;
      if (!live) for (const fn of [...idle]) { idle.delete(fn); fn(); }
    };
    // «close» y no «exit»: con la instalación de npm lo que se lanza es node, y Codex es su hijo.
    child.once('close', done);
    // Un error con el proceso vivo (no se pudo parar) no lo da por cerrado; si no llegó a arrancar, sí.
    child.on('error', () => { if (child.pid === undefined) done(); });
    return child;
  }

  // Lanza Codex con start(ms esperados). Sin cambio en marcha se llama en el acto, sin promesa de por
  // medio: entre mirar y lanzar no cabe que empiece un cambio. Con uno, devuelve una promesa: de lo
  // que dé start() al acabar el cambio, de cancelled() si quien espera lo deja, o de late() si el
  // cambio dura más de lo que se puede esperar (nunca se lanza con Codex a medio cambiar).
  function pass(start, { signal = null, cancelled = () => null, late = cancelled } = {}) {
    if (!held) return start(0);
    if (signal && signal.aborted) return Promise.resolve(cancelled());
    const from = now();
    return new Promise((resolve) => {
      const lock = held;
      let timer = null;
      const settle = (answer) => {
        lock.waiting.delete(open);
        timers.clear(timer);
        if (signal) signal.removeEventListener('abort', stop);
        try { resolve(answer()); } catch (err) { resolve(Promise.reject(err)); }
      };
      const open = () => settle(() => start(now() - from));
      const stop = () => settle(cancelled);
      timer = timers.set(() => settle(late), maxWait);
      if (timer && timer.unref) timer.unref();
      lock.waiting.add(open);
      if (signal) signal.addEventListener('abort', stop);
    });
  }

  // { ran: false } si hay algún Codex en marcha u otro cambio; si no, { ran: true, result }.
  async function exclusive(task) {
    if (held || live) return { ran: false };
    const lock = { waiting: new Set() };
    held = lock;
    try {
      return { ran: true, result: await task() };
    } finally {
      held = null;
      for (const open of [...lock.waiting]) open();
    }
  }

  // Avisa (una vez) cuando no quede ningún Codex en marcha. Devuelve cómo dejar de esperar.
  function onIdle(fn) {
    if (!live) { fn(); return () => {}; }
    idle.add(fn);
    return () => idle.delete(fn);
  }

  // Lo que tiene Codex abierto sin necesidad (el servidor compartido, codex-api.js) se apunta aquí,
  // y una actualización que espera le pide que se cierre en cuanto no tenga trabajo.
  const drainers = new Set();
  function onDrain(fn) { drainers.add(fn); return () => drainers.delete(fn); }
  function drain() { for (const fn of [...drainers]) { try { fn(); } catch { /* que no pare a los demás */ } } }

  return { track, pass, exclusive, onIdle, onDrain, drain, busy: () => live, changing: () => Boolean(held) };
}

// El de la app: todo lo que lanza Codex pasa por aquí.
const gate = createGate();

module.exports = { createGate, gate, MAX_WAIT };
