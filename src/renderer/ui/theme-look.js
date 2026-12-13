// ── El aspecto de cada terminal en modo día o noche (sin pantalla; ui/theme.js lo aplica) ──
// Se prueba en test/tema.test.js.
import { THEME, THEME_EXTRA, THEME_DAY, THEME_EXTRA_DAY } from './constants.js';

// extra: la terminal de abajo de cada pestaña (un poco más oscura de noche y más gris de día).
// De día, contraste mínimo 7:1: las sesiones que se abrieron de noche siguen con el tema oscuro de
// Claude Code hasta que se vuelven a abrir, y sus grises (2,85:1 sobre blanco) se oscurecen para
// leerse. xterm pide la mitad al texto atenuado, así que ese queda en 3,5:1 (con 4,5 se quedaba en
// 2,25). De noche, los colores tal cual.
export function lookFor(mode, extra) {
  const day = mode === 'day';
  const theme = day ? (extra ? THEME_EXTRA_DAY : THEME_DAY) : (extra ? THEME_EXTRA : THEME);
  return { theme, minimumContrastRatio: day ? 7 : 1 };
}
