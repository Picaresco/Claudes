// ── Asistente para añadir una cuenta de Claude (o volver a entrar en ella) ─────────
// Una ventana con los pasos de izquierda a derecha: correo, ventana privada, código, autorizar y
// listo. El inicio de sesión lo hace Claude Code en la página de Anthropic (profiles.js): ClaudHome
// solo guía. Los pasos 2 a 4 son instrucciones que se recorren a mano; el último llega solo cuando
// Claude Code confirma la sesión. Esc, × o «Cancelar» mientras espera cancelan el intento (el perfil
// se queda «sin terminar de añadir», para volver a probar).
import { $, api, el } from './dom.js';
import { toast } from './state.js';
import { avatarColor, initialOf, planName } from './account-look.js';

const STEPS = ['Correo', 'Ventana privada', 'Código', 'Autorizar', 'Listo'];
const LAST = STEPS.length - 1;

// Lo que dice cada paso. who: el correo (o «la otra cuenta»).
const TEXTS = [
  (s) => ({
    title: s.mode === 'login' ? `Volver a entrar en ${s.email || 'esta cuenta'}` : '¿Con qué cuenta quieres entrar?',
    text: s.mode === 'login'
      ? 'Se abrirá la página de Anthropic en una ventana privada de Edge, con el correo ya escrito. Allí vuelves a entrar y lo autorizas.'
      : 'Escribe el correo de la otra cuenta. Se abrirá la página de Anthropic en una ventana privada de Edge, para que no entre sola la cuenta que ya tienes abierta en el navegador.',
    tip: 'ClaudHome nunca ve ni guarda tu contraseña: entras en la página de Anthropic.',
  }),
  (s) => (s.privateWindow === false ? {
    title: 'Busca la página de Anthropic en tu navegador',
    text: 'Se ha abierto en tu navegador de siempre (en este equipo no está Edge para abrirla en una ventana privada). Comprueba el correo y pulsa «Continue with email» (o «Continuar con el correo»).',
    tip: 'Si tu navegador ya tiene abierta otra cuenta de Claude, podría entrar esa sin preguntar: copia la dirección de esa página en una ventana privada del navegador y sigue allí.',
  } : {
    title: 'Busca la ventana que pone InPrivate',
    text: 'En esa ventana, comprueba el correo y pulsa «Continue with email» (o «Continuar con el correo»). Te llegará un correo de Claude.',
    tip: '¿No la ves? Puede estar detrás de las demás: pulsa Alt+Tab. No uses tu Edge normal: ahí ya está abierta otra cuenta.',
  }),
  (s) => (s.privateWindow === false ? {
    title: 'Escribe el código del correo',
    text: 'Abre el correo de Claude: su enlace te enseña un código de 6 cifras. Escríbelo en la página de Anthropic, en el campo del código.',
    tip: 'Copia las cifras y vuelve a la página donde estabas entrando.',
  } : {
    title: 'Escribe el código del correo',
    text: 'Abre el correo de Claude: su enlace te enseña un código de 6 cifras. Escríbelo en la ventana InPrivate, en el campo del código.',
    tip: 'El enlace se abre en tu Edge normal y te enseña el código: es lo esperado. Copia las cifras y vuelve a la ventana InPrivate.',
  }),
  (s) => ({
    title: 'Comprueba la cuenta y autoriza',
    text: `Abajo debe poner «Sesión iniciada como ${s.email || '…'}». Si es la cuenta buena, pulsa «Autorizar». ClaudHome lo verá solo y pasará al último paso.`,
    tip: 'Si después sale un código largo, cópialo en la ventana negra de Claude Code y pulsa Intro.',
  }),
  (s) => ({
    title: s.mode === 'login' ? 'Sesión iniciada' : 'Cuenta añadida',
    text: 'Ya puedes trabajar con ella. Tus conversaciones, habilidades, plugins y servidores MCP son los mismos con todas las cuentas.',
    tip: '',
  }),
];

// mode 'add' | 'login' · id: el perfil (al volver a entrar o tras crearlo) · key: el intento en marcha
// · phase 'form' | 'waiting' | 'done' | 'error' · until: cuándo se cancela solo · account: la añadida.
let st = null;
let ticker = null;
const cancelled = new Set(); // intentos cancelados al cerrar: al acabar se dice qué pasó de verdad
// Como EMAIL de profiles.js: lo que no lo cumpla no se rellena en la página.
const EMAIL = /^[\w.+'-]+@[\w-]+(\.[\w-]+)+$/;
let onUse = null;
let returnFocus = null;

const dlg = () => $('#dlg-account');
const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);
const announce = (text) => { $('#wz-live').textContent = text; };
const shownEmail = () => (st && (st.account && st.account.email)) || (st && st.email) || '';

function buildSteps() {
  const list = $('#wz-steps');
  list.replaceChildren();
  STEPS.forEach((label, i) => {
    const li = el('li', 'wz-step');
    const b = el('button', 'wz-dot');
    b.type = 'button';
    b.dataset.step = String(i);
    b.append(el('span', 'wz-num', String(i + 1)), el('span', 'wz-label', label));
    b.addEventListener('click', () => { if (canVisit(i)) show(i); });
    li.append(b);
    list.append(li);
  });
}

// Mientras espera, se pueden repasar los pasos 2 a 4 (son instrucciones); el correo y «Listo», no.
const canVisit = (i) => st && st.phase === 'waiting' && i >= 1 && i < LAST;

function show(step) {
  st.step = step;
  render();
}

function render() {
  if (!st) return;
  const { step, phase } = st;
  const box = dlg();
  box.dataset.step = String(step);
  box.dataset.phase = phase;
  $('#wz-title').textContent = st.mode === 'login' ? 'Volver a entrar en una cuenta de Claude' : 'Añadir otra cuenta de Claude';
  // Los círculos: hechos (✓), el de ahora y los que faltan; la línea se llena hasta el de ahora.
  for (const b of box.querySelectorAll('.wz-dot')) {
    const i = Number(b.dataset.step);
    const done = i < step || (phase === 'done' && i === LAST);
    b.classList.toggle('done', done);
    b.classList.toggle('now', i === step);
    b.querySelector('.wz-num').textContent = done ? '✓' : String(i + 1);
    if (i === step) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
    b.disabled = !canVisit(i);
    b.setAttribute('aria-label', `Paso ${i + 1} de ${STEPS.length}: ${STEPS[i]}${done ? ' (hecho)' : ''}`);
  }
  $('#wz-steps').style.setProperty('--fill', String(step / LAST));
  // El texto del paso, o el error.
  const t = phase === 'error'
    ? { title: st.mode === 'login' ? 'No se ha iniciado sesión' : 'No se ha añadido la cuenta', text: st.reason || 'No se ha podido terminar.', tip: '' }
    : { ...TEXTS[step](st), ...(phase === 'done' && st.note ? { tip: st.note } : {}) };
  $('#wz-count').textContent = `PASO ${step + 1} DE ${STEPS.length}`;
  $('#wz-h2').textContent = t.title;
  $('#wz-p').textContent = t.text;
  $('#wz-tip').hidden = !t.tip;
  $('#wz-tip-text').textContent = t.tip;
  // A la izquierda: el correo (paso 1), el dibujo de la página (2 a 4, y el error) o la cuenta (listo).
  $('#wz-mail').hidden = !(step === 0 && phase === 'form');
  $('#wz-browser').hidden = phase === 'done' || (step === 0 && phase === 'form');
  $('#wz-done').hidden = phase !== 'done';
  $('#wz-email').readOnly = st.mode === 'login';
  $('#wz-private-badge').hidden = st.privateWindow === false;
  for (const hl of box.querySelectorAll('[data-hl]')) hl.classList.toggle('on', phase === 'waiting' && Number(hl.dataset.hl) === step);
  const who = shownEmail() || 'tu correo';
  $('#wz-draw-email').textContent = who;
  $('#wz-draw-who').textContent = who;
  if (phase === 'done') {
    const acc = st.account || {};
    const avatar = $('#wz-done-avatar');
    avatar.textContent = initialOf(acc.email);
    avatar.style.background = avatarColor(st.index || 0);
    $('#wz-done-email').textContent = acc.email || '';
    $('#wz-done-plan').textContent = planName(acc) || '';
    $('#wz-done-plan').hidden = !planName(acc);
  }
  // Los botones.
  const back = $('#wz-back');
  const next = $('#wz-next');
  next.hidden = false;
  next.disabled = false;
  if (phase === 'form') { back.textContent = 'Cancelar'; next.textContent = 'Abrir la página de Anthropic'; }
  else if (phase === 'waiting') {
    back.textContent = step <= 1 ? 'Cancelar' : '‹ Atrás';
    if (step < LAST - 1) next.textContent = 'Ya lo he hecho';
    else { next.textContent = 'Esperando la autorización…'; next.disabled = true; }
  } else if (phase === 'done') {
    back.textContent = 'Cerrar';
    next.textContent = 'Usar esta cuenta';
    next.hidden = Boolean(st.account && st.account.active);
  } else { back.textContent = 'Cerrar'; next.textContent = 'Volver a intentarlo'; }
  tick();
}

// «Claude Code espera tu autorización · se cancela en 14:21» (sin anunciarlo cada segundo).
function tick() {
  const wait = $('#wz-wait');
  wait.hidden = !st || st.phase !== 'waiting';
  if (wait.hidden) return;
  if (!st.until) { $('#wz-wait-text').textContent = 'Abriendo la página de Anthropic…'; return; }
  const left = Math.max(0, Math.round((st.until - Date.now()) / 1000));
  $('#wz-wait-text').textContent = `Claude Code espera tu autorización · se cancela en ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}

// Abre la página de Anthropic (Claude Code) y espera a que se entre o a que se cancele.
function badEmail(text) {
  $('#wz-email-hint').textContent = text;
  $('#wz-email-hint').classList.add('wz-bad');
  $('#wz-email').setAttribute('aria-invalid', 'true');
  $('#wz-email').focus();
}

async function start() {
  if (!st || st.phase === 'waiting' || st.checking) return;
  if (st.mode === 'add' && !st.id && st.phase === 'form') {
    const typed = $('#wz-email').value.trim();
    // Opcional, pero si se escribe tiene que ser un correo (si no, la página no lo rellenaría).
    if (typed && !EMAIL.test(typed)) { badEmail('Ese correo no parece completo: revísalo o déjalo en blanco.'); return; }
    // Una cuenta que ya está no se añade otra vez: con la sesión iniciada se usa su tarjeta; con la
    // sesión cerrada, se vuelve a entrar en ella (no sale otra tarjeta con el mismo correo).
    if (typed) {
      const mine = st;
      mine.checking = true;
      let all = [];
      try { all = await api.profilesList(); } catch { /* lo comprueba también profiles.js al entrar */ }
      mine.checking = false;
      if (st !== mine) return;
      const matching = (list) => list.filter((a) => a.email && a.email.toLowerCase() === typed.toLowerCase());
      let same = matching(all);
      let ready = same.find((a) => a.loggedIn);
      // Antes de decir que ya está, se mira al momento: puede habérsele cerrado la sesión desde que se
      // abrió la app (entonces se vuelve a entrar en su tarjeta).
      if (ready) {
        mine.checking = true;
        try { same = matching(await api.profilesRecheck(ready.id)); } catch { /* se queda lo de antes */ }
        mine.checking = false;
        if (st !== mine) return;
        ready = same.find((a) => a.loggedIn);
      }
      if (ready) {
        badEmail(`Esa cuenta ya está en ClaudHome${ready.principal ? ' (es la principal)' : ''}: púlsala en la lista de cuentas para usarla.`);
        return;
      }
      const closed = same.find((a) => !a.principal);
      if (closed) Object.assign(st, { mode: 'login', id: closed.id });
    }
    st.email = typed;
  }
  const key = newKey();
  Object.assign(st, { key, phase: 'waiting', until: null, reason: null, step: 1 });
  render();
  announce('Se está abriendo la página de Anthropic en una ventana privada.');
  $('#wz-next').focus();
  let result;
  try {
    // Tras un alta que creó el perfil y no entró, se vuelve a intentar en ese perfil.
    result = st.id ? await api.profilesLogin(st.id, key, st.email) : await api.profilesAdd(st.email, key);
  } catch (err) {
    result = { ok: false, reason: `No se ha podido iniciar sesión (${err.message}).` };
  }
  if (!st || st.key !== key) {
    // Cerrado mientras esperaba: si se había autorizado justo antes, la cuenta se ha quedado.
    if (cancelled.delete(key)) toast(result.ok ? `Se había autorizado antes de cancelar: ${result.email || 'la cuenta'} se ha añadido.` : 'Inicio de sesión cancelado.', 8000);
    return;
  }
  if (result.id) st.id = result.id;
  if (result.cancelled) { finish(); return; }
  if (result.ok) {
    const all = result.accounts || await api.profilesList();
    const index = all.findIndex((a) => a.id === st.id);
    Object.assign(st, { phase: 'done', step: LAST, account: all[index] || { email: result.email }, index: Math.max(0, index), note: result.reason || null });
    render();
    announce(`${st.mode === 'login' ? 'Sesión iniciada' : 'Cuenta añadida'}: ${shownEmail()}.`);
    $('#wz-next').hidden ? $('#wz-back').focus() : $('#wz-next').focus();
    return;
  }
  Object.assign(st, { phase: 'error', reason: result.reason || 'No se ha podido terminar.' });
  render();
  announce(`No se ha podido terminar: ${st.reason}`);
  $('#wz-next').focus();
}

function onNext() {
  if (!st) return;
  if (st.phase === 'form' || st.phase === 'error') { start(); return; }
  if (st.phase === 'waiting' && st.step < LAST - 1) { show(st.step + 1); return; }
  if (st.phase === 'done' && st.account) {
    const acc = st.account;
    finish();
    if (onUse) onUse(acc);
  }
}

function onBack() {
  if (!st) return;
  if (st.phase === 'waiting' && st.step > 1) { show(st.step - 1); return; }
  finish();
}

// Cierra el asistente; si esperaba, cancela el intento (Claude Code cierra su ventana).
function finish() {
  if (!st) return;
  const { phase, key } = st;
  st = null;
  clearInterval(ticker);
  ticker = null;
  if (phase === 'waiting' && key) {
    cancelled.add(key); // el aviso, cuando se sepa cómo ha acabado (start)
    api.profilesCancelLogin(key).catch(() => {});
  }
  if (dlg().open) dlg().close();
  const back = returnFocus && returnFocus.isConnected ? returnFocus : $('#sb-plan');
  if (back && !back.hidden) back.focus();
}

// mode 'add' (Añadir otra cuenta) o 'login' (una cuenta con la sesión cerrada: acc).
export function openAccountWizard({ mode = 'add', acc = null } = {}) {
  if (st) return;
  returnFocus = document.activeElement;
  st = { mode, id: mode === 'login' && acc ? acc.id : null, email: (acc && acc.email) || '', key: null, phase: 'form', step: 0, until: null, account: null, privateWindow: null };
  $('#wz-email').value = st.email;
  $('#wz-email-hint').textContent = 'Opcional: lo rellena en la página de Anthropic.';
  $('#wz-email-hint').classList.remove('wz-bad');
  $('#wz-email').removeAttribute('aria-invalid');
  render();
  announce('');
  dlg().showModal();
  ticker = setInterval(tick, 1000);
  (mode === 'login' ? $('#wz-next') : $('#wz-email')).focus();
}

export const accountWizardOpen = () => Boolean(st);

// use(acc): ponerla en uso, como al pulsar su tarjeta (accounts.js).
export function wireAccountWizard({ use }) {
  onUse = use;
  buildSteps();
  $('#wz-next').addEventListener('click', onNext);
  $('#wz-back').addEventListener('click', onBack);
  $('#wz-close').addEventListener('click', finish);
  $('#wz-email').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); onNext(); } });
  $('#wz-email').addEventListener('input', () => {
    $('#wz-email-hint').textContent = 'Opcional: lo rellena en la página de Anthropic.';
    $('#wz-email-hint').classList.remove('wz-bad');
    $('#wz-email').removeAttribute('aria-invalid');
  });
  // Esc: lo mismo que cerrar (y, si espera, cancela).
  dlg().addEventListener('cancel', (e) => { e.preventDefault(); finish(); });
  api.onProfilesLoginStarted((info) => {
    if (!st || !info || info.attempt !== st.key) return;
    if (info.id) st.id = info.id;
    st.until = Number(info.until) || null;
    st.privateWindow = info.privateWindow !== false;
    render();
    announce(st.privateWindow ? 'Se ha abierto la página de Anthropic en una ventana privada de Edge.' : 'Se ha abierto la página de Anthropic en tu navegador.');
  });
}
