// ── Cuentas de Claude (barra inferior) ───────────────────────────
// Al pulsar «Claude» (el límite semanal) se ven las cuentas en tarjetas: su inicial de color, el plan,
// cuándo se renueva y un anillo con el último uso semanal conocido, que se llena al abrir. La que se
// usa brilla con «En uso»; pulsar otra la pone en uso ahí mismo (con animación) y la lista se cierra
// sola al poco. Cada cuenta es un perfil de Claude Code (src/main/profiles.js); añadir una (o volver a
// entrar en una con la sesión cerrada) abre el asistente (ui/account-wizard.js). Al cambiar, las sesiones paradas se
// reinician con la otra cuenta; las que trabajan (o esperan una respuesta tuya) cambian al terminar.
// Claude Code no deja seguir con una cuenta una conversación de otra: si alguna pestaña tiene una así
// (lo dice el proceso principal, que mira el dueño que Claude Code apunta en cada conversación), antes
// de cambiar se pregunta una vez si empezar conversaciones nuevas o seguir con una copia
// (ui/account-switch.js).
import { adopt, settle, switchQuestion } from './account-switch.js';
import { $, api, el } from './dom.js';
import { isBusy } from './model.js';
import { restartSession } from './sessions.js';
import { S, views, save, toast } from './state.js';
import { whenText, renderPlanLimits } from './limits.js';
import { avatarColor, initialOf, planName, usageOf } from './account-look.js';
import { focusTerminal } from './views.js';
import { openAccountWizard, wireAccountWizard } from './account-wizard.js';

const RING = 138.23; // la vuelta entera del anillo: 2πr, con r = 22
const PLUS = '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M7 1.5v11M1.5 7h11"/></svg>';
const CROSS = '<svg aria-hidden="true" width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7"/></svg>';
const CHECK = '<svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 6.5l2.5 2.5L10 3.5"/></svg>';
const SHARED = 'Cada cuenta tiene su límite semanal. Al cambiar, las sesiones paradas se reinician con la otra cuenta; las que trabajan cambian al terminar. Una conversación empezada con una cuenta no se sigue con otra: ClaudHome te pregunta si empezar una nueva o seguir con una copia. Las conversaciones guardadas, las habilidades, los plugins, los ajustes y los servidores MCP son los mismos con todas.';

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
  const box = el('div', `acct-card${acc.active ? ' acct-active' : ''}${canUse ? '' : ' acct-off'}${acc.repeated ? ' acct-dup' : ''}`);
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
    if (!canUse) { wizard({ mode: 'login', acc }); return; } // también la que está en uso, si caducó
    if (!box.classList.contains('acct-active')) choose(acc, box);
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
  const open = el('button', 'acct-add-open');
  open.type = 'button';
  open.innerHTML = PLUS;
  open.append(document.createTextNode('Añadir otra cuenta'));
  open.disabled = busy;
  open.addEventListener('click', () => wizard({ mode: 'add' }));
  return open;
}

// El asistente se abre con la lista cerrada (su Esc es del asistente) y le devuelve el foco a «Claude».
function wizard(options) {
  if (busy) return;
  closeAccountsMenu();
  $('#sb-plan').focus();
  openAccountWizard(options);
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
    // También espera si te necesita; parada en el aviso de la cuenta de Claude Code, no: no hace nada.
    if (view.accountPrompt || !isBusy(view)) { pending.delete(view); restartSession(view); }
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

// Pone en uso una cuenta: las sesiones paradas se reinician con ella; las que trabajan, al terminar.
// Si alguna pestaña (abierta o dormida) tiene una conversación que Claude Code no dejará seguir con
// esa cuenta, antes se pregunta qué hacer con ellas (account-switch.js); «Cancelar» no cambia nada.
// same: se pasa a la otra tarjeta de la misma cuenta (una repetida que se quita): lo elegido para una
// vale para la otra. → { ok, note, accounts, cancelled }
async function activate(acc, { same = false } = {}) {
  const who = acc.email || 'la cuenta principal';
  const from = same ? ((await api.profilesList()).find((a) => a.active) || {}).id : null;
  // Si no se puede mirar, no se pregunta ni se toca lo elegido antes: si Claude Code avisa, la pestaña lo dice.
  const sent = S.tabs.filter((tab) => tab.sessionId).map((tab) => ({ id: tab.id, cwd: tab.cwd, sessionId: tab.sessionId }));
  const conv = new Map(sent.map((tab) => [tab.id, tab.sessionId]));
  const standing = await api.profilesCrossing(acc.id, sent).catch(() => ({ ask: [], free: [] }));
  const list = S.tabs.filter((tab) => standing.ask.includes(tab.id));
  let choice = null;
  if (list.length) {
    const { answers, ...question } = switchQuestion(list.map((tab) => tab.name), who);
    choice = answers[await api.choose(question)] || 'cancel';
    if (choice === 'cancel') return { ok: false, cancelled: true, note: 'No se ha cambiado de cuenta.' };
  }
  const result = await api.profilesUse(acc.id);
  if (!result.ok) return { ok: false, note: result.reason || 'No se ha podido cambiar de cuenta.', accounts: result.accounts };
  if (from && from !== acc.id && adopt(S.tabs, from, acc.id)) save();
  // Lo elegido vale también para las pestañas dormidas: lo aplican cuando se abran.
  if (settle(S.tabs, standing, choice, acc.id, conv)) save();
  if (choice) {
    for (const tab of list) {
      const view = views.get(tab.id);
      if (view) view.copyAsked = choice === 'copy';
    }
    api.log(`cambio de cuenta con ${list.length} conversación(es) de otra: ${choice === 'new' ? 'empiezan nuevas' : 'siguen con una copia (lo pregunta Claude Code)'}`);
  }
  restartAll();
  const waiting = pending.size;
  // Las que trabajan (o tienen algo en segundo plano, que no se corta) cambian al terminar.
  const later = waiting === 1 ? 'Una sesión que está trabajando (o con algo en segundo plano) cambia al terminar.' : `${waiting} sesiones que están trabajando (o con algo en segundo plano) cambian al terminar.`;
  renderPlanLimits();
  const one = list.length === 1;
  const how = choice === 'new' ? `${one ? 'La conversación abierta empieza' : 'Las conversaciones abiertas empiezan'} de nuevo con esta cuenta; ${one ? 'la de antes queda guardada' : 'las de antes quedan guardadas'}.`
    : choice === 'copy' ? `Claude Code te lo pregunta en ${one ? 'la terminal' : 'cada terminal'}: elige «Copy to … and continue» y después «Continue».`
      : 'Las sesiones se reinician con esta cuenta y siguen su conversación.';
  const told = [waiting ? later : '', choice || !waiting ? how : ''].filter(Boolean).join(' ');
  return { ok: true, note: `Ahora trabajas con ${who}. ${told}`, toast: waiting || choice === 'copy' ? `Cuenta de Claude: ${who}. ${told}` : null };
}

async function choose(acc, box) {
  if (busy) return;
  busy = true;
  box.classList.add('acct-switching');
  try {
    const result = await activate(acc);
    if (!result.ok) { paint(result.accounts || await api.profilesList(), result.note); return; }
    markActive(acc.id);
    setNote(result.note, 'ok');
    if (result.toast) toast(result.toast, 10000);
    closeTimer = setTimeout(() => { if (closeAccountsMenu()) focusTerminal(); }, 3000);
  } finally {
    box.classList.remove('acct-switching');
    busy = false;
  }
}

// «Usar esta cuenta» al final del asistente.
async function useFromWizard(acc) {
  if (busy) return;
  busy = true;
  try {
    const result = await activate(acc);
    toast(result.ok ? (result.toast || result.note) : result.note, 8000);
  } finally {
    busy = false;
  }
}

const removing = new Set(); // tarjetas que se quitan en cuanto las sesiones las dejen

// Lo que pasa al quitar, en la lista si está abierta o en un aviso.
async function told(note) {
  if (!$('#acct-menu').hidden) paint(await api.profilesList(), note);
  else toast(note, 8000);
}

async function removeAccount(acc) {
  if (busy || removing.has(acc.id)) return;
  const twin = acc.twin === 'principal' ? 'la cuenta principal' : 'la otra tarjeta';
  const ok = await api.confirm({
    message: acc.repeated ? `¿Quitar la tarjeta repetida de ${acc.email}?` : `¿Quitar ${acc.email || 'esta cuenta'} de ClaudHome?`,
    detail: acc.repeated
      ? `Es la misma cuenta que ${twin}, que se queda.${acc.active ? ` Pasas a trabajar con ${twin}, y las sesiones siguen su conversación.` : ''} Las conversaciones, las habilidades y los ajustes son los de la cuenta principal.`
      : 'Se cierra su sesión de Claude Code en este equipo. Las conversaciones, las habilidades y los ajustes se quedan: son los de la cuenta principal.',
    confirmLabel: 'Quitar',
  });
  if (!ok) return;
  removing.add(acc.id);
  try {
    // Una repetida se comprueba al momento: si la otra tarjeta ya no es la misma cuenta (cambió fuera
    // de ClaudHome), no se quita. Y lo de «en uso», de ahora (no de cuando se pintó la tarjeta).
    const fresh = async () => (acc.repeated ? api.profilesRecheck(acc.id) : api.profilesList());
    let all = await fresh();
    let now = all.find((a) => a.id === acc.id);
    if (!now) { await told('Esa cuenta ya no está.'); return; }
    if (acc.repeated && !now.repeated) { await told('Ya no es la misma cuenta que la otra tarjeta: no se ha quitado. Revisa las tarjetas.'); return; }
    if (now.active && !now.repeated) { await told('Es la cuenta que estás usando: cambia antes a otra.'); return; }
    // La que está en uso: antes se pasa a la otra tarjeta (la misma cuenta).
    if (now.active && now.repeated) {
      const other = all.find((a) => a.id === now.twin) || { id: now.twin, email: now.email };
      busy = true;
      let moved;
      try { moved = await activate(other, { same: true }); } finally { busy = false; }
      if (!moved.ok) { await told(moved.note); return; }
    }
    // Ninguna sesión puede seguir con su carpeta cuando se borra: se espera a las que la usan (las que
    // trabajan cambian de cuenta al terminar).
    if (await api.profilesInUse(acc.id)) {
      await told(now.active && now.repeated
        ? `Ahora trabajas con ${twin}. La tarjeta repetida se quita cuando terminen las sesiones que la usan.`
        : 'Se quita cuando terminen las sesiones que la usan.');
      while (await api.profilesInUse(acc.id)) await new Promise((resolve) => { setTimeout(resolve, 2000); });
      // Ha pasado un rato: se vuelve a comprobar que sigue siendo la misma cuenta.
      if (acc.repeated) {
        all = await fresh();
        now = all.find((a) => a.id === acc.id);
        if (!now || !now.repeated) { await told(now ? 'Ya no es la misma cuenta que la otra tarjeta: no se ha quitado. Revisa las tarjetas.' : 'Esa cuenta ya no está.'); return; }
      }
    }
    busy = true;
    let note = 'No se ha podido quitar.';
    try {
      const result = await api.profilesRemove(acc.id);
      note = result.ok ? (acc.repeated ? 'Tarjeta repetida quitada.' : 'Cuenta quitada.') : (result.reason || note);
    } finally {
      busy = false;
    }
    await told(note);
  } finally {
    removing.delete(acc.id);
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
  wireAccountWizard({ use: (acc) => { useFromWizard(acc).catch((err) => api.log(`cuentas: ${err.message}`)); } });
  api.onProfilesUpdate(() => { if (!$('#acct-menu').hidden && !busy) api.profilesList().then((list) => paint(list)); });
}
