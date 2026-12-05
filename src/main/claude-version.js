// La versión de Claude Code instalada (`claude --version` → «2.1.337 (Claude Code)»), para usar lo que
// solo tienen las versiones nuevas. Un evento de hook que Claude Code no conoce bloquea el arranque
// de la sesión con un aviso que espera respuesta, así que lo nuevo solo se pide si la versión llega.
const { execFile } = require('child_process');
const { command } = require('./haiku');

// El hook Interrupt (al parar a Claude con Esc o al rechazar un permiso): desde la 2.1.335.
const INTERRUPT_HOOK = [2, 1, 335];

// «2.1.337 (Claude Code)» → [2, 1, 337], o null.
function parseVersion(text) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(text || ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

// ¿`version` es `min` o posterior? Sin versión conocida, no.
function atLeast(version, min) {
  if (!Array.isArray(version)) return false;
  for (let i = 0; i < 3; i += 1) {
    if (version[i] !== min[i]) return version[i] > min[i];
  }
  return true;
}

// Pregunta la versión al ejecutable de Claude Code. → [mayor, menor, parche] o null. `cwd`: desde
// dónde (nunca la carpeta de un proyecto).
function claudeVersion(exe, env = process.env, { cwd, run = null } = {}) {
  if (!exe) return Promise.resolve(null);
  const opts = { env, timeout: 20000, windowsHide: true, ...(cwd ? { cwd } : {}) };
  if (run) return Promise.resolve(run(exe, ['--version'], opts)).then((r) => parseVersion(r && r.stdout));
  const cmd = command(exe, ['--version']);
  return new Promise((resolve) => {
    execFile(cmd.file, cmd.args, { ...opts, windowsVerbatimArguments: cmd.verbatim }, (err, stdout) => resolve(err ? null : parseVersion(stdout)));
  });
}

module.exports = { INTERRUPT_HOOK, parseVersion, atLeast, claudeVersion };
