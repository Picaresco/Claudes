// ¿Ha parado el usuario a Claude? Al interrumpirlo con Esc (o al rechazar un permiso), Claude Code no
// manda ningún aviso —tampoco el de que está esperando—, y la pestaña se quedaría en «trabajando».
// Por eso, cuando el usuario pulsa una tecla que puede pararlo, se mira durante unos segundos; si
// no lo ha parado (Esc también cierra menús), no cambia nada. Se nota de dos maneras, comprobadas
// con Claude Code 2.1.332 (no están documentadas):
// - lo apunta al momento en el registro de la conversación;
// - si aún no había empezado a responder, no apunta nada: devuelve el mensaje al cuadro de
//   escribir. Entonces solo cambia el título de la terminal, que gira mientras trabaja y se queda
//   en «✳» al parar. Como también se queda así al terminar o al pedir permiso, tiene que haber
//   cambiado después de la tecla, seguir igual un momento y no haber llegado ningún aviso.
const fs = require('fs');

const TAIL = 256 * 1024; // lo que se lee del final del registro
const MARK = '[Request interrupted by user'; // …] o … for tool use]
const MARGIN = 500; // ms: la anota justo al recibir la tecla
const SETTLE = 1500; // ms: lo que tiene que seguir quieto

async function readTail(file) {
  let handle;
  try {
    handle = await fs.promises.open(file, 'r');
    const { size } = await handle.stat();
    const length = Math.min(size, TAIL);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, size - length);
    return buffer.toString('utf8', 0, bytesRead);
  } catch { return ''; } finally {
    if (handle) await handle.close().catch(() => { /* da igual */ });
  }
}

// ¿Es esta línea la marca, y posterior a `since`?
function isMark(line, since) {
  if (!line.includes(MARK)) return false;
  let entry;
  try { entry = JSON.parse(line); } catch { return false; } // a medias: se verá en la siguiente vuelta
  const content = entry && entry.type === 'user' && entry.message && entry.message.content;
  const first = Array.isArray(content) ? content[0] : null;
  return Boolean(first && first.type === 'text' && String(first.text).startsWith(MARK)) && Date.parse(entry.timestamp) >= since - MARGIN;
}

// Contesta en cuanto found() es cierto o, si no, pasado `wait`.
async function watch(found, { wait = 5000, every = 250 } = {}) {
  for (const end = Date.now() + wait; ;) {
    if (await found()) return true;
    if (Date.now() >= end) return false;
    await new Promise((resolve) => { setTimeout(resolve, every); });
  }
}

// ¿Está la marca, posterior a `since`, en el registro de la conversación?
async function isMarked(file, since) {
  return typeof file === 'string' && Boolean(file) && (await readTail(file)).split('\n').some((line) => isMark(line, since));
}
const wasInterrupted = (file, since, options) => watch(() => isMarked(file, since), options);

// ¿Se ha quedado quieto desde `since` sin decir nada?
const wentQuiet = (tab, since, settle = SETTLE) => Boolean(tab.restingAt) && tab.restingAt >= since
  && Date.now() - tab.restingAt >= settle && !(tab.eventAt >= since);

// Lo que hace falta saber de cada pestaña (tabs.js), con cada aviso de Claude Code: cuándo ha
// llegado, cuántos mensajes lleva (los informes de los agentes también cuentan: Claude se pone a
// trabajar con ellos) y cuál es el registro de su conversación (no el de un agente).
function trackSession(tab, { event, narr }) {
  tab.eventAt = Date.now();
  if (event === 'UserPromptSubmit') tab.turns = (tab.turns || 0) + 1;
  if (narr && narr.transcript && !narr.agentId) tab.transcript = narr.transcript;
}
// Y con cada cambio del título de su terminal: desde cuándo está quieto (null si trabaja).
function trackTitle(tab, resting) {
  tab.restingAt = resting ? Date.now() : null;
}

// check(tabId): el usuario ha pulsado una tecla que puede parar a Claude. Si lo ha parado y no
// hay ya otro mensaje, se llama a stopped(tabId).
function createInterruptWatch({ tabs, stopped, options = {} }) {
  return async function check(tabId) {
    const tab = tabs.get(tabId);
    // Con el hook Interrupt (Claude Code 2.1.335 o posterior) ya llega el aviso: no hace falta mirar.
    if (!tab || tab.interruptHook) return false;
    const { transcript, turns } = tab;
    const since = Date.now();
    if (!(await watch(async () => wentQuiet(tab, since, options.settle) || isMarked(transcript, since), options))) return false;
    if (tabs.get(tabId) !== tab || tab.turns !== turns || tab.transcript !== transcript) return false;
    stopped(tabId);
    return true;
  };
}

module.exports = { wasInterrupted, createInterruptWatch, trackSession, trackTitle };
