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

// pty es node-pty; send(canal, …) avisa a la interfaz; log(texto) anota en el registro
// de la app; label(id) da el nombre de la pestaña para ese registro. wait: lo que se espera a
// que salga un proceso (ms); alive(pid) y force(pid), para las pruebas.
function createPtys({ pty, send, log, label, wait = 2000, alive = pidAlive, force = forceKill }) {
  const ptys = new Map(); // id → { proc, killed, waiters, buffer, timer }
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
    const entry = { proc, killed: false, waiters: [], buffer: '', timer: null };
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
      flush();
      if (ptys.get(id) === entry) ptys.delete(id);
      log(`proceso de ${label(id)} termina con código ${exitCode}${entry.killed ? ' (cerrado por la app)' : ''}`);
      entry.waiters.forEach((done) => done());
      if (!entry.killed) send('pty:exit', id, exitCode);
    });
    return entry;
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
    if (!left) log(`el proceso de ${label(id)} sigue sin salir`);
    else if (ptys.get(id) === entry) ptys.delete(id);
    return left;
  }

  // Cierra todas, también las que se estén abriendo, y espera a que salgan; lo que se pida
  // después para cada una, detrás.
  function closeAll() {
    return Promise.all([...new Set([...ptys.keys(), ...inOrder.ids()])].map((id) => inOrder(id, () => kill(id))));
  }

  // Al cerrar la app: sin esperar.
  function killAll() {
    for (const entry of ptys.values()) {
      entry.killed = true;
      try { entry.proc.kill(); } catch { /* ya había salido */ }
    }
    ptys.clear();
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

  return { inOrder, spawn, kill, closeAll, killAll, write, resize, has: (id) => ptys.has(id) };
}

module.exports = { createPtys };
