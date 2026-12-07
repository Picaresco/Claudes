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

function latestSession(cwd, inUse) {
  const dir = projectDir(cwd);
  if (!dir) return null;
  let best = null;
  for (const name of fs.readdirSync(dir)) {
    if (!UUID_FILE.test(name)) continue;
    const id = name.slice(0, -'.jsonl'.length);
    if (inUse.has(id)) continue;
    let mtime;
    try { mtime = fs.statSync(path.join(dir, name)).mtimeMs; } catch { continue; }
    if (!best || mtime > best.mtime) best = { id, mtime };
  }
  return best ? best.id : null;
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

module.exports = { findClaude, plan };
