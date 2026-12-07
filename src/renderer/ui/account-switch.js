// ── Cambiar de cuenta con conversaciones abiertas: la lógica, sin nada de la pantalla ──
// (se prueba en test/cambio-cuenta.test.js; la usan accounts.js, sessions.js, lifecycle.js y render.js)
//
// Claude Code no deja seguir con una cuenta una conversación empezada con otra: al retomarla lo
// pregunta en inglés en la terminal («This session belongs to another account»: salir, cambiar de
// inicio de sesión o copiarla y seguir). ClaudHome lo pregunta antes, una sola vez y en español, al
// cambiar de cuenta:
//   - «Empezar conversaciones nuevas» (lo que se elige con Intro): con la cuenta nueva, esas pestañas
//     empiezan de cero. La pestaña sigue unida a su conversación hasta que escribas: si vuelves a la
//     otra cuenta sin haber escrito, la retoma.
//   - «Seguir con una copia»: se retoman, Claude Code lo pregunta en cada terminal y la pestaña dice
//     que te necesita hasta que contestes. La copia la hace Claude Code, no ClaudHome.
//
// De cada pestaña se guarda (con ella, en este equipo):
//   tab.owner = { session, profile }: la cuenta (perfil de profiles.js) que ha escrito en esa
//     conversación. Vale mientras la pestaña siga en esa conversación.
//   tab.fresh = { session, profile }: con esa cuenta, en vez de retomar esa conversación, empieza otra.
import { STATUS } from './constants.js';

// De qué cuenta es la conversación de una pestaña, o null si no se sabe. Las pestañas de antes de
// apuntarlo: si la sesión está abierta y la ha retomado, la cuenta con la que trabaja.
export function ownerOf(tab, view) {
  if (!tab || !tab.sessionId) return null;
  if (tab.owner && tab.owner.session === tab.sessionId && tab.owner.profile) return tab.owner.profile;
  return view && view.started && view.resumed && view.profile ? view.profile : null;
}

// Lo guardado de una pestaña (tab.owner o tab.fresh), comprobado al cargarlo. → { session, profile } o null.
export function savedMark(raw) {
  const ok = (value, max) => typeof value === 'string' && value.length <= max && /^[\w-]+$/.test(value);
  return raw && typeof raw === 'object' && ok(raw.session, 100) && ok(raw.profile, 40) ? { session: raw.session, profile: raw.profile } : null;
}

// Un mensaje o una respuesta en esa conversación, con esa cuenta. → si ha cambiado lo apuntado.
export function wrote(tab, sessionId, profile) {
  if (!sessionId || !profile) return false;
  if (tab.owner && tab.owner.session === sessionId && tab.owner.profile === profile) return false;
  tab.owner = { session: sessionId, profile };
  return true;
}

// Las pestañas cuya conversación es de otra cuenta que la elegida (target): por ellas se pregunta.
export function crossed(tabs, views, target) {
  return tabs.filter((tab) => {
    const owner = ownerOf(tab, views.get(tab.id));
    return Boolean(owner) && owner !== target;
  });
}

const quoted = (names) => {
  const shown = names.slice(0, 5).map((name) => `«${name}»`);
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(', ')} y ${more} más`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} y ${shown[shown.length - 1]}` : shown.join('');
};

// La pregunta (para api.choose). names: las pestañas afectadas · who: la cuenta a la que se pasa.
// answers[n]: qué es cada botón. El primero es el de Intro; el último, el de Esc.
export function switchQuestion(names, who) {
  const one = names.length === 1;
  return {
    message: `¿Qué hago con ${one ? 'la conversación abierta' : `las ${names.length} conversaciones abiertas`} al pasar a ${who}?`,
    detail: [
      'Claude Code no deja seguir con una cuenta una conversación empezada con otra.',
      `• Empezar conversaciones nuevas: ${one ? 'esa pestaña empieza' : 'esas pestañas empiezan'} de cero con ${who}. La conversación de antes no se borra: si vuelves a la otra cuenta sin haber escrito, ${one ? 'la pestaña la retoma' : 'cada pestaña retoma la suya'}; si ya has escrito, la tienes en /resume.`,
      '• Seguir con una copia: Claude Code te lo pregunta en inglés en cada terminal. Elige «Copy to … and continue» y después «Continue», y sigues donde estabas, en una copia de la conversación.',
      `${one ? 'Pestaña' : 'Pestañas'}: ${quoted(names)}.`,
    ].join('\n\n'),
    buttons: ['Empezar conversaciones nuevas', 'Seguir con una copia', 'Cancelar'],
    answers: ['new', 'copy', 'cancel'],
  };
}

// Lo elegido para una pestaña al pasar a esa cuenta: 'new' deja la marca; 'copy' la quita.
export function decide(tab, choice, target) {
  if (choice === 'new' && tab.sessionId) tab.fresh = { session: tab.sessionId, profile: target };
  else delete tab.fresh;
}

// Con qué cuenta le toca a la pestaña empezar una conversación nueva en vez de retomar la suya (o null).
export const freshFor = (tab) => (tab && tab.fresh && tab.sessionId && tab.fresh.session === tab.sessionId ? tab.fresh.profile || null : null);

// Se pasa de una tarjeta repetida a la otra (la misma cuenta): lo de una es de la otra. → si ha cambiado algo.
export function adopt(tabs, views, from, into) {
  let changed = false;
  for (const tab of tabs) {
    const view = views.get(tab.id);
    if (ownerOf(tab, view) === from) { tab.owner = { session: tab.sessionId, profile: into }; changed = true; }
    if (tab.fresh && tab.fresh.profile === from) { tab.fresh = { session: tab.fresh.session, profile: into }; changed = true; }
  }
  return changed;
}

// ── El aviso de Claude Code en la terminal ──

// Sus dos pantallas, tal como las escribe Claude Code (2.1.339): la que pregunta («This session belongs
// to another account»: Exit Claude Code / Change login / Copy to … and continue) y, si se elige copiar,
// la que lo confirma («Copy this session to …?»: Continue / Go Back). Las dos acaban en «Enter to
// confirm · Esc to …». Si lo cambian, la pestaña dirá lo de antes («Activa, esperando tu mensaje») y el
// aviso seguirá en la terminal: no se rompe nada.
// De cada pantalla, su título y sus opciones, en ese orden.
const SCREENS = [
  [/this session belongs to\s+another account/i, /exit claude code/i, /change login/i],
  [/copy this session to\s+\S+/i, /continue/i, /go back/i],
];
const FOOT = /^enter to confirm\b/i;
const TAIL = 16; // filas con algo, contando desde abajo, en las que se busca el título

// ¿Está el aviso en esas filas de la pantalla? Su título (una terminal estrecha lo parte en dos), debajo
// sus opciones y, en la última fila con algo, su pie: una conversación retomada que cite el aviso tiene
// debajo la caja para escribir, u otra pregunta con otras opciones.
export function promptOn(lines) {
  if (!Array.isArray(lines)) return false;
  const rows = lines.map((line) => String(line || '').trim()).filter(Boolean).slice(-TAIL);
  if (rows.length < 2 || !FOOT.test(rows[rows.length - 1])) return false;
  const text = rows.join(' ');
  return SCREENS.some((parts) => {
    let rest = text;
    for (const part of parts) {
      const found = part.exec(rest);
      if (!found) return false;
      rest = rest.slice(found.index + found[0].length);
    }
    return true;
  });
}

// Mira la pantalla de una sesión recién arrancada, cada vez que se escribe en ella, hasta que se le
// diga que pare (su primer mensaje, o al cerrarse o reiniciarse). Va con lo que escribe la terminal,
// no con temporizadores: con la ventana tapada sigue al día.
// screenOf(id) → filas de la pantalla viva · onWrite(id, fn) → función para dejar de escuchar ·
// changed(id, on): el aviso aparece o desaparece.
export function createPromptWatch({ screenOf, onWrite, changed }) {
  const watching = new Map(); // pestaña → { on, dispose }
  function check(id) {
    const w = watching.get(id);
    if (!w) return;
    const on = promptOn(screenOf(id));
    if (on === w.on) return;
    w.on = on;
    changed(id, on);
  }
  function stop(id) {
    const w = watching.get(id);
    if (!w) return;
    watching.delete(id);
    w.dispose();
    if (w.on) changed(id, false);
  }
  function start(id) {
    stop(id);
    watching.set(id, { on: false, dispose: onWrite(id, () => check(id)) });
    check(id);
  }
  return { start, stop, on: (id) => Boolean(watching.get(id) && watching.get(id).on) };
}

// ── Lo que dice la pestaña ──

const PROMPT_LABEL = 'Te necesita: la conversación es de otra cuenta. Elige en la terminal';
const COPY_LABEL = 'Te necesita: confirma la copia en la terminal';

// El estado de una pestaña para pintarlo (icono, etiqueta, tono). Con el aviso de Claude Code en
// pantalla, la etiqueta dice qué hacer; copyAsked: al cambiar de cuenta se eligió «Seguir con una copia».
export function statusOf(view) {
  const st = STATUS[view ? view.status : 'asleep'] || STATUS.asleep;
  if (!view || view.status !== 'needs' || !view.accountPrompt) return st;
  return { ...st, label: view.copyAsked ? COPY_LABEL : PROMPT_LABEL };
}
