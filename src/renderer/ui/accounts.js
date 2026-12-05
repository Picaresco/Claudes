// ── Cuentas de Claude (barra inferior) ───────────────────────────
// Al pulsar «Claude» (el límite semanal) se ven las cuentas en tarjetas: su inicial de color, el plan,
// cuándo se renueva y un anillo con el último uso semanal conocido, que se llena al abrir. La que se
// usa brilla con «En uso»; pulsar otra la pone en uso ahí mismo (con animación) y la lista se cierra
// sola al poco. Cada cuenta es un perfil de Claude Code (src/main/profiles.js); añadir una abre el
// inicio de sesión de Claude Code en la página de Anthropic. Al cambiar, las sesiones paradas se
// reinician con la otra cuenta y siguen su conversación; las que trabajan (o esperan una respuesta
// tuya) cambian al terminar.
import { $, api, el } from './dom.js';
import { isBusy } from './model.js';
import { restartSession } from './sessions.js';
import { views, toast } from './state.js';
import { whenText, renderPlanLimits } from './limits.js';
import { avatarColor, initialOf, usageOf } from './account-look.js';
import { focusTerminal } from './views.js';

const PLANS = { max_20x: 'Max 20x', max_5x: 'Max 5x', max: 'Max', ultra: 'Ultra', pro: 'Pro', team: 'Team', enterprise: 'Enterprise', free: 'Free' };
// El nombre que da Anthropic, si se sabe (planLabel); si no, el del nivel de límites de Claude Code.
const planName = (acc) => acc.planLabel || (acc.plan ? PLANS[acc.plan] || acc.plan.replace(/_/g, ' ') : null);
const RING = 138.23; // la vuelta entera del anillo: 2πr, con r = 22
const PLUS = '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M7 1.5v11M1.5 7h11"/></svg>';
const CROSS = '<svg aria-hidden="true" width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7"/></svg>';
const CHECK = '<svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 6.5l2.5 2.5L10 3.5"/></svg>';
const SHARED = 'Cada cuenta tiene su límite semanal. Al cambiar, las sesiones paradas se reinician con la otra cuenta y siguen la misma conversación; las que trabajan cambian al terminar. Las conversaciones, las habilidades, los plugins, los ajustes y los servidores MCP son los mismos con todas.';

const ringColor = (pct) => (pct >= 90 ? 'var(--alert)' : pct >= 70 ? 'var(--warn)' : 'var(--claude)');

let busy = false; // un inicio de sesión o un cambio en marcha
let closeTimer = null; // tras cambiar de cuenta, la lista se cierra sola

function ring(u) {
  const box = el('span', 'acct-ring');
  box.innerHTML = `<svg aria-hidden="true" width="54" height="54" viewBox="0 0 54 54"><circle class="acct-ring-track" cx="27" cy="27" r="22"/><circle class="acct-ring-fill" cx="27" cy="27" r="22" stroke-dasharray="${RING}" stroke-dashoffset="${RING}" transform="rotate(-90 27 27)"/></svg>`;
  const fill = box.querySelector('.acct-ring-fill');
  fill.style.stroke = ringColor(u.pct || 0);
  box.dataset.offset = String(u.pct === null ? RING : RING * (1 - u.pct / 100));
  const num = el('span', 'acct-ring-num', u.pct === null ? '—' : `${u.pct}%`);
  if (u.label) num.append(el('small', null, u.label));
  box.append(num);
  return box;
}

function card(acc, index) {
  const u = usageOf(acc, whenText);
  const canUse = acc.loggedIn || acc.principal;
  const box = el('div', `acct-card${acc.active ? ' acct-active' : ''}${canUse ? '' : ' acct-off'}`);
  box.dataset.id = acc.id;
  const pick = el('button', 'acct-pick');
  pick.type = 'button';
  pick.setAttribute('aria-current', acc.active ? 'true' : 'false');
  const avatar = el('span', 'acct-avatar', initialOf(acc.email));
  avatar.style.background = avatarColor(index);
  avatar.setAttribute('aria-hidden', 'true');
  const text = el('span', 'acct-text');
  const meta = el('span', 'acct-meta');
  if (planName(acc)) meta.append(el('span', 'acct-plan', planName(acc)));
  meta.append(
    el('span', 'acct-on', 'En uso'),
    el('span', 'acct-go', canUse ? 'Pulsa para usarla →' : 'Pulsa para iniciar sesión →'),
    el('span', 'acct-wait', 'Cambiando…'),
  );
  text.append(
    el('span', 'acct-email', acc.email || (acc.principal ? 'Cuenta principal' : 'Cuenta sin terminar de añadir')),
    meta,
    el('span', 'acct-renew', u.text),
  );
  pick.append(avatar, text, ring(u));
  pick.addEventListener('click', () => {
    if (box.classList.contains('acct-active')) return;
    if (canUse) choose(acc, box); else login(acc);
  });
  box.append(pick);
  if (!acc.principal) {
    const drop = el('button', 'acct-drop');
    drop.type = 'button';
    drop.innerHTML = CROSS;
    drop.title = 'Quitar esta cuenta de ClaudHome';
    drop.setAttribute('aria-label', `Quitar ${acc.email || 'esta cuenta'}`);
    drop.addEventListener('click', () => removeAccount(acc));
    box.append(drop);
  }
  return box;
}

// Una frase bajo las tarjetas (lo que acaba de pasar o lo que hay que hacer), con su entrada animada.
function setNote(text, kind = '') {
  const note = $('#acct-menu .acct-note');
  if (!note) return;
  note.hidden = !text;
  note.textContent = text || '';
  note.dataset.kind = kind;
  note.style.animation = 'none';
  void note.offsetWidth; // vuelve a lanzar la animación de entrada
  note.style.animation = '';
}

function addSection() {
  const wrap = el('div', 'acct-add-wrap');
  const open = el('button', 'acct-add-open');
  open.type = 'button';
  open.innerHTML = PLUS;
  open.append(document.createTextNode('Añadir otra cuenta'));
  const form = el('form', 'acct-add');
  form.hidden = true;
  const row = el('div', 'acct-add-row');
  const input = el('input', 'acct-input');
  input.type = 'email';
  input.placeholder = 'Correo de la otra cuenta (opcional)';
  input.setAttribute('aria-label', 'Correo de la cuenta que quieres añadir');
  const go = el('button', 'acct-btn', 'Continuar');
  go.type = 'submit';
  row.append(input, go);
  form.append(row, el('span', 'acct-add-hint', 'Se abre el inicio de sesión de Claude en la página de Anthropic.'));
  open.addEventListener('click', () => { open.hidden = true; form.hidden = false; input.focus(); });
  form.addEventListener('submit', (e) => { e.preventDefault(); addAccount(input.value); });
  if (busy) { open.disabled = true; input.disabled = true; go.disabled = true; }
  wrap.append(open, form);
  return wrap;
}

function paint(accounts, note = null, { animate = false, kind = '' } = {}) {
  clearTimeout(closeTimer);
  const menu = $('#acct-menu');
  menu.replaceChildren();
  const head = el('div', 'acct-head');
  head.append(el('span', 'acct-title', 'Cuentas de Claude'), el('span', 'acct-esc', 'Esc para cerrar'));
  menu.append(head);
  accounts.forEach((acc, i) => menu.append(card(acc, i)));
  const noteBox = el('div', 'acct-note');
  noteBox.setAttribute('role', 'status');
  menu.append(noteBox, addSection());
  const shared = el('div', 'acct-shared');
  shared.innerHTML = CHECK;
  shared.append(document.createTextNode('Conversaciones, habilidades, MCP y ajustes: los mismos en todas'));
  shared.title = SHARED;
  menu.append(shared);
  setNote(note, kind);
  // Los anillos se llenan al abrir; en los demás repintados, ya llenos.
  const fill = () => {
    for (const r of menu.querySelectorAll('.acct-ring')) r.querySelector('.acct-ring-fill').style.strokeDashoffset = r.dataset.offset;
  };
  if (animate) requestAnimationFrame(() => requestAnimationFrame(fill));
  else fill();
}

async function openMenu() {
  const menu = $('#acct-menu');
  paint(await api.profilesList(), null, { animate: true });
  menu.hidden = false;
  $('#sb-plan').setAttribute('aria-expanded', 'true');
  const first = menu.querySelector('.acct-card:not(.acct-active) .acct-pick, .acct-add-open');
  if (first) first.focus();
}

function closeAccountsMenu() {
  clearTimeout(closeTimer);
  const menu = $('#acct-menu');
  if (menu.hidden) return false;
  menu.hidden = true;
  $('#sb-plan').setAttribute('aria-expanded', 'false');
  return true;
}

// ── Reiniciar las sesiones con la cuenta nueva ──
const pending = new Set();
let timer = null;
function drain() {
  for (const view of [...pending]) {
    if (!views.has(view.tab.id) || !view.started) { pending.delete(view); continue; }
    if (!isBusy(view)) { pending.delete(view); restartSession(view); } // también espera si te necesita
  }
  if (!pending.size && timer) { clearInterval(timer); timer = null; }
}
function restartAll() {
  for (const view of views.values()) {
    if (view.started && !view.closing) pending.add(view);
  }
  drain();
  if (pending.size && !timer) timer = setInterval(drain, 2000);
}

// La tarjeta elegida pasa a «En uso» sin repintar la lista, para que se vea el cambio.
function markActive(id) {
  for (const c of $('#acct-menu').querySelectorAll('.acct-card')) {
    const on = c.dataset.id === id;
    c.classList.toggle('acct-active', on);
    c.classList.remove('acct-switching');
    c.querySelector('.acct-pick').setAttribute('aria-current', on ? 'true' : 'false');
  }
}

async function choose(acc, box) {
  if (busy) return;
  busy = true;
  box.classList.add('acct-switching');
  try {
    const result = await api.profilesUse(acc.id);
    if (!result.ok) { paint(result.accounts || await api.profilesList(), result.reason || 'No se ha podido cambiar de cuenta.'); return; }
    markActive(acc.id);
    restartAll();
    const waiting = pending.size;
    const who = acc.email || 'la cuenta principal';
    const later = waiting === 1 ? 'Una sesión que está trabajando cambia al terminar.' : `${waiting} sesiones que están trabajando cambian al terminar.`;
    setNote(`Ahora trabajas con ${who}. ${waiting ? later : 'Las sesiones se reinician con esta cuenta y siguen su conversación.'}`, 'ok');
    if (waiting) toast(`Cuenta de Claude: ${who}. ${later}`, 10000);
    renderPlanLimits();
    closeTimer = setTimeout(() => { if (closeAccountsMenu()) focusTerminal(); }, 3000);
  } finally {
    box.classList.remove('acct-switching');
    busy = false;
  }
}

async function addAccount(email) {
  if (busy) return;
  busy = true;
  const who = email && email.trim() ? email.trim() : 'la otra cuenta';
  paint(await api.profilesList(), `Se ha abierto la página de Anthropic (en una ventana InPrivate de Edge, si lo tienes): entra con ${who}, comprueba que es esa cuenta y autoriza. La ventana de Claude Code que se abre a la vez se cierra sola al terminar. Cuando acabes, la cuenta aparecerá aquí.`);
  let note = 'No se ha añadido la cuenta.';
  let kind = '';
  try {
    const result = await api.profilesAdd(email || '');
    if (result.ok) kind = 'ok';
    note = result.ok ? (result.reason || `Cuenta añadida: ${result.email}. Pulsa su tarjeta para trabajar con ella.`) : (result.reason || note);
  } finally {
    busy = false;
    paint(await api.profilesList(), note, { animate: true, kind });
  }
}

async function login(acc) {
  if (busy) return;
  busy = true;
  paint(await api.profilesList(), `Se ha abierto la página de Anthropic (en una ventana InPrivate de Edge, si lo tienes): entra${acc.email ? ` con ${acc.email}` : ' con la otra cuenta'}, comprueba que es esa cuenta y autoriza.`);
  let note = 'No se ha iniciado sesión.';
  let kind = '';
  try {
    const result = await api.profilesLogin(acc.id);
    if (result.ok) kind = 'ok';
    note = result.ok ? (result.reason || 'Sesión iniciada.') : (result.reason || note);
  } finally {
    busy = false;
    paint(await api.profilesList(), note, { animate: true, kind });
  }
}

async function removeAccount(acc) {
  if (busy) return;
  const ok = await api.confirm({
    message: `¿Quitar ${acc.email || 'esta cuenta'} de ClaudHome?`,
    detail: 'Se cierra su sesión de Claude Code en este equipo. Las conversaciones, las habilidades y los ajustes se quedan: son los de la cuenta principal.',
    confirmLabel: 'Quitar',
  });
  if (!ok) return;
  busy = true;
  let note = 'No se ha podido quitar.';
  try {
    const result = await api.profilesRemove(acc.id);
    note = result.ok ? 'Cuenta quitada.' : (result.reason || note);
  } finally {
    busy = false;
    paint(await api.profilesList(), note);
  }
}

export function wireAccounts() {
  const button = $('#sb-plan');
  const toggle = () => { if (!closeAccountsMenu()) openMenu(); else focusTerminal(); };
  button.addEventListener('click', toggle);
  button.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
  // Se cierra al pulsar fuera o con Esc (y la terminal recupera el foco).
  document.addEventListener('mousedown', (e) => { if (!e.target.closest('.acct-wrap') && !busy) closeAccountsMenu(); }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && closeAccountsMenu()) { focusTerminal(); e.preventDefault(); e.stopPropagation(); }
  }, true);
  api.onProfilesUpdate(() => { if (!$('#acct-menu').hidden && !busy) api.profilesList().then((list) => paint(list)); });
}
