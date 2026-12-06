// ── Tu mensaje no espera a una orden larga: Ctrl+B por ti ────────
// Con una orden de Bash o PowerShell en marcha, lo que escribes espera a que termine, salvo que
// pulses Ctrl+B (la pasa a segundo plano y Claude te contesta). La interfaz (ui/auto-background.js)
// ve que has pulsado Intro y que en la pantalla sale «ctrl+b to run in background», y lo pide aquí.
// Aquí llegan los hooks antes que a la interfaz: justo antes de escribir se comprueba que esa misma
// orden sigue en marcha (no una que ya ha terminado ni otra nueva), y se escribe una vez por orden.
// Comprobado con Claude Code 2.1.337: el mensaje llega al hook UserPromptSubmit al pulsar Intro, y
// tras Ctrl+B, el PostToolUse con backgroundTaskId en menos de un segundo.

const SHELLS = new Set(['Bash', 'PowerShell']);
const ENDS = new Set(['Stop', 'StopFailure', 'Interrupt', 'Interrupted', 'SessionEnd']);
const CTRL_B = String.fromCharCode(2);

// write(tabId, datos): escribe en la terminal de la sesión.
function createAutoBackground({ write, log = () => {} }) {
  const running = new Map(); // pestaña → { toolUseId, pushed }: la orden del hilo principal en marcha

  function hook(tabId, ev) {
    if (!ev || ev.fromAgent) return; // las de un agente no se pueden pasar así
    const now = running.get(tabId);
    if (ev.event === 'PreToolUse') {
      // Una orden que ya va en segundo plano (run_in_background) contesta al momento: no hace falta.
      if (SHELLS.has(ev.toolName) && ev.toolUseId && !ev.background) running.set(tabId, { toolUseId: ev.toolUseId, pushed: false });
      else running.delete(tabId); // otra herramienta: la orden de antes ya ha terminado
    } else if (ev.event === 'PostToolUse' || ev.event === 'PostToolUseFailure') {
      if (now && (!ev.toolUseId || now.toolUseId === ev.toolUseId)) running.delete(tabId);
    } else if (ENDS.has(ev.event)) {
      running.delete(tabId);
    }
  }

  // La interfaz lo pide para la orden toolUseId. → true si se ha escrito Ctrl+B.
  function push(tabId, toolUseId) {
    const now = running.get(tabId);
    if (!now || typeof toolUseId !== 'string' || now.toolUseId !== toolUseId || now.pushed) return false;
    now.pushed = true;
    write(tabId, CTRL_B);
    log(tabId);
    return true;
  }

  // La sesión se cierra o arranca otra en la pestaña: lo que hubiera ya no vale.
  const forget = (tabId) => { running.delete(tabId); };

  return { hook, push, forget, running: (tabId) => (running.get(tabId) || {}).toolUseId || null };
}

module.exports = { createAutoBackground, CTRL_B };
