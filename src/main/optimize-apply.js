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
const { checkProject } = require('./optimize');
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
  const merged = await git(['merge', '--ff-only', '--no-overwrite-ignore', '--quiet', offer.newSha], { cwd: offer.folder, timeout: 120000 });
  await drop();
  if (!merged.ok) {
    const ignored = /ignored|ignorad/i.test(merged.stderr);
    return no(ignored ? 'Un archivo ignorado del proyecto se pisaría al aplicar la mejora: no se ha tocado nada.' : `No se ha podido aplicar la mejora (${merged.stderr.trim().slice(0, 200)}). No se ha tocado nada.`);
  }
  return { ok: true, reason: null, moved: false };
}

module.exports = { applyOffer, REF };
