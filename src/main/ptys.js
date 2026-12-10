// Procesos de terminal de las pestañas (la sesión de Claude y la terminal extra). Nunca hay dos
// a la vez en la misma: dos Claude escribirían en la misma conversación.
const path = require('path');
const { execFile } = require('child_process');
const { createOrder } = require('./in-order');

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}
// Termina un proceso que no ha hecho caso, con todo lo que haya abierto.
function forceKill(pid) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') { try { process.kill(pid, 'SIGKILL'); } catch { /* ya no está */ } resolve(); return; }
    execFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(pid), '/t', '/f'], { windowsHide: true, timeout: 10000 }, () => resolve());
  });
}

// La salida ordenada de Claude Code: Ctrl+C cada `gap` ms, `presses` veces como mucho, y después
// hasta `wait` ms a que termine de cerrarse (tarda unos 3 s). Claude Code solo sale con dos Ctrl+C
// seguidos: medido el 2026-12-07 con la 2.1.337, con uno cada 0,6 s sale y con uno cada 0,9 s, nunca.
// La primera pulsación a veces no cuenta (si llega justo al acabar el turno): por eso varias.
const EXIT = { gap: 400, presses: 6, wait: 5000 };
// Con un proceso que no sale ni forzándolo: cada cuánto se vuelve a intentar y cuántas veces.
const CHASE = { every: 5000, tries: 6 };

// pty es node-pty; send(canal, …) avisa a la interfaz; log(texto) anota en el registro
// de la app; label(id) da el nombre de la pestaña para ese registro. wait: lo que se espera a
// que salga un proceso (ms); alive(pid) y force(pid), para las pruebas; exit: el ritmo de la
// salida ordenada (EXIT); chase: el de insistir con uno que no sale (CHASE).
function createPtys({ pty, send, log, label, wait = 2000, alive = pidAlive, force = forceKill, exit = EXIT, chase = CHASE }) {
  // tag: función que dice de quién es ({ session, profile }), para cuando su pestaña ya no esté.
  const ptys = new Map(); // id → { proc, killed, waiters, buffer, timer, tag, chasing, chaser }
  // El tamaño que pide la interfaz mientras el proceso aún no existe o se está cerrando (al abrir
  // una pestaña, la app tarda un poco en lanzarlo y la terminal puede cambiar de ancho entretanto,
  // p. ej. al aparecer la columna «Actividad»). Se usa al lanzarlo: si se perdiera, Claude Code
  // creería que la terminal es más ancha (o más estrecha) de lo que es y su texto saldría montado.
  const pending = new Map(); // id → { cols, rows }

  const inOrder = createOrder(); // abrir una pestaña, cerrarla u olvidarla tarda: en orden

  function spawn(id, file, args, options) {
    if (ptys.has(id)) throw new Error('la sesión anterior todavía se está cerrando; vuelve a intentarlo en unos segundos');
    const size = pending.get(id) || options;
    pending.delete(id);
    const proc = pty.spawn(file, args, {
      name: 'xterm-256color',
      cols: Math.max(size.cols | 0, 20),
      rows: Math.max(size.rows | 0, 5),
      cwd: options.cwd,
      env: options.env,
    });
    const entry = { proc, killed: false, waiters: [], buffer: '', timer: null, tag: typeof options.tag === 'function' ? options.tag : null, chasing: false, chaser: null };
    ptys.set(id, entry);

    const flush = () => {
      entry.timer = null;
      if (!entry.buffer) return;
      const data = entry.buffer;
      entry.buffer = '';
      send('pty:data', id, data);
    };
    // La salida se agrupa unos milisegundos para no saturar la interfaz.
    proc.onData((data) => {
      entry.buffer += data;
      if (!entry.timer) entry.timer = setTimeout(flush, 4);
    });
    proc.onExit(({ exitCode }) => {
      clearTimeout(entry.timer);
      clearTimeout(entry.chaser);
      flush();
      if (ptys.get(id) === entry) ptys.delete(id);
      log(`proceso de ${label(id)} termina con código ${exitCode}${entry.killed ? ' (cerrado por la app)' : ''}`);
      entry.waiters.forEach((done) => done());
      if (!entry.killed) send('pty:exit', id, exitCode);
    });
    return entry;
  }

  // Un proceso que no ha salido ni forzándolo sigue trabajando por detrás (y gastando) aunque su
  // pestaña ya no esté. Se insiste un rato sin hacer esperar a nadie; si sigue ahí, se avisa una
  // sola vez a la interfaz, con el nombre que tenía la pestaña (para entonces ya está olvidada).
  function pursue(id, entry, name) {
    if (entry.chasing) return;
    entry.chasing = true;
    let tries = 0;
    const later = (fn) => { entry.chaser = setTimeout(fn, chase.every); if (entry.chaser.unref) entry.chaser.unref(); };
    const again = async () => {
      if (ptys.get(id) !== entry) return; // ya ha salido
      if (!alive(entry.proc.pid)) { ptys.delete(id); log(`el proceso de ${name} ha salido por fin`); return; }
      if (tries >= chase.tries) {
        log(`el proceso de ${name} sigue abierto (proceso ${entry.proc.pid}): se avisa`);
        send('pty:stuck', id, { name, pid: entry.proc.pid });
        return;
      }
      tries += 1;
      await force(entry.proc.pid);
      if (ptys.get(id) === entry) later(again);
    };
    later(again);
  }

  // Los que se mandaron cerrar y siguen vivos: [{ id, pid, session, profile }].
  function lingering() {
    const out = [];
    for (const [id, entry] of ptys) {
      if (!entry.killed) continue;
      if (!alive(entry.proc.pid)) { clearTimeout(entry.chaser); ptys.delete(id); continue; } // salió sin avisar
      out.push({ id, pid: entry.proc.pid, ...(entry.tag ? entry.tag() : {}) });
    }
    return out;
  }

  // Antes de retomar una conversación en la pestaña `except`: si la tiene todavía un proceso que no
  // ha salido, se vuelve a intentar cerrarlo. Devuelve el que siga vivo, o null. Dos Claude en la
  // misma conversación escribirían los dos en ella.
  async function release(session, except) {
    if (!session) return null;
    for (const held of lingering()) {
      if (held.id === except || held.session !== session) continue;
      if (!(await kill(held.id))) return held;
    }
    return null;
  }

  // Mientras una pestaña arranca con una conversación, otra no puede arrancar con la misma.
  // claim → si se la queda; unclaim, al acabar de arrancar (bien o mal).
  const claims = new Map(); // pestaña → conversación
  function claim(session, id) {
    if (!session) return true;
    for (const [other, taken] of claims) if (other !== id && taken === session) return false;
    claims.set(id, session);
    return true;
  }
  const unclaim = (id) => { claims.delete(id); };
  // …ni con la que tiene abierta otra pestaña (la interfaz lo evita, pero una que eligió antes de
  // saberlo puede llegar después): { id, pid } de quien la tiene, o null.
  function holder(session, except) {
    if (!session) return null;
    for (const [id, entry] of ptys) {
      if (id !== except && !entry.killed && entry.tag && entry.tag().session === session) return { id, pid: entry.proc.pid };
    }
    return null;
  }

  // Termina un proceso y espera a que haya salido; si no sale, se fuerza. Devuelve si ya no está.
  async function kill(id) {
    const entry = ptys.get(id);
    if (!entry) return true;
    entry.killed = true;
    const gone = new Promise((resolve) => { entry.waiters.push(() => resolve(true)); });
    const leaves = async () => {
      let timer;
      const left = await Promise.race([gone, new Promise((resolve) => { timer = setTimeout(resolve, wait, false); })]);
      clearTimeout(timer);
      return left || !alive(entry.proc.pid); // a veces sale sin avisar
    };
    try { entry.proc.kill(); } catch { /* ya había salido */ }
    let left = await leaves();
    if (!left) {
      log(`el proceso de ${label(id)} no sale: se fuerza su cierre`);
      await force(entry.proc.pid);
      left = await leaves();
    }
    if (!left) {
      log(`el proceso de ${label(id)} sigue sin salir`);
      pursue(id, entry, label(id));
    } else {
      clearTimeout(entry.chaser);
      if (ptys.get(id) === entry) ptys.delete(id);
    }
    return left;
  }

  // Cierra todas, también las que se estén abriendo, y espera a que salgan; lo que se pida
  // después para cada una, detrás.
  function closeAll() {
    return Promise.all([...new Set([...ptys.keys(), ...inOrder.ids()])].map((id) => inOrder(id, () => kill(id))));
  }

  // Al cerrar la app: sin esperar. A los que ya se mandó cerrar y no salieron se les fuerza otra vez.
  function killAll() {
    for (const entry of ptys.values()) {
      clearTimeout(entry.chaser);
      if (entry.killed) { if (alive(entry.proc.pid)) force(entry.proc.pid).catch(() => {}); continue; }
      entry.killed = true;
      try { entry.proc.kill(); } catch { /* ya había salido */ }
    }
    ptys.clear();
  }

  // Deja que Claude Code salga por sí mismo, como al pulsar Ctrl+C hasta salir, y dice si ha salido
  // (si no, quien llama lo termina después). El ritmo se marca aquí, en el proceso principal, y no en
  // la ventana: Chromium frena los temporizadores de una ventana tapada o minimizada a uno por
  // segundo, y con las pulsaciones así de separadas Claude Code no sale nunca.
  async function leave(id) {
    const entry = ptys.get(id);
    if (!entry) return true;
    let gone = false;
    const left = new Promise((resolve) => { entry.waiters.push(() => { gone = true; resolve(); }); });
    // Espera a que salga, `ms` como mucho, sin dejar temporizadores pendientes.
    const pause = async (ms) => {
      let timer;
      await Promise.race([left, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]);
      clearTimeout(timer);
    };
    for (let press = 0; press < exit.presses && !gone && !entry.killed; press += 1) {
      try { entry.proc.write('\x03'); } catch { break; } // el proceso acaba de salir
      await pause(exit.gap);
    }
    if (!gone && !entry.killed) await pause(exit.wait);
    return gone;
  }

  // Lo que se teclea en la terminal.
  function write(id, data) {
    const entry = ptys.get(id);
    if (entry && typeof data === 'string') entry.proc.write(data);
  }

  function resize(id, cols, rows) {
    if (!(cols >= 2) || !(rows >= 1)) return;
    const entry = ptys.get(id);
    // Sin proceso, o con uno que se cierra para dar paso a otro: para el siguiente.
    if (!entry || entry.killed) {
      pending.set(id, { cols: cols | 0, rows: rows | 0 });
      if (pending.size > 50) pending.delete(pending.keys().next().value);
      return;
    }
    try { entry.proc.resize(cols | 0, rows | 0); } catch { /* el proceso acaba de salir */ }
  }

  // Un arranque que no llega a lanzar nada (no se ha podido, o se pregunta antes: launch.js): el tamaño
  // apuntado era para ese intento. Hasta el siguiente la terminal puede cambiar de ancho, y sin proceso
  // la interfaz ya no lo dice: si se quedara, el Claude siguiente se pintaría a un ancho que no es.
  const dropSize = (id) => { pending.delete(id); };

  return { inOrder, spawn, kill, closeAll, killAll, leave, write, resize, dropSize, lingering, release, claim, unclaim, holder, has: (id) => ptys.has(id) };
}

module.exports = { createPtys, EXIT };
