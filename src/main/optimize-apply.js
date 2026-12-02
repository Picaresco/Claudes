// «Aplicar» una mejora de «Optimiza» ya comprobada (optimize-prep.js) en el proyecto del usuario.
// Solo se aplica exactamente lo comprobado y solo si nada ha cambiado desde entonces:
//   - ninguna sesión de esa carpeta está trabajando;
//   - la misma rama, sin cambios sin confirmar (checkProject) y HEAD en el commit de partida;
//   - la mejora se trae del taller a una referencia propia y tiene que ser el commit comprobado;
//   - después de traerla se vuelven a mirar la rama y HEAD;
//   - se une con `git merge --ff-only --no-overwrite-ignore`: solo avanza la rama, sin mezclar
//     nada, y se para antes de pisar un archivo ignorado del usuario.
// Si el proyecto ha avanzado, se dice (moved): la oferta se vuelve a comprobar sobre lo nuevo.
const { runGit } = require('./git');
const { checkProject, identity, midOperation, C_LOCALE } = require('./optimize');
const { BRANCH } = require('./optimize-prep');

const REF = 'refs/claudhome/mejora';

// offer: la oferta lista · busy(): nombres de las pestañas de esa carpeta que están trabajando ·
// gitBash: para checkProject. → { ok, reason, moved }
async function applyOffer({ offer, busy = () => [], gitBash = null, git = runGit, check = checkProject }) {
  const no = (reason, moved = false) => ({ ok: false, reason, moved });
  const working = busy();
  if (working.length) return no(`Claude está trabajando en «${working[0]}»: espera a que termine para aplicar la mejora.`);
  const state = async () => {
    const project = await check(offer.folder, { gitBash });
    if (!project.ok) return { problem: project.error };
    if (!project.git) return { problem: 'Este proyecto ya no usa git.' };
    if (project.dirty) return { problem: 'Hay cambios sin confirmar en el proyecto: confírmalos o guárdalos antes de aplicar la mejora.' };
    if (project.branch !== offer.branch) return { problem: `El proyecto está en otra rama («${project.branch || 'ninguna'}»); la mejora es para «${offer.branch}».` };
    const mid = await midOperation((args) => git(args, { cwd: offer.folder }));
    if (mid !== false) return { problem: mid ? 'Hay una operación de git a medias (una fusión, un rebase, un revert…): termínala antes de aplicar la mejora.' : 'No se ha podido leer el proyecto.' };
    const head = await git(['rev-parse', 'HEAD'], { cwd: offer.folder });
    if (!head.ok) return { problem: 'No se ha podido leer el proyecto.' };
    if (head.stdout.trim() !== offer.baseSha) return { moved: true };
    return {};
  };
  const before = await state();
  if (before.problem) return no(before.problem);
  if (before.moved) return no('El proyecto ha cambiado desde que se preparó la mejora: ClaudHome la vuelve a comprobar sobre los últimos cambios.', true);
  const fetched = await git(['fetch', '--quiet', '--no-tags', offer.taller, `+refs/heads/${BRANCH}:${REF}`], { cwd: offer.folder, env: { GIT_ALLOW_PROTOCOL: 'file' }, timeout: 120000 });
  const drop = () => git(['update-ref', '-d', REF], { cwd: offer.folder });
  if (!fetched.ok) return no('No se ha podido traer la mejora preparada.');
  const got = await git(['rev-parse', REF], { cwd: offer.folder });
  if (!got.ok || got.stdout.trim() !== offer.newSha) { await drop(); return no('La mejora preparada no es la que se comprobó: no se aplica.'); }
  const again = await state();
  if (again.problem || again.moved) { await drop(); return no(again.problem || 'El proyecto ha cambiado mientras tanto: ClaudHome la vuelve a comprobar.', Boolean(again.moved)); }
  // Justo antes de unirla, otra vez: Claude puede haber empezado a trabajar mientras tanto.
  const nowWorking = busy();
  if (nowWorking.length) { await drop(); return no(`Claude está trabajando en «${nowWorking[0]}»: espera a que termine para aplicar la mejora.`); }
  const merged = await git(['merge', '--ff-only', '--no-overwrite-ignore', '--quiet', offer.newSha], { cwd: offer.folder, timeout: 120000, env: C_LOCALE });
  await drop();
  if (!merged.ok) {
    // Solo si todo sigue como estaba se puede decir que no se ha tocado nada.
    if (!(await untouched({ folder: offer.folder, head: offer.baseSha, gitBash, git, check }))) return no('La mejora ha quedado a medias al aplicarla: revisa el proyecto (git status) o pídele a Claude que lo deje como estaba.');
    const overwrite = /would be overwritten|ignored/i.test(merged.stderr);
    return no(overwrite ? 'Un archivo ignorado del proyecto se pisaría al aplicar la mejora: no se ha tocado nada.' : `No se ha podido aplicar la mejora (${firstLine(merged.stderr)}). No se ha tocado nada.`);
  }
  return { ok: true, reason: null, moved: false };
}

// ¿Sigue todo como estaba? En `head`, sin cambios sin guardar. Tras un intento que ha fallado: solo
// entonces se puede decir que no se ha tocado nada.
async function untouched({ folder, head, gitBash, git, check }) {
  const project = await check(folder, { gitBash });
  const now = await git(['rev-parse', 'HEAD'], { cwd: folder });
  return Boolean(project.ok && project.git && !project.dirty && now.ok && now.stdout.trim() === head);
}
const firstLine = (text) => text.trim().split(/\r?\n/)[0].slice(0, 200);

// «Deshacer la mejora» ya aplicada, sin reescribir el historial (vale aunque se haya subido y aunque
// haya commits después): un commit nuevo que quita sus cambios y deja lo demás.
//   - Con Claude parado, en la misma rama, sin cambios sin guardar ni operaciones de git a medias
//     (una fusión, un revert de varios commits en pausa…), que nunca se tocan.
//   - El commit se calcula aparte, sin tocar la carpeta (git merge-tree: lo de ahora menos lo que
//     cambió la mejora). Si lo de después choca con ella, no se hace nada.
//   - Se une como al aplicar: `merge --ff-only --no-overwrite-ignore`, solo si nada se ha movido.
//     Se para antes de pisar un archivo ignorado (uno que la mejora borró y el usuario ha vuelto a
//     crear, por ejemplo). Si aun así algo falla, se comprueba que todo sigue como estaba.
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

module.exports = { applyOffer, undoApplied, REF };
