// Guardado en disco del estado de la app (pestañas, recientes, notas, opciones, ventana).
// Es lo único que sabe qué sesiones tenía abiertas el usuario, así que no se puede perder:
// - Solo se empieza de cero si no existen ni el archivo ni su copia. Si está ocupado (antivirus, copia de
//   seguridad…) se espera un poco; si sigue así, se trabaja con la copia buena y NO se guarda
//   nada hasta volver a abrir la app: guardar pisaría lo que no se ha podido leer.
// - Si falta o está dañado (entonces se aparta, sin pisar lo apartado antes), se recupera la copia
//   buena. Si la copia está ocupada, tampoco se guarda nada: es lo único que queda.
// - Un archivo válido pero vacío («{}») con una copia buena que sí tiene datos se trata como dañado:
//   la app nunca lo deja así una vez que ha guardado algo, y darlo por bueno borraría la copia.
// - Se escribe en un archivo aparte, se lleva al disco (fsync) y se cambia de una vez. Cada
//   pocos minutos, lo que había antes de guardar pasa a ser la copia buena («state.json.bak»).
// Lo que haya salido mal queda en `problem` ({ kind, detail }) y se avisa con onProblem:
// 'locked' (ocupado), 'recovered' (recuperado de la copia), 'reset' (dañado y sin copia) y
// 'save' (no se puede guardar; se sigue intentando).
const fs = require('fs');
const path = require('path');

const READ_TRIES = 10;
const READ_WAIT = 200; // ms entre intentos: unos 2 s como mucho, y solo si está ocupado
const BACKUP_EVERY = 5 * 60 * 1000;
const SAVE_RETRY = 5000;

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const isState = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const hasData = (value) => isState(value) && Object.keys(value).length > 0;
function parse(raw) {
  try {
    const value = JSON.parse(raw);
    return isState(value) ? value : null;
  } catch { return null; }
}

// Escribe el archivo entero o no lo toca: aparte, al disco y cambio de nombre.
function writeWhole(file, text) {
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, text);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

class Store {
  // read, wait y now solo se pasan en las pruebas.
  constructor(file, { onProblem = null, read = (f) => fs.readFileSync(f, 'utf8'), wait = pause, now = Date.now } = {}) {
    this.file = file;
    this.backup = `${file}.bak`;
    this.data = {};
    this.timer = null;
    this.problem = null;
    this.onProblem = onProblem;
    this.read = read;
    this.wait = wait;
    this.now = now;
    this.frozen = false; // no se ha podido leer lo guardado: no se pisa
    this.backedUp = 0; // cuándo se hizo la última copia buena
    this.load();
  }

  // Lee un archivo, esperando un poco si está ocupado: { raw }, { missing } (no existe) o { error }.
  readFile(file) {
    for (let i = 1; ; i += 1) {
      try { return { raw: this.read(file) }; } catch (error) {
        if (error.code === 'ENOENT') return { missing: true };
        if (i >= READ_TRIES) return { error };
        this.wait(READ_WAIT);
      }
    }
  }

  load() {
    const main = this.readFile(this.file);
    const data = 'raw' in main ? parse(main.raw) : null;
    if (hasData(data)) {
      this.data = data;
      this.saveBackup();
      return;
    }
    const copy = this.readFile(this.backup);
    const saved = 'raw' in copy ? parse(copy.raw) : null;
    // Vacío pero válido: es lo que hay, salvo que la copia buena tenga datos (o no se pueda leer ahora).
    if (data && !hasData(saved) && !copy.error) {
      this.data = data;
      this.saveBackup();
      return;
    }
    if (main.missing && copy.missing) return; // primera vez: aún no hay nada guardado
    this.data = saved || {};
    const busy = main.error || copy.error;
    if (busy) {
      this.frozen = true;
      this.report('locked', busy.message);
      return;
    }
    const kept = main.missing ? '' : this.setAside();
    this.report(saved ? 'recovered' : 'reset', kept);
  }

  // Aparta el archivo dañado con un nombre que no esté usado. Devuelve cuál ('' si no se puede).
  setAside() {
    const base = this.file.replace(/\.json$/, '');
    for (let i = 0; i < 100; i += 1) {
      const copy = `${base}.corrupt${i ? `-${i}` : ''}.json`;
      try { fs.copyFileSync(this.file, copy, fs.constants.COPYFILE_EXCL); return copy; } catch (err) { if (err.code !== 'EEXIST') return ''; }
    }
    return '';
  }

  // Lo que hay ahora en el archivo (leído o escrito bien por la app) pasa a ser la copia buena.
  saveBackup() {
    try {
      writeWhole(this.backup, fs.readFileSync(this.file, 'utf8'));
      this.backedUp = this.now();
    } catch { /* sin copia nueva: sigue la anterior */ }
  }

  report(kind, detail = '') {
    this.problem = { kind, detail };
    if (this.onProblem) this.onProblem(this.problem);
  }

  get(key, fallback) {
    return Object.prototype.hasOwnProperty.call(this.data, key) ? this.data[key] : fallback;
  }

  set(key, value) {
    this.data[key] = value;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 250);
  }

  // Guarda ya. Devuelve si lo guardado en disco está al día; si falla, lo dice una vez y reintenta.
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.frozen) return false;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      if (this.now() - this.backedUp > BACKUP_EVERY) this.refreshBackup();
      writeWhole(this.file, JSON.stringify(this.data, null, 2));
      if (this.problem && this.problem.kind === 'save') this.problem = null;
      return true;
    } catch (err) {
      console.error('No se pudo guardar el estado:', err.message);
      if (!this.problem || this.problem.kind !== 'save') this.report('save', err.message);
      this.timer = setTimeout(() => this.flush(), SAVE_RETRY);
      if (this.timer.unref) this.timer.unref();
      return false;
    }
  }

  // Antes de guardar: lo que hay en disco, si está bien, pasa a ser la copia buena.
  refreshBackup() {
    try {
      const now = parse(fs.readFileSync(this.file, 'utf8'));
      if (!now) return;
      // Un archivo que alguien ha vaciado no sustituye a una copia con datos.
      if (!hasData(now)) { let kept = null; try { kept = parse(fs.readFileSync(this.backup, 'utf8')); } catch { /* sin copia */ } if (hasData(kept)) return; }
      this.saveBackup();
    } catch { /* aún no hay archivo */ }
  }

  close() {
    clearTimeout(this.timer);
    this.timer = null;
  }
}

module.exports = { Store };
