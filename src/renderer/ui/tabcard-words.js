// Lo que dice la tarjeta de la pestaña (tabcard.js) en palabras, sin tocar la página: las cifras en corto y
// lo que ha aportado SuperPowers en el proyecto. Se prueba en test/tarjeta-pestana.test.js.

export const tokens = (n) => (n >= 1e6 ? `${(n / 1e6).toLocaleString('es-ES', { maximumFractionDigits: 1 })} M` : n >= 1000 ? `${Math.round(n / 1000)} mil` : String(n));

const pct = (a, b) => `${b ? Math.round((a / b) * 100) : 0}${String.fromCharCode(0xa0)}%`; // «63 %» sin partirse
export const mins = (m) => (m < 1 ? `${Math.max(1, Math.round(m * 60))} s` : `${String(m).replace('.', ',')} min`);

// SuperPowers en este proyecto (stats: power-stats.js), en frases que caben en una línea de la tarjeta: lo que
// cambia la pasada final, las pruebas en verde y lo que señala Codex. La comparación con las tareas sin
// SuperPowers, solo con al menos 3 de cada lado (con menos no dice nada).
export function powerLines(s) {
  const out = [];
  // «Cambió algo», no «corrigió»: puede ser código, una prueba nueva o un documento. Lo que tocó se apunta
  // desde la auditoría del 2026-12-10 (detail: en cuántas tareas se sabe).
  out.push(`Tras la pasada final cambió algo en ${s.with.fixed} de ${s.with.turns} (${pct(s.with.fixed, s.with.turns)})`);
  if (s.with.detail >= 3) out.push(`De las ${s.with.detail} últimas: código en ${s.with.code}, pruebas en ${s.with.added}`);
  if (s.with.tested) {
    const both = s.without.tested >= 3 && s.with.tested >= 3;
    out.push(`Pruebas en verde al terminar: ${s.with.green} de ${s.with.tested}${both ? ` (sin: ${s.without.green} de ${s.without.tested})` : ''}`);
  }
  if (s.codex) out.push(`Codex señaló ${s.codex === 1 ? 'un posible problema' : `${s.codex} posibles problemas`}`);
  return out;
}
