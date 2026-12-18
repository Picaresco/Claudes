// El git local de SuperPowers y de «Codex asesora» (git-init.js lo crea): crearlo para una pestaña
// («Crear git aquí»), saber si se puede crear en una carpeta y avisar cuando Claude cambia un archivo de
// una carpeta que quedó fuera de su foto por su nombre (dist, build…). Lo crea main.js.
// @ts-check
const fs = require('fs');
const path = require('path');
const gitInit = require('./git-init');
const { isGitRepo } = require('./review');

/**
 * @param {object} o
 * @param {Pick<InstanceType<typeof import('./tabs').Tabs>, 'get'>} o.tabs
 * @param {Pick<ReturnType<typeof import('./codex-state').createCodexState>, 'usable'>} o.codexState
 * @param {() => Pick<ReturnType<typeof import('./review').createReview>, 'enabled'> | null} [o.review] el revisor (se crea después)
 * @param {(text: string) => void} [o.log]
 * @param {(channel: string, ...args: any[]) => void} [o.send] a la interfaz
 * @param {(tabId: string) => string} [o.label] el nombre de la pestaña, para el registro
 * @param {Pick<typeof gitInit, 'ensureRepo' | 'describeLeft' | 'outsidePhoto' | 'unsuitable' | 'networkDrives'> & { isGitRepo: (folder: string) => boolean }} [o.git]
 *   git-init.js y la comprobación de repositorio (para las pruebas)
 */
function createGitHere({ tabs, codexState, review = () => null, log = () => {}, send = () => {}, label = (id) => id, git = { ...gitInit, isGitRepo } }) {
  // SuperPowers con Codex: git local con una foto de partida si la carpeta no tiene, para que Codex
  // pueda revisar. Devuelve { state, reason, excluded y unchecked (cuántos), left (la frase de las
  // carpetas que se quedan fuera por su nombre, o ''), repo }.
  // who: quién lo pide, para el registro ('SuperPowers' o 'Codex asesora').
  async function powerGit(folder, who = 'SuperPowers') {
    const made = await git.ensureRepo(folder, { log, label: who });
    if (made.state === 'skipped' || made.state === 'failed') log(`git local de ${who} en ${folder}: no se crea (${made.reason})`);
    return { state: made.state, reason: made.reason || '', excluded: (made.excluded || []).length, unchecked: (made.unchecked || []).length, left: git.describeLeft(made.left), repo: git.isGitRepo(folder) };
  }

  // Claude ha cambiado un archivo: si está en una carpeta que quedó fuera de la foto del git local por
  // su nombre, Codex no revisará ese cambio. Se dice una vez por pestaña y carpeta, y solo si a esa
  // pestaña la revisa Codex. → la promesa de la comprobación (para las pruebas), o undefined.
  function tellLeftOut(tabId, file, cwd) {
    const tab = tabs.get(tabId);
    const reviewer = review();
    if (!tab || typeof file !== 'string' || !codexState.usable() || !(tab.superpowers || (reviewer && reviewer.enabled))) return undefined;
    return git.outsidePhoto(path.resolve(cwd || tab.folder || '', file)).then((out) => {
      if (!out) return;
      const told = tab.leftTold || (tab.leftTold = new Set());
      if (told.has(out.folder)) return;
      told.add(out.folder);
      log(`${label(tabId)}: Claude ha cambiado un archivo de «${out.folder}», que quedó fuera del git local por su nombre: Codex no lo revisará`);
      send('git:left', tabId, { folder: out.folder });
    }).catch(() => { /* sin saberlo, no se dice nada */ });
  }

  // ¿Por qué no se debe crear git en esa carpeta? (null si se puede.) Lo mismo que mirará git-init.js al
  // crearlo, sin tocar nada: para ofrecer «Crear git aquí» solo donde va a poder hacerse.
  async function gitUnsuitable(folder) {
    const full = path.resolve(folder);
    let real;
    try { real = fs.realpathSync.native(full); } catch { return 'no se puede leer la carpeta'; }
    const why = git.unsuitable(real) || git.unsuitable(full);
    if (why) return why;
    const drive = path.parse(full).root.slice(0, 2).toUpperCase();
    return /^[A-Z]:$/.test(drive) && (await git.networkDrives()).includes(drive) ? 'es una unidad de red' : null;
  }

  // «Crear git aquí» (ventanita de SuperPowers): para una pestaña que se abrió con SuperPowers ya
  // encendido en una carpeta sin git. La interfaz solo lo ofrece con Claude parado: con Claude
  // trabajando, la foto de partida se llevaría cambios a medias que Codex ya no vería.
  async function gitHere(tabId) {
    const tab = tabs.get(String(tabId));
    if (!tab || !tab.superpowers || !tab.folder) return { state: 'failed', reason: 'la pestaña no tiene SuperPowers encendido' };
    if (!codexState.usable()) return { state: 'failed', reason: 'Codex no está disponible con tu cuenta de ChatGPT' };
    return powerGit(tab.folder);
  }

  return { powerGit, tellLeftOut, gitUnsuitable, gitHere };
}

module.exports = { createGitHere };
