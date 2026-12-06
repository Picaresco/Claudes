// ── Las animaciones que no paran, a saltos ───────────────────────
// Una animación de CSS que no termina (la rueda de «trabajando», el rayo de SuperPowers, el chip
// «En segundo plano», el cursor del terminal…) obliga a pintar la ventana 60 veces por segundo
// mientras se ve. Medido el 2026-12-06 con la app abierta, por turnos: cada una gasta entre el 16 % y
// el 48 % de un núcleo (interfaz + GPU), y ClaudHome trabajando con SuperPowers, el 46 %. Sin ninguna,
// el 0,7 %. Pasarlas a su propia capa apenas baja (lo caro es presentar 60 fotogramas); avanzarlas
// 8 veces por segundo, sí: la rueda pasa del 24 % al 4 % y el rayo del 26 % al 2 %.
//
// Así que aquí se dejan en pausa y se les mueve el reloj a mano (Web Animations): la animación es la
// misma, con sus fotogramas clave y sus retrasos de styles.css, pero solo se pinta cuando avanza.
// - Solo las de la lista: las que pueden estar horas a la vista. Las cortas (cambiar de pestaña, los
//   vuelos hacia Codex) y las de las ventanas que se abren un rato (el mapa, el asistente de cuentas)
//   siguen fluidas.
// - Cada una sigue desde donde iba al cogerla: el cursor del terminal, que xterm vuelve a empezar con
//   cada tecla, se sigue viendo nada más escribir.
// - Mientras SuperPowers se enciende (data-igniting), lo suyo va fluido esos segundos.
// - Los latidos y brillos lentos avanzan 4 veces por segundo, y el cursor del terminal solo cuando
//   cambia (se enciende o se apaga): cada salto que no cambia nada también costaría un pintado.
// - Con la ventana oculta no se toca nada: en pausa no gastan.
// - Con «reducir animaciones» de Windows, styles.css ya las quita: aquí no llega ninguna.
// Se prueba en test/animaciones.test.js.

export const STEP_MS = 125; // 8 saltos por segundo
export const IDLE_MS = 500; // sin ninguna a la vista, se mira de vez en cuando por si aparece
const NAMES = new Set([
  'spin', 'plan-spin', 'opt-spin', // ruedas de «trabajando»
  'dot-attn', 'act-pulse', // puntos que laten (te necesita, ha terminado, Actividad)
  'bg-orbit', 'bg-col-a', 'bg-col-b', 'bg-beat', // chip «En segundo plano»
  'cx-beat', 'cx-glow', 'cx-left', 'cx-right', 'cx-blink', 'cx-tick', 'cx-check', 'cx-paint', 'cx-stroke', // Codex trabajando
  'sp-zap', 'sp-spin', 'sp-ember-glow', 'sp-rise', // SuperPowers encendido
]);
// Latidos y brillos lentos (más de un segundo por ciclo): con 4 saltos por segundo se ven igual.
const COARSE = new Set(['dot-attn', 'act-pulse', 'cx-glow', 'sp-zap', 'sp-ember-glow']);
// El cursor que parpadea en el terminal (xterm: blink_block_1, blink_underline_1…).
const isBlink = (name) => name.startsWith('blink_');
export const isSlow = (name) => typeof name === 'string' && (NAMES.has(name) || isBlink(name));
// Cada cuánto avanza una animación: el cursor, cada medio ciclo (encendido, apagado).
function stepOf(animation) {
  const name = animation.animationName;
  if (COARSE.has(name)) return STEP_MS * 2;
  if (!isBlink(name)) return STEP_MS;
  let duration = 0;
  try { duration = Number(animation.effect.getComputedTiming().duration) || 0; } catch { /* sin efecto: como las demás */ }
  return duration > STEP_MS * 2 ? duration / 2 : STEP_MS;
}

// animations(): las animaciones vivas del documento · now(): reloj en ms · hidden(): la ventana no
// se ve · exempt(animation): esta va fluida ahora (se suelta si estaba cogida).
export function createSlowMotion({ animations, now, hidden = () => false, exempt = () => false }) {
  const held = new WeakMap(); // animación → { at: hora del reloj al cogerla, from: su tiempo entonces, step, last }

  // Coge las continuas que estén corriendo y lleva cada una a su sitio. → cuántas lleva.
  function tick() {
    if (hidden()) return 0;
    const t = now();
    let count = 0;
    for (const animation of animations()) {
      if (!isSlow(animation.animationName)) continue;
      if (exempt(animation)) {
        if (held.has(animation)) { held.delete(animation); animation.play(); }
        continue;
      }
      let mine = held.get(animation);
      if (!mine) {
        if (animation.playState !== 'running') continue; // sin empezar, terminada o pausada por otro
        animation.pause();
        mine = { at: t, from: Number(animation.currentTime) || 0, step: stepOf(animation), last: null };
        held.set(animation, mine);
      }
      // Su tiempo, a saltos de `step` desde donde iba: solo se toca (y se pinta) cuando cambia.
      const time = mine.from + Math.floor((t - mine.at) / mine.step) * mine.step;
      if (time !== mine.last) { animation.currentTime = time; mine.last = time; }
      count += 1;
    }
    return count;
  }

  return { tick };
}

// En la app: un bucle que da 8 saltos por segundo mientras haya alguna y descansa cuando no.
export function startSlowMotion() {
  const motion = createSlowMotion({
    animations: () => document.getAnimations(),
    now: () => performance.now(),
    hidden: () => document.hidden,
    exempt: (animation) => {
      const target = animation.effect && animation.effect.target;
      return Boolean(target && target.closest && target.closest('[data-igniting]'));
    },
  });
  const loop = () => {
    let count = 0;
    try { count = motion.tick(); } catch { /* una animación que se va a mitad: en el siguiente salto */ }
    setTimeout(loop, count ? STEP_MS : IDLE_MS);
  };
  loop();
}
