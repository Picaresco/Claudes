// ── «Optimiza» con mejora comprobada ─────────────────────────────
// El botón solo aparece cuando ClaudHome ya tiene una mejora preparada, probada y medida para el
// proyecto de la pestaña (src/main/optimize-hint.js). En la interfaz:
//   - la tarjeta del permiso, encima de la terminal (como la de las ideas), la primera vez que
//     Haiku propone una mejora para el proyecto: «Sí, en este proyecto», «Ahora no», «Nunca aquí»;
//   - mientras se prepara, «Preparando una mejora» en la barra de la pestaña, con × para parar;
//   - con la mejora lista, el botón «Optimiza» («mejora lista»): al pulsarlo, lo ganado antes y
//     después, y «Aplicar», «Descartar» o «Ahora no»;
//   - el interruptor «Mejoras en segundo plano» de la rueda, para el proyecto de la pestaña.
import { $, api, el } from './dom.js';
import { BUSY } from './model.js';
import { renderToolbar } from './render.js';
import { S, views, toast, optimizeHints } from './state.js';
import { queueFit, focusTerminal } from './views.js';

const WAND = '<svg aria-hidden="true" width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2 14 10.5 5.5"/><path d="m9.5 4.5 2 2"/><path d="M12.5 1.5v2.5M11.25 2.75h2.5"/><path d="M14 6.5v1.8M13.1 7.4h1.8"/><path d="M5.5 1.8v1.6M4.7 2.6h1.6"/></svg>';
const nf = (n, digits = 0) => Number(n).toLocaleString('es-ES', { maximumFractionDigits: digits });
const amount = (v, unit) => `${nf(v, Math.abs(v) < 10 ? 2 : Math.abs(v) < 100 ? 1 : 0)} ${unit}`;
const pct = (g) => `${nf(Math.abs(g) * 100)} %`;

// ── La tarjeta del permiso ──
function removeCard(view) {
  if (!view || !view.optimizeEl) return;
  view.optimizeEl.remove();
  view.optimizeEl = null;
  queueFit();
}

async function answer(view, choice) {
  removeCard(view);
  const hint = await api.optimizeConsent(view.tab.id, choice);
  setOptimizeHint(view.tab.id, hint);
  if (choice === 'si') toast(`De acuerdo: ClaudHome prepara la mejora de «${view.tab.name}» en segundo plano. Solo te avisará si mejora de verdad.`, 9000);
  else if (choice === 'nunca') toast(`No se prepararán mejoras de «${view.tab.name}». Puedes cambiarlo en Opciones › Mejoras en segundo plano.`, 9000);
  focusTerminal();
}

function buildCard(view, ask) {
  const box = el('section', 'idea-card opt-card');
  box.setAttribute('role', 'region');
  box.setAttribute('aria-label', 'Posible mejora del proyecto');
  const head = el('div', 'idea-head');
  const icon = el('span', 'idea-spark opt-icon');
  icon.innerHTML = WAND;
  const titles = el('div', 'idea-titles');
  titles.append(el('div', 'idea-kicker opt-kicker', `Optimiza · posible mejora de ${ask.tipo === 'estructura' ? 'estructura' : 'rendimiento'}`), el('div', 'idea-title', ask.reason || 'Hay algo que se podría mejorar'));
  head.append(icon, titles);
  const why = el('p', 'idea-why', '¿Dejas que ClaudHome la prepare en segundo plano? Trabaja en una copia aparte: tu carpeta no se edita hasta que tú la apliques. La copia no está aislada: las pruebas del proyecto y las órdenes de medida se ejecutan con tus permisos. Gasta de tu plan de Claude (y del de ChatGPT si Codex la revisa). Solo te avisará si de verdad va más rápido o queda más claro, sin empeorar lo que se mide.');
  const acts = el('div', 'idea-acts');
  const yes = el('button', 'idea-go opt-go');
  yes.type = 'button';
  yes.append('Sí, en este proyecto');
  const later = el('button', 'idea-ghost', 'Ahora no');
  later.type = 'button';
  const never = el('button', 'idea-ghost', 'Nunca aquí');
  never.type = 'button';
  yes.addEventListener('click', () => { answer(view, 'si').catch(() => {}); });
  later.addEventListener('click', () => { answer(view, 'ahora-no').catch(() => {}); });
  never.addEventListener('click', () => { answer(view, 'nunca').catch(() => {}); });
  acts.append(yes, later, never);
  box.append(head, why, acts);
  return box;
}

// La tarjeta, si hay que preguntar y Claude no está trabajando (si lo está, espera a que termine).
export function showOptimizeCard(view) {
  if (!view) return;
  const hint = optimizeHints.get(view.tab.id);
  const ask = hint && hint.ask;
  if (!ask || !view.started || view.closing || BUSY.includes(view.status)) { if (!ask) removeCard(view); return; }
  if (view.optimizeEl && view.optimizeEl.dataset.reason === ask.reason) return;
  removeCard(view);
  view.optimizeEl = buildCard(view, ask);
  view.optimizeEl.dataset.reason = ask.reason;
  view.main.prepend(view.optimizeEl);
  queueFit();
}

// ── La mejora lista ──
// Lo ganado, en texto para el diálogo.
export function offerText(offer) {
  const parts = [];
  if (offer.resumen) parts.push(offer.resumen);
  const perf = (offer.rows || []).map((r) => `• ${r.operacion}: ${amount(r.antes, r.unidad)} → ${amount(r.despues, r.unidad)} (${pct(r.ganancia)} ${r.ganancia >= 0 ? 'mejor' : 'peor'})`);
  if (perf.length) parts.push(`Rendimiento, medido por ClaudHome alternando las dos versiones:\n${perf.join('\n')}`);
  const est = offer.estructura ? offer.estructura.rows.filter((r) => r.antes !== r.despues).map((r) => `• ${r.nombre}: ${nf(r.antes)} → ${nf(r.despues)}`) : [];
  if (est.length) parts.push(`Estructura del código (medidor de ClaudHome, nota ${offer.estructura.nota.antes} → ${offer.estructura.nota.despues} de 100):\n${est.join('\n')}`);
  const tests = offer.tests;
  if (tests && tests.despues && Number.isFinite(tests.despues.pass)) parts.push(`Pruebas: ${nf(tests.despues.pass)} pasan con la mejora${tests.antes && Number.isFinite(tests.antes.pass) ? ` (${nf(tests.antes.pass)} antes)` : ''}.`);
  else parts.push('Pruebas: en verde antes y después.');
  if (offer.review && offer.review.who) parts.push(`Revisada por ${offer.review.who}: ${offer.review.reason || 'no cambia lo que hace el proyecto'}.`);
  parts.push('«Aplicar» la une a tu rama sin tocar nada más (se puede deshacer con git). Antes comprueba que no haya cambios sin confirmar ni Claude trabajando.');
  return parts.join('\n\n');
}

export async function showOffer() {
  const view = views.get(S.activeId);
  const hint = view ? optimizeHints.get(view.tab.id) : null;
  if (!view || !hint || !hint.ready || !hint.offer) return;
  // El último botón es el de Esc: «Ahora no», que no hace nada.
  const choice = await api.choose({ message: `Mejora lista para «${view.tab.name}»: ${hint.offer.reason}`, detail: offerText(hint.offer), buttons: ['Aplicar', 'Descartar', 'Ahora no'] });
  if (choice === 0) {
    const result = await api.optimizeApply(view.tab.id, hint.offer.id);
    if (result && result.ok) toast(`Mejora aplicada en «${view.tab.name}»: ${result.offer ? result.offer.reason : 'hecho'}.`, 10000);
    else toast((result && result.reason) || 'No se ha podido aplicar la mejora.', 10000);
    setOptimizeHint(view.tab.id, await api.optimizeHint(view.tab.id));
  } else if (choice === 1) {
    setOptimizeHint(view.tab.id, await api.optimizeDiscard(view.tab.id));
    toast('Mejora descartada. No se propondrá otra hasta dentro de unos días.');
  }
  focusTerminal();
}

export async function stopPreparing() {
  const view = views.get(S.activeId);
  if (!view) return;
  setOptimizeHint(view.tab.id, await api.optimizeStop(view.tab.id));
  toast('Preparación parada.');
}

// El interruptor de la rueda: el permiso del proyecto de la pestaña activa.
export async function toggleAllowed() {
  const view = views.get(S.activeId);
  if (!view || !view.tab.cwd) return;
  const hint = optimizeHints.get(view.tab.id) || {};
  setOptimizeHint(view.tab.id, await api.optimizeAllow(view.tab.id, hint.allowed !== 'si'));
}

// Lo que dice el proceso principal del proyecto de una pestaña.
export function setOptimizeHint(tabId, hint) {
  if (!hint || typeof hint !== 'object') return;
  optimizeHints.set(tabId, hint);
  if (tabId === S.activeId) renderToolbar();
  const view = views.get(tabId);
  if (!view) return;
  showOptimizeCard(view);
  if (hint.first && hint.ready && hint.offer) {
    toast(`Mejora lista para «${view.tab.name}»: ${hint.offer.reason}. Pulsa «Optimiza» para ver lo ganado y aplicarla.`, 12000);
  }
}

// La parte de la barra de la pestaña y de la rueda que depende de «Optimiza» (render.js).
export function paintOptimize(tab) {
  const hint = (tab && optimizeHints.get(tab.id)) || {};
  const ready = Boolean(hint.ready && hint.offer);
  const button = $('#btn-optimize');
  button.hidden = !ready;
  button.dataset.ready = String(ready);
  $('#opt-badge').hidden = !ready;
  button.title = ready ? `Mejora lista: ${hint.offer.reason}. Pulsa para ver lo ganado y aplicarla.` : '';
  $('#opt-prep').hidden = !hint.preparing;
  const allow = $('#optimize-allow-btn');
  allow.hidden = !(tab && tab.cwd);
  allow.setAttribute('aria-checked', String(hint.allowed === 'si'));
}
