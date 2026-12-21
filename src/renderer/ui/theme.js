// ── Modo día y modo noche: el botón del sol y la luna ──
// De día, la app y sus terminales pasan a fondo claro con letra oscura (para mucha luz); de noche, el
// de siempre. Cambian al momento. Claude Code elige sus colores al abrir cada sesión (src/main/
// theme.js): las abiertas siguen con los suyos hasta que se vuelven a abrir, y de día se leen gracias
// al contraste mínimo de la terminal (theme-look.js).
import { $, api } from './dom.js';
import { views } from './state.js';
import { lookFor } from './theme-look.js';

let mode = api.startTheme() === 'day' ? 'day' : 'night'; // el puente ya lo ha puesto en <html>

export const termLook = (extra) => lookFor(mode, extra);

function applyTerm(term, extra) {
  if (!term) return;
  const look = lookFor(mode, extra);
  term.options.theme = look.theme;
  term.options.minimumContrastRatio = look.minimumContrastRatio;
}

function paintButton() {
  const btn = $('#btn-theme');
  const day = mode === 'day';
  btn.dataset.mode = mode;
  const label = day ? 'Modo noche: fondo oscuro' : 'Modo día: fondo claro y letra oscura, para cuando hay mucha luz';
  btn.setAttribute('aria-label', label);
  btn.title = label;
}

export const themeMode = () => mode;

// También lo usa Amancio cuando el usuario se lo pide por voz (ui/voice-call.js).
export async function setMode(next) {
  mode = next === 'day' ? 'day' : 'night';
  document.documentElement.dataset.theme = mode;
  for (const view of views.values()) {
    applyTerm(view.term, false);
    if (view.extra) applyTerm(view.extra.term, true);
  }
  paintButton();
  try { await api.themeSet(mode); } catch { /* se queda en esta ventana; al volver a abrir, el guardado */ }
}

export function wireTheme() {
  paintButton();
  $('#btn-theme').addEventListener('click', () => { setMode(mode === 'day' ? 'night' : 'day'); });
}
