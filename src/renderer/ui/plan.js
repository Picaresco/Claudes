// ── Plan de la tarea, al pie del panel «Actividad» ───────────────
// Los pasos que Claude apunta en su lista de tareas (src/main/plan.js), con su estado:
// Terminado, Trabajando o Pendiente. Ocupa el cuarto de abajo de la columna; el paso en curso
// siempre a la vista. Con todo terminado se pliega a su cabecera (pulsándola se despliega).
// Cada encargo tiene su plan, numerado desde 1; lo que quedó sin terminar en los anteriores sale
// al pie, en «Pendiente de antes». «Ver detalle» abre la ficha con todo lo de cada punto (plan-sheet.js).
import { api, $, el } from './dom.js';
import { openPlanSheet, closePlanSheet, planSheetTab, wirePlanSheet } from './plan-sheet.js';
import { planMoved } from './plan-sheet-data.js';

const plans = new Map(); // id de pestaña → { steps, done, total } o null
const asked = new Set(); // pestañas cuyo plan ya se ha pedido al proceso principal
const folded = new Map(); // id de pestaña → plegado a mano (si no, plegado solo al terminar)
let shown = null; // la pestaña cuyo plan se ve
let onChange = () => {};

const LABEL = { done: 'Terminado', work: 'Trabajando', todo: 'Pendiente' };
const CHECK = '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.2"/><path d="M5.3 8.2l1.9 1.9 3.6-3.8"/></svg>';
// Hasta que se abre la ficha por primera vez, un aro señala su botón.
const SEEN = 'planDetailSeen';
const wasSeen = () => { try { return localStorage.getItem(SEEN) === '1'; } catch { return true; } };
const finished = (plan) => Boolean(plan && plan.total && plan.done === plan.total);

function step(s, n) {
  const li = el('li', 'plan-step');
  li.dataset.s = s.status;
  const dot = el('span', 'plan-dot');
  if (s.status === 'done') dot.innerHTML = CHECK;
  const text = el('span', 'plan-text', s.text);
  text.title = s.text;
  li.append(el('span', 'plan-n', String(n + 1)), dot, text, el('span', 'plan-st', LABEL[s.status] || LABEL.todo));
  return li;
}

// Lo que quedó sin terminar en planes anteriores (plan.parked): al pie, sin número y fuera de la
// cuenta. Con el plan plegado solo se ve su título (styles.css, .has-old).
function parkedRows(list) {
  if (!list.length) return [];
  const head = el('li', 'plan-old-head', `Pendiente de antes · ${list.length}`);
  head.title = 'Pasos que quedaron sin terminar en planes anteriores. No cuentan en este plan; si Claude los retoma, vuelven a él.';
  return [head, ...list.map((s) => {
    const li = el('li', 'plan-step plan-old');
    li.dataset.s = 'todo';
    const text = el('span', 'plan-text', s.text);
    text.title = s.text;
    // El que Claude dejó «en curso» se quedó a medias; los demás, sin empezar.
    li.append(el('span', 'plan-n'), el('span', 'plan-dot'), text, ...(s.status === 'work' ? [el('span', 'plan-st', 'A medias')] : []));
    return li;
  })];
}

// La cabecera, a la medida del panel (que puede ser estrecho: 240 px): si la cuenta no cabe entera,
// «Ver detalle» se queda con su icono; si aun así no cabe, se quita la palabra «Terminado» (sigue
// en verde y con la barra llena). Se mide, en vez de fijar un ancho: depende de las cifras.
function fitHead() {
  const top = $('#act-plan .plan-top');
  const count = $('#plan-count');
  top.classList.remove('tight', 'tighter');
  if (!top.offsetParent) return; // no se ve: se medirá cuando se vea (wirePlan)
  const cut = () => count.scrollWidth > count.clientWidth;
  if (cut()) top.classList.add('tight');
  if (cut()) top.classList.add('tighter');
}

// Pinta el plan de la pestaña (o lo esconde si no tiene).
export function renderPlan(tabId) {
  const box = $('#act-plan');
  if (tabId && !plans.has(tabId) && !asked.has(tabId)) {
    asked.add(tabId);
    api.planGet(tabId).then((plan) => {
      if (plans.has(tabId)) return; // ya llegó uno más nuevo
      plans.set(tabId, plan || null);
      if (tabId === shown) renderPlan(tabId);
    }).catch(() => { /* llegará con el próximo cambio */ });
  }
  const plan = tabId ? plans.get(tabId) : null;
  const changedTab = shown !== tabId;
  shown = tabId;
  if (planSheetTab() && planSheetTab() !== tabId) closePlanSheet({ now: true }); // se ve otra pestaña
  box.hidden = !plan;
  if (!plan) return;
  const done = finished(plan);
  const fold = folded.has(tabId) ? folded.get(tabId) : done;
  box.classList.toggle('folded', fold);
  box.classList.toggle('finished', done);
  $('#plan-head').setAttribute('aria-expanded', String(!fold));
  $('#plan-head').title = fold ? 'Ver los pasos del plan' : 'Plegar el plan';
  // Sin plan en curso (total 0) el panel sigue por lo que quedó pendiente de antes: sin cuenta, sin
  // barra y sin «Ver detalle», que ahí no tienen nada que enseñar (styles.css, .empty).
  const none = !plan.total;
  box.classList.toggle('empty', none);
  // Corto, para que quepa al lado de «Ver detalle» (fitHead); entero, al pasar el ratón.
  $('#plan-count').replaceChildren(...(done ? [el('span', 'plan-word', 'Terminado · ')] : []), none ? 'nada en curso' : `${plan.done} de ${plan.total}`);
  $('#plan-count').title = none ? 'No hay ningún plan en curso' : `${plan.done} de ${plan.total} terminados`;
  $('#plan-fill').style.width = none ? '0%' : `${Math.round((plan.done / plan.total) * 100)}%`;
  const list = $('#plan-list');
  const parked = Array.isArray(plan.parked) ? plan.parked : [];
  box.classList.toggle('has-old', parked.length > 0);
  list.replaceChildren(...plan.steps.map(step), ...parkedRows(parked));
  // El paso en curso, a la vista (sin mover nada más que la lista del plan).
  const row = (status) => list.querySelector(`.plan-step:not(.plan-old)[data-s="${status}"]`);
  const work = row('work') || (changedTab ? null : row('todo'));
  if (work && !fold) {
    const top = work.offsetTop - list.offsetTop;
    if (top < list.scrollTop || top + work.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = Math.max(0, top - list.clientHeight / 2 + work.offsetHeight / 2);
    }
  }
  fitHead();
}

function setPlan(tabId, plan) {
  const before = plans.get(tabId);
  // Hay algo que enseñar si hay plan o, sin él, algo pendiente de antes.
  const any = plan && Array.isArray(plan.steps) && (plan.steps.length > 0 || (Array.isArray(plan.parked) && plan.parked.length > 0));
  plans.set(tabId, any ? plan : null);
  // Al empezar o terminar un plan (o quedarse sin él), vuelve a lo de siempre: desplegado mientras
  // se trabaja, plegado al terminar. Lo que se plegó a mano no pasa de un plan al siguiente.
  if (planMoved(before, plans.get(tabId))) folded.delete(tabId);
  if (!(any && plan.steps.length) && planSheetTab() === tabId) closePlanSheet({ now: true }); // ya no hay plan
  onChange(tabId);
}

export function forgetPlan(tabId) {
  if (planSheetTab() === tabId) closePlanSheet({ now: true });
  plans.delete(tabId);
  asked.delete(tabId);
  folded.delete(tabId);
}

// changed(tabId): repintar si es la pestaña que se ve (activity.js).
export function wirePlan(changed) {
  onChange = changed;
  api.onPlan(setPlan);
  wirePlanSheet();
  // Al cambiar el ancho de la columna (su borde, la ventana) o al volver a verse, la cabecera se ajusta.
  new ResizeObserver(() => fitHead()).observe($('#act-plan'));
  const more = $('#plan-more');
  more.classList.toggle('hint', !wasSeen());
  more.addEventListener('click', (e) => {
    more.classList.remove('hint');
    try { localStorage.setItem(SEEN, '1'); } catch { /* el aro volverá a salir */ }
    const tabId = shown;
    openPlanSheet(tabId, { keyboard: e.detail === 0, visible: () => shown === tabId });
  });
  $('#plan-head').addEventListener('click', () => {
    if (!shown || !plans.get(shown)) return;
    const now = $('#act-plan').classList.contains('folded');
    folded.set(shown, !now);
    renderPlan(shown);
  });
}
