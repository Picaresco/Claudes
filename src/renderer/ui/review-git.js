// ── «Codex no puede revisar aquí» ────────────────────────────────
// Codex solo revisa los cambios de proyectos con git. Cuando una revisión se salta por eso
// (session-events.js, onReviewResult), en vez de un aviso de pasada sale esta tarjeta encima de la
// terminal de la pestaña, como las de «Optimiza» y las ideas: «Crear git aquí» (un git local, sin
// remoto, con una foto del proyecto), «Ahora no» (una semana) y «No avisar aquí». Qué se recuerda
// y dónde se puede crear lo decide src/main/review-git.js.
import { api, el } from './dom.js';
import { isBusy } from './model.js';
import { renderToolbar } from './render.js';
import { gitNotice } from './sessions.js';
import { views, toast } from './state.js';
import { queueFit, focusTerminal } from './views.js';

const SHIELD = '<svg aria-hidden="true" width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 1.8 13 3.6v4c0 3-2.1 5.3-5 6.6-2.9-1.3-5-3.6-5-6.6v-4z"/><path d="M5.8 8.2 7.4 9.8l3-3.4"/></svg>';

function removeCard(view) {
  if (!view || !view.reviewGitEl) return;
  view.reviewGitEl.remove();
  view.reviewGitEl = null;
  queueFit();
}

// Las sesiones abiertas en la misma carpeta (también esta): si alguna trabaja o tiene algo en segundo
// plano, la foto se llevaría sus cambios a medias y Codex ya no los vería.
const folderKey = (cwd) => String(cwd || '').replace(/[\\/]+$/, '').toLowerCase();
const busyHere = (view) => [...views.values()].some((other) => folderKey(other.tab.cwd) === folderKey(view.tab.cwd) && other.started && !other.exited && isBusy(other));

async function answer(view, choice) {
  const { tab } = view;
  const card = view.reviewGitEl;
  if (!card || view.reviewGitBusy) return; // una respuesta a la vez (mientras se crea, los tres botones esperan)
  const buttons = [...card.querySelectorAll('button')];
  const go = card.querySelector('.git-go');
  if (choice === 'crear' && busyHere(view)) {
    toast(`«${tab.name}»: se podrá cuando Claude termine en esta carpeta (también lo que siga en segundo plano). Si no, la foto del proyecto se llevaría cambios a medias.`, 9000);
    return;
  }
  view.reviewGitBusy = true;
  for (const b of buttons) b.disabled = true;
  if (choice === 'crear') go.textContent = 'Creando…';
  let res;
  try { res = await api.reviewGitAnswer(tab.id, choice); } catch { res = { state: 'failed', reason: 'no se ha podido preguntar a la app', repo: false }; }
  view.reviewGitBusy = false;
  if (!views.has(tab.id)) return;
  if (!res) res = { state: 'failed', reason: 'sin respuesta', repo: false };
  // Aún no se puede (Claude trabaja en otra pestaña de la carpeta, o ya se está creando), o la
  // respuesta no ha quedado guardada: la tarjeta sigue, para volver a pulsar.
  const settled = choice === 'crear' ? !res.again : res.state === (choice === 'nunca' ? 'never' : 'later');
  if (!settled) {
    for (const b of buttons) b.disabled = false;
    go.textContent = 'Crear git aquí';
    toast(choice === 'crear' ? `«${tab.name}»: ${res.reason}.` : `«${tab.name}»: no se ha podido guardar tu respuesta${res.reason ? ` (${res.reason})` : ''}. Prueba otra vez.`, 9000);
    return;
  }
  // La respuesta vale para la carpeta: se van las tarjetas de todas sus pestañas.
  for (const other of views.values()) {
    if (folderKey(other.tab.cwd) !== folderKey(tab.cwd)) continue;
    removeCard(other);
    if (choice === 'crear') {
      other.gitRepo = res.repo === true;
      other.gitReason = other.gitRepo ? '' : res.reason || '';
    }
  }
  if (choice === 'crear') {
    gitNotice(tab, res);
    if (res.state === 'exists') toast(`«${tab.name}» ya tiene git: Codex revisará lo que cambie Claude.`);
    // Solo hay un sitio para los avisos: este, cuando el anterior ya se ha leído.
    if (res.raced) setTimeout(() => toast(`Ojo: Claude ha empezado a trabajar en «${tab.name}» mientras se hacía la foto. Lo que cambiara en ese momento puede no salir en la primera revisión de Codex.`, 10000), 4500);
    renderToolbar(); // el botón de SuperPowers, si está encendido, pasa a «al máximo»
  } else if (choice === 'nunca') {
    toast(`No se avisará más de esto en «${tab.name}». Codex seguirá sin revisar aquí mientras la carpeta no tenga git.`, 9000);
  }
  focusTerminal();
}

function buildCard(view) {
  const box = el('section', 'idea-card git-card');
  box.setAttribute('role', 'region');
  box.setAttribute('aria-label', 'Codex no puede revisar este proyecto');
  const head = el('div', 'idea-head');
  const icon = el('span', 'idea-spark git-icon');
  icon.innerHTML = SHIELD;
  const titles = el('div', 'idea-titles');
  titles.append(el('div', 'idea-kicker git-kicker', 'Codex · sin revisar'), el('div', 'idea-title', 'Codex no puede revisar los cambios de este proyecto'));
  head.append(icon, titles);
  const why = el('p', 'idea-why', `Codex solo revisa proyectos con git, y «${view.tab.name}» no lo tiene. ClaudHome puede crear uno ahora: guarda una foto del proyecto tal como está, solo en este equipo (no se sube a ningún sitio), y deja fuera lo que parezca llevar claves. No cambia ninguno de tus archivos.`);
  const acts = el('div', 'idea-acts');
  const go = el('button', 'idea-go git-go', 'Crear git aquí');
  go.type = 'button';
  const later = el('button', 'idea-ghost', 'Ahora no');
  later.type = 'button';
  later.title = 'Vuelve a salir pasada una semana';
  const never = el('button', 'idea-ghost', 'No avisar aquí');
  never.type = 'button';
  go.addEventListener('click', () => { answer(view, 'crear').catch(() => {}); });
  later.addEventListener('click', () => { answer(view, 'luego').catch(() => {}); });
  never.addEventListener('click', () => { answer(view, 'nunca').catch(() => {}); });
  acts.append(go, later, never);
  box.append(head, why, acts);
  return box;
}

// Una revisión se ha saltado porque el proyecto no tiene git. → 'card' (sale la tarjeta), 'quiet'
// (el usuario ya dijo que no: no se dice nada) o el motivo por el que ahí no se puede crear ('' si
// no se sabe): entonces quien llama lo avisa como antes.
export async function offerReviewGit(view) {
  if (!view || view.closing) return 'quiet';
  if (view.reviewGitEl) return 'card';
  let offer;
  try { offer = await api.reviewGitOffer(view.tab.id); } catch { offer = null; }
  if (!offer || !views.has(view.tab.id)) return '';
  if (offer.quiet) return 'quiet';
  if (!offer.show) return offer.reason || '';
  if (!view.reviewGitEl) {
    view.reviewGitEl = buildCard(view);
    view.main.prepend(view.reviewGitEl);
    queueFit();
  }
  return 'card';
}
