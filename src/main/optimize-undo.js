// «Deshacer la última mejora» de «Optimiza»: lo único que queda de él.
// Optimiza preparaba en segundo plano mejoras comprobadas de cada proyecto. Se quitó el 2026-12-19:
// en 17 días no ofreció ninguna, porque los proyectos casi nunca tienen pruebas que pasen en una
// copia aislada (y la cobertura, que pedían las mejoras de estructura, solo se medía con Node).
// Quien aplicó una mejora antes puede deshacerla desde la rueda: su registro (`applied`) sigue en
// state.json, dentro de `optimizeHints`, que no se borra ni se cambia salvo ese registro. Los commits
// «Estado antes de optimizar» nunca se tocan: pueden guardar trabajo del usuario.
// Al poco de abrir la app se borran las copias de los proyectos que dejaron sus preparaciones (sweep).
const fs = require('fs');
const path = require('path');
const { findGit, gitNearBash, runGit, projectPrograms } = require('./git');
const { removeTreeAsync } = require('./fs-tree');
const { norm } = require('./growth');

const GIT_MS = 8000;
const STORE_KEY = 'optimizeHints';
const IN_PROGRESS = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'sequencer', 'rebase-merge', 'rebase-apply', 'BISECT_LOG'];
const C_LOCALE = { LANGUAGE: 'C', LC_ALL: 'C' }; // los mensajes de git, en inglés, para reconocerlos
const WHO = ['user.name=ClaudHome', 'user.email=claudhome@localhost'];
// El git de la app: junto a su bash o en el PATH; nunca uno que haya en la carpeta del proyecto.
const gitExe = (gitBash) => gitNearBash(gitBash) || findGit();

// Cómo está el proyecto: { ok, git, dirty, branch } o { ok: false, error }.
async function checkProject(folder, { gitBash = null } = {}) {
  let isDir = false;
  try { isDir = Boolean(folder) && fs.statSync(folder).isDirectory(); } catch { /* no existe */ }
  if (!isDir) return { ok: false, error: 'La carpeta de este proyecto ya no existe.' };
  // Junto a su bash o en el PATH; nunca un «git» que haya en la carpeta del proyecto (git.js).
  const options = { cwd: folder, exe: gitExe(gitBash), timeout: GIT_MS };
  const inside = await runGit(['rev-parse', '--is-inside-work-tree'], options);
  if (inside.missing) return { ok: false, error: 'Para deshacer la mejora hace falta git. Instala Git for Windows (git-scm.com).' };
  if (!inside.ok || inside.stdout.trim() !== 'true') return { ok: true, git: false, dirty: false, branch: null };
  // Si el proyecto define programas que git ejecutaría al comparar, no se mira si hay cambios: se
  // da por hecho que los hay (y entonces no se toca nada).
  const own = await projectPrograms(folder, { exe: options.exe, timeout: GIT_MS });
  const [status, head] = await Promise.all([
    own.ok && !own.found.length ? runGit(['status', '--porcelain'], options) : { ok: false },
    runGit(['rev-parse', '--abbrev-ref', 'HEAD'], options),
  ]);
  const branch = head.ok ? head.stdout.trim() : '';
  return { ok: true, git: true, dirty: status.ok ? status.stdout.trim() !== '' : true, branch: branch && branch !== 'HEAD' ? branch : null };
}

// ¿Hay una operación de git a medias (una fusión, un rebase, un cherry-pick o un revert de varios
// commits, un bisect)? run(args): git en el proyecto. → true / false, o null si no se sabe.
async function midOperation(run) {
  const gitDir = await run(['rev-parse', '--absolute-git-dir']);
  if (!gitDir.ok) return null;
  const dir = gitDir.stdout.trim();
  return IN_PROGRESS.some((name) => fs.existsSync(path.join(dir, name)));
}

// La identidad para un commit de ClaudHome: la del usuario; lo que le falte, de ClaudHome.
// run(args): git en el proyecto. → opciones «clave=valor» para runGit.
async function identity(run) {
  const [name, email] = await Promise.all([run(['config', 'user.name']), run(['config', 'user.email'])]);
  return [name.ok && name.stdout.trim() ? null : WHO[0], email.ok && email.stdout.trim() ? null : WHO[1]].filter(Boolean);
}

// ¿Sigue todo como estaba? En `head`, sin cambios sin guardar. Tras un intento que ha fallado: solo
// entonces se puede decir que no se ha tocado nada.
async function untouched({ folder, head, gitBash, git, check }) {
  const project = await check(folder, { gitBash });
  const now = await git(['rev-parse', 'HEAD'], { cwd: folder });
  return Boolean(project.ok && project.git && !project.dirty && now.ok && now.stdout.trim() === head);
}
const firstLine = (text) => text.trim().split(/\r?\n/)[0].slice(0, 200);

// Deshacer la mejora ya aplicada, sin reescribir el historial (vale aunque se haya subido y aunque
// haya commits después): un commit nuevo que quita sus cambios y deja lo demás.
//   - Con Claude parado, en la misma rama, sin cambios sin guardar ni operaciones de git a medias
//     (una fusión, un revert de varios commits en pausa…), que nunca se tocan.
//   - El commit se calcula aparte, sin tocar la carpeta (git merge-tree: lo de ahora menos lo que
//     cambió la mejora). Si lo de después choca con ella, no se hace nada.
//   - Se une con `merge --ff-only --no-overwrite-ignore`, solo si nada se ha movido. Se para antes
//     de pisar un archivo ignorado (uno que la mejora borró y el usuario ha vuelto a crear, por
//     ejemplo). Si aun así algo falla, se comprueba que todo sigue como estaba.
//   - Con un programa propio para fusionar (merge.*.driver), no: se deshace a mano.
// applied: { folder, branch, baseSha, newSha, reason }. → { ok, reason }
const CLASH = 'Los cambios hechos después de la mejora chocan con ella: no se ha tocado nada. Puedes pedirle a Claude que la deshaga a mano.';

async function undoApplied({ applied, busy = () => [], gitBash = null, git = runGit, check = checkProject }) {
  const no = (reason) => ({ ok: false, reason });
  const cwd = applied.folder;
  const run = (args, more = {}) => git(args, { cwd, ...more });
  const working = () => { const names = busy(); return names.length ? `Claude está trabajando en «${names[0]}»: espera a que termine para deshacer la mejora.` : null; };
  const state = async () => {
    const project = await check(cwd, { gitBash });
    if (!project.ok) return { problem: project.error };
    if (!project.git) return { problem: 'Este proyecto ya no usa git.' };
    if (project.dirty) return { problem: 'Hay cambios sin guardar en el proyecto: guárdalos antes de deshacer la mejora.' };
    if (project.branch !== applied.branch) return { problem: `El proyecto está en otra rama («${project.branch || 'ninguna'}»); la mejora se aplicó en «${applied.branch}».` };
    const mid = await midOperation(run);
    if (mid !== false) return { problem: mid ? 'Hay una operación de git a medias (una fusión, un rebase, un revert…): termínala antes de deshacer la mejora.' : 'No se ha podido leer el proyecto.' };
    const head = await run(['rev-parse', 'HEAD']);
    return head.ok ? { head: head.stdout.trim() } : { problem: 'No se ha podido leer el proyecto.' };
  };
  const busyNow = working();
  if (busyNow) return no(busyNow);
  const before = await state();
  if (before.problem) return no(before.problem);
  const inHistory = await run(['merge-base', '--is-ancestor', applied.newSha, before.head]);
  if (!inHistory.ok) return no('La mejora ya no está en esta rama: no hay nada que deshacer.');
  const drivers = await run(['config', '--name-only', '--get-regexp', '^merge\\..*\\.driver$']);
  if (drivers.ok && drivers.stdout.trim()) return no('El proyecto usa un programa propio para fusionar cambios (merge.*.driver): deshaz la mejora a mano, con git revert.');
  if (!drivers.ok && drivers.code !== 1) return no('No se ha podido leer el proyecto.');
  // Lo de ahora, menos lo que cambió la mejora (de newSha a baseSha), sin tocar la carpeta.
  const merged = await run(['merge-tree', '--write-tree', '--no-messages', `--merge-base=${applied.newSha}`, before.head, applied.baseSha], { timeout: 120000, env: C_LOCALE });
  if (merged.code === 1) return no(CLASH);
  if (!merged.ok) {
    if (/unknown option|usage:/i.test(merged.stderr)) return no('Para deshacerla hace falta un git más reciente (2.40 o posterior): actualiza Git for Windows. No se ha tocado nada.');
    return no(`No se ha podido calcular cómo deshacerla (${firstLine(merged.stderr)}). No se ha tocado nada.`);
  }
  const tree = merged.stdout.split(/\r?\n/)[0].trim();
  const current = await run(['rev-parse', `${before.head}^{tree}`]);
  if (current.ok && current.stdout.trim() === tree) return no('Los cambios de la mejora ya no están en el proyecto: no hay nada que deshacer.');
  const message = `Deshacer la mejora de Optimiza (ClaudHome)\n\nQuita los cambios de ${applied.baseSha.slice(0, 8)}..${applied.newSha.slice(0, 8)}${applied.reason ? `: ${applied.reason}` : ''}.`;
  const commit = await run(['commit-tree', tree, '-p', before.head, '--no-gpg-sign', '-m', message], { config: await identity(run) });
  if (!commit.ok) return no('No se ha podido preparar el commit que la deshace. No se ha tocado nada.');
  // Justo antes de unirlo, otra vez: nada se ha movido y Claude no ha empezado a trabajar.
  const again = await state();
  if (again.problem) return no(again.problem);
  if (again.head !== before.head) return no('El proyecto ha cambiado mientras tanto: vuelve a intentarlo.');
  const busyLater = working();
  if (busyLater) return no(busyLater);
  const moved = await run(['merge', '--ff-only', '--no-overwrite-ignore', '--quiet', commit.stdout.trim()], { timeout: 120000, env: C_LOCALE });
  if (moved.ok) return { ok: true, reason: null };
  if (!(await untouched({ folder: cwd, head: before.head, gitBash, git, check }))) return no('Deshacer la mejora ha quedado a medias: revisa el proyecto (git status) o pídele a Claude que lo deje como estaba.');
  if (/would be overwritten/i.test(moved.stderr)) return no('Un archivo del proyecto que git no sigue (ignorado) se pisaría al deshacer la mejora: no se ha tocado nada. Muévelo o bórralo y vuelve a intentarlo.');
  return no(`No se ha podido deshacer la mejora (${firstLine(moved.stderr)}). No se ha tocado nada.`);
}

// El registro de la mejora aplicada, si tiene la forma que guardaba Optimiza y es de ese proyecto
// (key: su carpeta, como la guarda norm): un registro que apunte a otra carpeta no se ofrece ni se usa.
const SHA = /^[0-9a-f]{40,64}$/;
const isSha = (x) => typeof x === 'string' && SHA.test(x);
function appliedOf(rec, key) {
  const a = rec && rec.applied;
  if (!a || typeof a !== 'object') return null;
  if (typeof a.folder !== 'string' || !a.folder || typeof a.branch !== 'string' || !a.branch) return null;
  if (!key || norm(a.folder) !== key) return null;
  if (!isSha(a.baseSha) || !isSha(a.newSha)) return null;
  return { folder: a.folder, branch: a.branch, baseSha: a.baseSha, newSha: a.newSha, reason: typeof a.reason === 'string' ? a.reason.slice(0, 300) : '', at: a.at };
}

// store: store.js · tabs: tabs.js · send(canal, …): a la interfaz · undo(applied, key) → { ok, reason }
// (undoApplied, con el git de la app y Claude parado en esa carpeta).
function createUndo({ store, tabs, send = () => {}, log = () => {}, undo }) {
  const all = () => store.get(STORE_KEY, {}) || {};
  const keyOf = (tabId) => { const folder = (tabs.get(tabId) || {}).folder; return folder ? norm(folder) : null; };
  const label = (tabId) => (tabs.label ? tabs.label(tabId) : tabId);
  // Lo que necesita la interfaz: { undo: { reason, at } } o { undo: null }.
  const stateOf = (key) => {
    const applied = key ? appliedOf(all()[key], key) : null;
    return { undo: applied ? { reason: applied.reason, at: applied.at } : null };
  };
  const hint = (tabId) => stateOf(keyOf(tabId));
  // Al abrir una pestaña: si su proyecto tiene una mejora aplicada, la rueda ofrece deshacerla.
  const refresh = (tabId) => { const state = hint(tabId); if (state.undo) send('optimize:hint', tabId, state); };
  const busy = new Set(); // proyectos con un «deshacer» en marcha: dos clics seguidos no hacen dos
  async function undoLast(tabId) {
    const key = keyOf(tabId);
    const applied = key ? appliedOf(all()[key], key) : null;
    if (!applied) return { ok: false, reason: 'No hay ninguna mejora aplicada que deshacer.' };
    if (busy.has(key)) return { ok: false, reason: 'Ya se está deshaciendo la mejora.' };
    busy.add(key);
    try {
      const result = await undo(applied, key);
      if (result.ok) {
        const data = all();
        if (data[key]) store.set(STORE_KEY, { ...data, [key]: { ...data[key], applied: null } });
        log(`Optimiza: ${label(tabId)} deshace la mejora aplicada (${applied.reason})`);
        // Todas las pestañas de ese proyecto dejan de ofrecerla, no solo la que la ha deshecho.
        for (const [id, tab] of tabs.map) if (tab && tab.folder && norm(tab.folder) === key) send('optimize:hint', id, { undo: null });
      }
      return result;
    } finally {
      busy.delete(key);
    }
  }
  return { hint, refresh, undoLast };
}

// Las copias de los proyectos que dejaron las preparaciones de Optimiza: carpetas con nombre de 10
// cifras hexadecimales (una por proyecto) y «registros». Solo esas, dentro de la carpeta fija de la
// app (nada que se lea del estado), y sin seguir enlaces ni uniones (fs-tree.js): si la propia carpeta
// es un enlace o una unión, no se toca nada (lo de dentro sería de otro sitio). Sin parar el proceso:
// una copia con node_modules tarda. → promesa con cuántas se borran.
const WORKSHOP = /^[0-9a-f]{10}$/;
async function sweep(root, { remove = removeTreeAsync } = {}) {
  try { const st = fs.lstatSync(root); if (st.isSymbolicLink() || !st.isDirectory()) return 0; } catch { return 0; }
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return 0; }
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !(WORKSHOP.test(entry.name) || entry.name === 'registros')) continue;
    try { await remove(path.join(root, entry.name)); removed += 1; } catch { /* en uso: al próximo arranque */ }
  }
  try { fs.rmdirSync(root); } catch { /* no está vacía o no existe */ }
  return removed;
}

module.exports = { createUndo, undoApplied, checkProject, midOperation, identity, gitExe, sweep, appliedOf, C_LOCALE, WHO };
