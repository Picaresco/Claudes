// Localiza Claude Code y decide con qué conversación arranca cada pestaña.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { findProgram } = require('./programs');
const { configDir } = require('./claude-config');

const UUID_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i;

let claudePath; // undefined = sin buscar todavía; null = no encontrado

function findClaude() {
  if (claudePath === undefined) claudePath = findProgram('claude', [path.join(os.homedir(), '.local', 'bin', 'claude.exe')]);
  return claudePath;
}

const projectsRoot = () => path.join(configDir(), 'projects');

// Claude Code guarda cada conversación en
// ~/.claude/projects/<carpeta con los caracteres no alfanuméricos cambiados por «-»>/<id>.jsonl
function projectDir(cwd) {
  const wanted = path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, '-').toLowerCase();
  let names;
  try { names = fs.readdirSync(projectsRoot()); } catch { return null; }
  const match = names.find((n) => n.toLowerCase() === wanted);
  return match ? path.join(projectsRoot(), match) : null;
}

function transcriptExists(cwd, sessionId) {
  const dir = projectDir(cwd);
  return Boolean(dir && sessionId && fs.existsSync(path.join(dir, `${sessionId}.jsonl`)));
}

// La carpeta que apunta una conversación en sus primeras líneas ("cwd"); null si no la apunta
// (vacía, o de una versión que no lo hacía); undefined si no se ha podido saber (no se puede leer, o
// no aparece en lo que se lee).
// La primera línea puede ser larga (un resumen): se lee por trozos hasta dar con ella, CWD_MAX como mucho.
const CWD_CHUNK = 256 * 1024;
const CWD_MAX = 16 * 1024 * 1024;
const CWD_MARK = /"cwd"\s*:\s*("(?:[^"\\]|\\.)*")/;
function recordedCwd(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const chunk = Buffer.alloc(CWD_CHUNK);
    // Por líneas enteras (en latin1: cada byte, una letra): la carpeta es el "cwd" de la propia línea,
    // no uno que aparezca dentro (el de una herramienta).
    const own = (line) => {
      if (!CWD_MARK.test(line)) return undefined;
      try {
        const entry = JSON.parse(Buffer.from(line, 'latin1').toString('utf8'));
        return entry && typeof entry.cwd === 'string' && entry.cwd ? entry.cwd : undefined;
      } catch { return undefined; }
    };
    let rest = ''; // el principio de una línea que sigue en el trozo siguiente
    for (let pos = 0; ;) {
      // En el tope: si no queda nada, se ha leído entera (falta mirar su última línea); si queda,
      // es demasiado grande para saberlo y no se da por buena.
      if (pos >= CWD_MAX && fs.readSync(fd, chunk, 0, 1, pos)) return undefined;
      const read = fs.readSync(fd, chunk, 0, CWD_CHUNK, pos);
      if (!read) return own(rest) || null; // leída entera: la última línea, o no la apunta
      const lines = (rest + chunk.toString('latin1', 0, read)).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        const found = own(line);
        if (found) return found;
      }
      pos += read;
    }
  } catch { return undefined; } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* ya cerrado */ } }
  }
}
const samePath = (a, b) => {
  const [x, y] = [path.resolve(a), path.resolve(b)];
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
};

// La conversación más reciente de la carpeta que no esté en uso. Claude Code guarda juntas las de
// carpetas cuyo nombre solo cambia en signos («mi-app» y «mi.app»): la que apunta otra carpeta no
// es de esta (retomarla aquí mezclaría dos proyectos).
function latestSession(cwd, inUse) {
  const dir = projectDir(cwd);
  if (!dir) return null;
  const found = [];
  for (const name of fs.readdirSync(dir)) {
    if (!UUID_FILE.test(name)) continue;
    const id = name.slice(0, -'.jsonl'.length);
    if (inUse.has(id)) continue;
    try { found.push({ id, file: path.join(dir, name), mtime: fs.statSync(path.join(dir, name)).mtimeMs }); } catch { /* ya no está */ }
  }
  found.sort((a, b) => b.mtime - a.mtime);
  for (const { id, file } of found) {
    const where = recordedCwd(file);
    if (where === undefined) continue; // no se ha podido saber de qué carpeta es
    if (!where || samePath(where, cwd)) return id;
  }
  return null;
}

// mode:
//   'resume'   → la conversación propia de la pestaña; si ya no existe, una nueva.
//   'continue' → la más reciente de la carpeta que no esté abierta en otra pestaña.
//   'new'      → una conversación nueva.
// fresh, profile: al cambiar a la cuenta `fresh` se eligió «Empezar conversaciones nuevas» para esta
// pestaña (ui/account-switch.js); si es la que está en uso (profile), no se retoma: empieza otra.
function plan({ cwd, sessionId, mode, exclude, fresh = null, profile = null }) {
  const inUse = new Set(exclude || []);
  const anew = mode === 'resume' && Boolean(fresh) && fresh === profile;
  if (mode === 'resume' && !anew && sessionId && !inUse.has(sessionId) && transcriptExists(cwd, sessionId)) {
    return { args: ['--resume', sessionId], sessionId, resumed: true };
  }
  if (mode === 'continue') {
    const latest = latestSession(cwd, inUse);
    if (latest) return { args: ['--resume', latest], sessionId: latest, resumed: true };
  }
  const id = crypto.randomUUID();
  return { args: ['--session-id', id], sessionId: id, resumed: false, ...(anew ? { fresh: true } : {}) };
}

// ── De qué cuenta es una conversación, según Claude Code ──
// Claude Code (2.1.339) apunta en cada conversación guardada de qué cuenta es: líneas
// {"type":"session-owner","accountUuid":…,"organizationUuid":…,"via":"login"}, que repite con cada
// turno. Al retomarla solo pregunta («This session belongs to another account») si ese dueño está
// fijado (lleva «via»: cómo entró esa cuenta) y es otra cuenta. Las conversaciones de antes llevan la
// marca sin «via»: las deja seguir con cualquier cuenta, y la fija cuando las retoma la suya. (Visto
// en la prueba real del 2026-12-08; no está documentado.) ClaudHome solo lo lee, para preguntar al
// cambiar de cuenta cuando Claude Code vaya a preguntar; si un día cambia, aquí no se sabrá el dueño,
// ClaudHome no preguntará y quedará el aviso de Claude Code, que la pestaña señala.
const OWNER_TAIL = 4 * 1024 * 1024; // lo más que se lee, desde el final (la marca va con cada turno)
const OWNER_CHUNK = 256 * 1024;

// Lo que dice una línea de la conversación: undefined si no es una marca del dueño; null si lo es pero
// no se entiende (a medio escribir, o sin cuenta: otra forma de entrar); si no, { account, org, settled }.
function ownerMark(line) {
  // Dentro de un mensaje las comillas van escapadas: así, tal cual, solo sale en una marca.
  if (!line.includes('"session-owner"')) return undefined;
  let entry;
  try { entry = JSON.parse(line.toString('utf8')); } catch { return null; }
  if (!entry || entry.type !== 'session-owner') return undefined;
  if (typeof entry.accountUuid !== 'string' || !entry.accountUuid) return null;
  return { account: entry.accountUuid, org: typeof entry.organizationUuid === 'string' ? entry.organizationUuid : null, settled: typeof entry.via === 'string' && Boolean(entry.via) };
}

// El dueño apuntado en esa conversación: { account, org, settled } (settled: fijado), o null si no se
// sabe. Manda la última marca: se busca desde el final, por líneas enteras (en bytes: un trozo puede
// cortar una letra de varios).
function owner(cwd, sessionId, { tail = OWNER_TAIL } = {}) {
  if (typeof sessionId !== 'string' || !UUID_FILE.test(`${sessionId}.jsonl`)) return null;
  let fd = null;
  try {
    const dir = projectDir(cwd);
    if (!dir) return null;
    // Solo un archivo que esté de verdad dentro de las conversaciones de Claude Code (no un enlace a otro sitio).
    const file = fs.realpathSync.native(path.join(dir, `${sessionId}.jsonl`));
    const inside = path.relative(fs.realpathSync.native(projectsRoot()), file);
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return null;
    fd = fs.openSync(file, 'r');
    let pos = fs.fstatSync(fd).size;
    const stop = Math.max(0, pos - tail);
    let carry = Buffer.alloc(0); // el principio de una línea que empieza más atrás
    while (pos > stop) {
      const size = Math.min(OWNER_CHUNK, pos - stop);
      pos -= size;
      const chunk = Buffer.alloc(size);
      if (fs.readSync(fd, chunk, 0, size, pos) !== size) return null; // ha cambiado mientras se leía
      const data = Buffer.concat([chunk, carry]);
      let end = data.length;
      while (end > 0) {
        const nl = data.lastIndexOf(0x0a, end - 1);
        if (nl < 0) break;
        const found = ownerMark(data.subarray(nl + 1, end));
        if (found !== undefined) return found;
        end = nl;
      }
      if (pos === 0) { // el principio del archivo: la primera línea está entera
        const found = ownerMark(data.subarray(0, end));
        if (found !== undefined) return found;
      }
      carry = data.subarray(0, end);
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* ya cerrado */ } }
  }
}

// Con esa cuenta (su identificador): 'ask' si Claude Code preguntará al retomarla, 'free' si la deja
// seguir, o null si no se sabe (sin marca, o sin saber qué cuenta es).
function verdict(mark, account) {
  if (!mark || !mark.account || !account) return null;
  return mark.settled && mark.account !== account ? 'ask' : 'free';
}

// De esas pestañas ({ id, cwd, sessionId }), con esa cuenta: { ask, free } (sus identificadores; de las
// que no se sabe, en ninguna). known(tab): ¿es una pestaña de la app? Lo pide la ventana, así que no se
// mira nada que no sea suyo, ni más que unas pocas de una vez.
const STANDING_MAX = 24;
function standing(tabs, account, known = () => true) {
  const out = { ask: [], free: [] };
  if (!account || !Array.isArray(tabs)) return out;
  const seen = new Set();
  for (const tab of tabs) {
    if (seen.size >= STANDING_MAX) break;
    if (!tab || typeof tab.id !== 'string' || typeof tab.cwd !== 'string' || typeof tab.sessionId !== 'string' || seen.has(tab.id) || !known(tab)) continue;
    seen.add(tab.id);
    const result = verdict(owner(tab.cwd, tab.sessionId), account);
    if (result) out[result].push(tab.id);
  }
  return out;
}

module.exports = { findClaude, plan, owner, verdict, standing, STANDING_MAX };
