// «Optimiza»: cómo está el proyecto (git, rama y cambios sin confirmar). Lo usan la preparación
// de una mejora (el último commit de su rama, main.js) y «Aplicar» (optimize-apply.js), que
// solo une la mejora si nada ha cambiado. El resto de «Optimiza» está en optimize-hint.js.
const fs = require('fs');
const { findGit, gitNearBash, runGit, projectPrograms } = require('./git');

const GIT_MS = 8000;

// Cómo está el proyecto: { ok, git, dirty, branch } o { ok: false, error }.
async function checkProject(folder, { gitBash = null } = {}) {
  let isDir = false;
  try { isDir = Boolean(folder) && fs.statSync(folder).isDirectory(); } catch { /* no existe */ }
  if (!isDir) return { ok: false, error: 'La carpeta de este proyecto ya no existe.' };
  // Junto a su bash o en el PATH; nunca un «git» que haya en la carpeta del proyecto (git.js).
  const options = { cwd: folder, exe: gitNearBash(gitBash) || findGit(), timeout: GIT_MS };
  const inside = await runGit(['rev-parse', '--is-inside-work-tree'], options);
  if (inside.missing) return { ok: false, error: 'Optimiza necesita git. Instala Git for Windows (git-scm.com).' };
  if (!inside.ok || inside.stdout.trim() !== 'true') return { ok: true, git: false, dirty: false, branch: null };
  // Si el proyecto define programas que git ejecutaría al comparar, no se mira si hay cambios: se
  // da por hecho que los hay (y entonces no se aplica nada).
  const own = await projectPrograms(folder, { exe: options.exe, timeout: GIT_MS });
  const [status, head] = await Promise.all([
    own.ok && !own.found.length ? runGit(['status', '--porcelain'], options) : { ok: false },
    runGit(['rev-parse', '--abbrev-ref', 'HEAD'], options),
  ]);
  const branch = head.ok ? head.stdout.trim() : '';
  return { ok: true, git: true, dirty: status.ok ? status.stdout.trim() !== '' : true, branch: branch && branch !== 'HEAD' ? branch : null };
}

// El proyecto para preparar una mejora: su rama y su último commit.
// → { ok, folder, branch, sha } o { ok: false, error }.
async function projectHead(folder, { gitBash = null } = {}) {
  const project = await checkProject(folder, { gitBash });
  if (!project.ok) return { ok: false, error: project.error };
  if (!project.git) return { ok: false, error: 'el proyecto no usa git' };
  const head = await runGit(['rev-parse', '--verify', '-q', 'HEAD'], { cwd: folder, exe: gitNearBash(gitBash) || findGit(), timeout: GIT_MS });
  if (!head.ok) return { ok: false, error: 'el proyecto no tiene ningún commit' };
  if (!project.branch) return { ok: false, error: 'el proyecto no está en ninguna rama' };
  return { ok: true, folder, branch: project.branch, sha: head.stdout.trim() };
}

module.exports = { checkProject, projectHead };
