// Buena práctica para cualquier proyecto: no repetir a ciegas lo que falla.
//
// Si la misma orden de Bash o PowerShell (literal, en la misma carpeta y del mismo agente) falla
// tres veces seguidas en un turno, sin un cambio de código entre medias, ClaudHome se lo dice a
// Claude junto al tercer error (additionalContext del aviso PostToolUseFailure): que pare,
// plantee qué puede estar fallando y pruebe algo distinto, pida una segunda opinión o se lo
// cuente al usuario. Una vez por orden y turno.
// - Un cambio de código entre un intento y otro es depurar, no repetir: vuelve a contar.
// - Si la orden sale bien, también. Las interrumpidas por el usuario no cuentan.
const { redact } = require('./netlog');

const LIMIT = 3;
const SHELLS = new Set(['Bash', 'PowerShell']);
const clip = (text, max) => {
  const t = String(text || '').replace(/[`\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

function createLoops({ tabs, log = () => {} }) {
  const name = (tabId) => (tabs.label ? tabs.label(tabId) : tabId);
  function ready(tab) {
    if (!tab.loopCounts) { tab.loopCounts = new Map(); tab.loopTold = new Set(); tab.loopSeen = new Set(); }
  }
  function turnStarted(tabId) {
    const tab = tabs.ensure(tabId);
    tab.loopCounts = new Map(); // orden → fallos seguidos
    tab.loopTold = new Set(); // órdenes ya avisadas en este turno
    tab.loopSeen = new Set(); // avisos ya contados (el mismo puede llegar dos veces)
    tab.loopAnswer = null;
  }
  const keyOf = ({ toolName, command, cwd, agentId }) => `${agentId || ''}|${toolName}|${cwd || ''}|${String(command).trim()}`;

  // Un cambio de código: lo que falle después es otro intento, no una repetición.
  function edited(tabId) {
    const tab = tabs.get(tabId);
    if (tab && tab.loopCounts) tab.loopCounts.clear();
  }

  // Tras una orden. ev: { toolName, toolUseId, command, cwd, agentId, failed, interrupted }.
  // true si es el tercer fallo seguido y hay que decírselo (answer()).
  function used(tabId, ev) {
    if (!ev || !SHELLS.has(ev.toolName) || typeof ev.command !== 'string' || !ev.command.trim() || ev.interrupted) return false;
    const tab = tabs.ensure(tabId);
    ready(tab);
    if (ev.toolUseId) {
      if (tab.loopSeen.has(ev.toolUseId)) return false;
      tab.loopSeen.add(ev.toolUseId);
      if (tab.loopSeen.size > 300) tab.loopSeen.delete(tab.loopSeen.values().next().value);
    }
    const key = keyOf(ev);
    if (!ev.failed) { tab.loopCounts.delete(key); return false; }
    const count = (tab.loopCounts.get(key) || 0) + 1;
    tab.loopCounts.set(key, count);
    if (tab.loopCounts.size > 200) tab.loopCounts.delete(tab.loopCounts.keys().next().value);
    if (count < LIMIT || tab.loopTold.has(key)) return false;
    tab.loopTold.add(key);
    tab.loopAnswer = { command: ev.command, count };
    // Al registro, sin claves (la orden entera, tapada antes de recortarla).
    log(`buenas prácticas: ${name(tabId)} ha repetido ${count} veces una orden que falla (${clip(redact(ev.command), 80)}): se le pide parar`);
    return true;
  }

  // La respuesta a ese aviso PostToolUseFailure: lo que se le dice junto al error.
  function answer(tabId) {
    const tab = tabs.get(tabId);
    const told = tab && tab.loopAnswer;
    if (!told) return null;
    tab.loopAnswer = null;
    const text = [
      `ClaudHome · buenas prácticas: la orden \`${clip(told.command, 160)}\` ha fallado ${told.count} veces seguidas en este turno sin ningún cambio de código entre medias.`,
      'Antes de repetirla: escribe en dos o tres líneas qué crees que puede estar fallando, lee el error entero y comprueba la hipótesis más probable con algo distinto (otra orden, otro enfoque).',
      'Si sigue sin salir, pide una segunda opinión a Codex con segunda_opinion (si la tienes) o cuéntale al usuario dónde te has atascado y qué has probado.',
      'Este aviso no se repetirá para esta orden en este turno.',
    ].join(' ');
    return { hookSpecificOutput: { hookEventName: 'PostToolUseFailure', additionalContext: text } };
  }

  return { turnStarted, edited, used, answer };
}

module.exports = { createLoops, LIMIT };
