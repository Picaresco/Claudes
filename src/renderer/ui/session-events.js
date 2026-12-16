// Lo que pasa en cada sesión: avisos de los hooks de Claude Code y salida del proceso.
import { createPromptWatch } from './account-switch.js';
import { createCodexWait } from './codex-wait.js';
import { AT_WORK } from './constants.js';
import { api } from './dom.js';
import { seen, afterExit } from './lifecycle.js';
import { views, winFocused, visibleIds, isWatched, save, toast } from './state.js';
import { applyPendingModel } from './model.js';
import { renderStatusbar, renderTabs } from './render.js';
import { setStatus } from './status.js';
import { isSandboxMissing, sandboxFix } from './toggles.js';
import { backgroundHook, forgetBackground, screenOf } from './background.js';
import { cronHook } from './crons.js';
import { offerReviewGit } from './review-git.js';

// Las pestañas que esperan a Codex con el turno terminado (codex.js le dice lo que hace Codex).
export const codexWait = createCodexWait({
  after: (ms, fn) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); },
  over: (id) => {
    const view = views.get(id);
    if (!view) return;
    if (view.status === 'consulting') finished(view, false);
    else applyPendingModel(view);
    renderStatusbar(); // al cerrar la app ya no hay que preguntar por ella
  },
});
const CANCEL_MS = 3000; // al parar a Claude, lo que tarda en pararse lo que Codex hacía para él

// La pestaña se ha quedado en reposo sin acabar el turno (has parado a Claude o no la has cerrado).
// Si Codex sigue con algo que le ha pedido Claude, no está libre.
export function settle(view) {
  if (view.status !== 'idle') return;
  if (codexWait.turnOver(view.tab.id)) setStatus(view, 'consulting');
  else applyPendingModel(view);
}

function needsYou(view, body) {
  if (view.closing) return;
  const was = view.status;
  setStatus(view, 'needs');
  if (was !== 'needs' && !isWatched(view)) {
    api.notify({ tabId: view.tab.id, title: `${view.tab.name} te necesita`, body });
  }
}

// El aviso de Claude Code al retomar con una cuenta una conversación de otra («This session belongs
// to another account», account-switch.js): mientras está en la terminal, la pestaña te necesita (sin
// ningún aviso de Claude Code, decía «Activa, esperando tu mensaje»); al contestar, vuelve a esperar.
export const promptWatch = createPromptWatch({
  screenOf,
  onWrite: (id, fn) => {
    const view = views.get(id);
    if (!view || !view.term) return () => {};
    const sub = view.term.onWriteParsed(fn);
    return () => sub.dispose();
  },
  changed: (id, on) => {
    const view = views.get(id);
    if (!view) return;
    view.accountPrompt = on;
    if (on) {
      api.log(`«${view.tab.name}»: Claude Code pregunta qué hacer con la conversación, que es de otra cuenta`);
      needsYou(view, view.copyAsked ? 'Confirma en la terminal la copia de la conversación.' : 'La conversación es de otra cuenta: elige en la terminal qué hacer.');
      return;
    }
    view.copyAsked = false;
    if (view.status === 'needs' && view.started) setStatus(view, 'idle');
  },
});

// Devuelve el aviso de que las pruebas no pasan, si lo hay. Con `hold` no lo muestra: lo
// enseña quien llama, junto a lo suyo (un mensaje posterior lo taparía).
function finished(view, failed, hold = false) {
  if (view.closing) return '';
  const waits = codexWait.turnOver(view.tab.id);
  if (waits && !failed) {
    setStatus(view, 'consulting');
    if (waits === 'answered' && !isWatched(view)) {
      api.notify({ tabId: view.tab.id, title: `${view.tab.name} te ha contestado`, body: 'Claude sigue esperando la respuesta de Codex.' });
    }
    return '';
  }
  // Un cambio de modelo o de esfuerzo que esperaba a que Claude terminase. Tras un error, si Codex
  // sigue con algo de antes, espera a que acabe (applyPendingModel).
  setTimeout(() => applyPendingModel(view), 0);
  const was = view.status;
  if (failed) {
    // Un error (fallo de la API, límite de uso…) queda en ámbar hasta tu siguiente
    // mensaje, aunque estés viendo la pestaña.
    setStatus(view, 'failed');
    if (was !== 'failed' && !isWatched(view)) {
      api.notify({ tabId: view.tab.id, title: `${view.tab.name} se ha detenido`, body: 'Claude no ha podido completar la respuesta por un error.' });
    }
    return '';
  }
  // Si el turno acaba con las pruebas del proyecto sin pasar (testcheck.js), se dice:
  // «ha terminado» no quiere decir que funcionen.
  const failing = view.testsFailing;
  view.testsFailing = null;
  const warn = failing ? `Ojo: «${view.tab.name}» ha terminado, pero sus pruebas no pasan (${failing}). Lee lo que te cuenta Claude antes de darlo por bueno.` : '';
  if (warn && !hold) toast(warn, 12000);
  if (isWatched(view)) { setStatus(view, 'idle'); return warn; }
  setStatus(view, 'done');
  if (was === 'done') return warn;
  api.notify({
    tabId: view.tab.id,
    title: `${view.tab.name} ha terminado`,
    body: failing ? `Claude ha terminado, pero las pruebas del proyecto no pasan (${failing}).` : 'Claude ha terminado y espera tu siguiente mensaje.',
  });
  return warn;
}

// Lo que ya estás viendo deja de marcarse como pendiente.
export function acknowledge() {
  if (!winFocused) return;
  for (const id of visibleIds()) {
    const view = views.get(id);
    if (view && view.status === 'done') setStatus(view, 'idle');
  }
}

export function onHook(tabId, ev) {
  const view = views.get(tabId);
  if (!view || !view.started || !ev) return;
  // El chip «En segundo plano» y el Ctrl+B por ti (background.js). Si cambia lo que sigue en segundo
  // plano, se vuelve a contar lo que hay en marcha (el aviso al cerrar), aunque no cambie el estado.
  if (backgroundHook(tabId, ev)) renderStatusbar();
  // Las tareas programadas y los temporizadores de la sesión: el reloj con número de su pestaña (crons.js).
  if (cronHook(tabId, ev)) renderTabs();
  // Lo que Claude Code deja en segundo plano sin que sea trabajo (su vigilancia de artefactos): no
  // cuenta, y se anota una vez por sesión qué es.
  if (ev.backgroundQuiet && ev.backgroundQuiet.length && !view.quietNoted) {
    view.quietNoted = true;
    api.log(`«${view.tab.name}»: Claude Code vigila en segundo plano (${ev.backgroundQuiet.map((t) => `${t.type || 'sin tipo'}: ${t.label}`).join('; ')}); no cuenta como trabajo en marcha`);
  }
  if (ev.background && !view.keepAwake) {
    view.keepAwake = true; // ha dejado algo en marcha: esta sesión no se duerme
    api.log(`«${view.tab.name}» deja ${ev.toolName || 'una tarea en segundo plano'} en marcha: no se dormirá`);
  }
  if (seen(view, ev)) save(); // la conversación de la pestaña ha cambiado (una nueva, /clear)
  if (view.closing) {
    // Durante el cierre ordenado solo interesa saber si la petición ha entrado
    // y cómo termina Claude de responderla (closing.js).
    view.closing.event(ev);
    return;
  }
  if (codexWait.hook(tabId, ev)) {
    if (view.status !== 'failed') setStatus(view, 'consulting'); // tras darle un permiso al agente
    return;
  }
  switch (ev.event) {
    case 'PreToolUse':
      // Mientras Codex critica el plan, la pestaña lo sigue diciendo.
      if (ev.toolName === 'ExitPlanMode' && view.status === 'planreview') break;
      setStatus(view, 'working');
      break;
    case 'UserPromptSubmit':
      promptWatch.stop(tabId); // ya conversa: el aviso de la cuenta, si lo hubo, ha pasado
      view.testsFailing = null;
      setStatus(view, 'working');
      break;
    case 'PostToolUse':
    case 'PostToolUseFailure':
      setStatus(view, 'working');
      break;
    case 'PermissionRequest':
      needsYou(view, ev.toolName ? `Claude pide permiso para usar ${ev.toolName}.` : 'Claude pide permiso para continuar.');
      break;
    case 'Notification':
      if (['permission_prompt', 'elicitation_dialog', 'agent_needs_input'].includes(ev.notificationType)) {
        needsYou(view, ev.notificationType === 'permission_prompt' ? 'Claude pide permiso para continuar.' : 'Claude necesita tu respuesta.');
      } else if (ev.notificationType === 'idle_prompt' && view.status === 'working') {
        finished(view, false); // lleva un minuto esperando un mensaje: el aviso de que terminó se ha perdido
      }
      break;
    case 'Stop':
      // Si se le retiene por las pruebas o Codex va a revisar lo que ha cambiado, el turno aún no ha terminado.
      view.testsFailing = ev.testsFailing || null; // se dice al terminar del todo (finished)
      if (ev.testsAsk || ev.superAsk || ev.claimAsk) setStatus(view, 'working'); // las pruebas, la pasada de SuperPowers o lo que dice de ellas
      else if (ev.reviewing) setStatus(view, 'reviewing');
      else finished(view, false);
      break;
    case 'StopFailure':
      finished(view, true);
      break;
    case 'Interrupted': // lo has parado tú (lo comprueba src/main/interrupted.js)
      if (!AT_WORK.includes(view.status)) break;
      view.testsFailing = null;
      setStatus(view, 'idle');
      // Lo que Claude esperaba de Codex se para con él; lo que estuviera en segundo plano sigue.
      setTimeout(() => settle(view), CANCEL_MS);
      break;
    default:
      break;
  }
}

// Resultado de la revisión de Codex de una pestaña (review.js).
export function onReviewResult(tabId, r) {
  const view = views.get(tabId);
  if (!view || !r || view.closing) return;
  const name = `«${view.tab.name}»`;
  if (r.state === 'running') { setStatus(view, 'reviewing'); return; }
  // Se le pide a Claude que no deje escrita una clave antes de que revise Codex: sigue trabajando.
  if (r.state === 'secret-ask') { setStatus(view, 'working'); return; }
  if (r.state === 'found') {
    // Claude sigue trabajando con lo que ha encontrado Codex.
    view.testsFailing = null; // se volverá a mirar cuando se pare
    setStatus(view, 'working');
    toast(r.count === 1
      ? `Codex ha encontrado un posible problema en ${name} (${r.seconds} s). Claude lo está revisando.`
      : `Codex ha encontrado ${r.count} posibles problemas en ${name} (${r.seconds} s). Claude los está revisando.`);
    if (r.partial) setTimeout(() => toast(`Ojo: Codex no ha podido leer el proyecto de ${name}, así que su revisión puede estar incompleta.`, 8000), 4200);
    return;
  }
  // El plan y la segunda opinión: Claude sigue trabajando con lo que diga Codex.
  if (r.state === 'plan-running') { setStatus(view, 'planreview'); return; }
  if (r.state === 'opinion-running') { setStatus(view, 'consulting'); return; }
  if (r.state === 'opinion-done') { if (view.status === 'consulting' && !codexWait.waits(tabId)) setStatus(view, 'working'); return; }
  if (r.state === 'plan-done') {
    setStatus(view, 'working');
    toast(`Codex ha revisado el plan de ${name} (${r.seconds} s). Claude lo está ajustando antes de enseñártelo.`);
    return;
  }
  if (r.state === 'plan-error') {
    if (view.status === 'planreview') setStatus(view, 'working');
    toast(r.reason === 'big'
      ? `El plan de ${name} es demasiado grande para enviárselo a Codex: Claude te lo presenta sin su crítica.`
      : `Codex no ha podido revisar el plan de ${name}: Claude te lo presenta sin su crítica.`);
    return;
  }
  if (r.state === 'blocked') {
    // Codex no ha podido leer el proyecto: se dice por qué y cómo arreglarlo.
    // Solo cambia el estado de la operación que ha fallado (una segunda opinión no termina una revisión).
    if (r.op === 'plan' && view.status === 'planreview') setStatus(view, 'working'); // Claude sigue: presenta el plan sin crítica
    const pending = r.op === 'review' && view.status === 'reviewing' ? finished(view, false, true) : ''; // el aviso de pruebas, si lo hay, va delante
    const why = isSandboxMissing()
      ? `su zona protegida de Windows no está configurada. ${sandboxFix()}`
      : 'se le ha denegado el acceso a los archivos. Revisa los permisos de la carpeta del proyecto.';
    toast(`${pending ? `${pending} ` : ''}Codex no ha podido leer el proyecto de ${name}: ${why}`, 15000);
    return;
  }
  if (r.state === 'plan-secret') {
    toast(`${name}: el plan lleva lo que parece una clave o contraseña, así que no se ha enviado a Codex.`);
    return;
  }
  // Si el turno acaba con las pruebas sin pasar, ese aviso va junto a lo que se diga de la
  // revisión: un mensaje detrás de otro lo taparía, y una revisión limpia no lo arregla.
  let warn = ['reviewing', 'planreview', 'consulting'].includes(view.status) ? finished(view, false, true) : '';
  const say = (text) => { toast(warn ? `${warn} ${text}` : text, warn ? 15000 : false); warn = ''; };
  if (r.state === 'secret') {
    const files = (r.files || []).join(', ');
    if (files) say(`${name}: Codex no ha revisado los cambios porque ${files} lleva una clave o contraseña, y no se envía a OpenAI. Pásala a un .env que git no suba.`);
    else say(`${name}: Codex no ha revisado los cambios porque no se ha podido comprobar que no lleven claves (son demasiado grandes o no se pueden leer).`);
    return;
  }
  if (r.state === 'clean' && r.delegated) say(`Codex no ha hecho la revisión de ${name}; la ha${/ y /.test(r.who || ' y ') ? 'n' : ''} hecho ${r.who || 'DeepSeek y GLM'} (el escudo) y no ${/ y /.test(r.who || ' y ') ? 'han' : 'ha'} encontrado problemas (${r.seconds} s).`);
  else if (r.state === 'clean') say(`Codex ha revisado el código de ${name} y no ha encontrado problemas (${r.seconds} s).`);
  else if (r.state === 'error' && r.refused) {
    // Codex no la ha hecho: lo ha bloqueado el filtro de OpenAI o se ha negado (codex-refusal.js).
    say(r.delegated
      ? `Codex no ha hecho la revisión de ${name}, y DeepSeek y GLM tampoco han podido hacerla: esta vez no se ha revisado.`
      : `Codex no ha hecho la revisión de ${name} (se ha negado, o lo ha bloqueado OpenAI): no la des por revisada. Con una clave de OpenRouter, la harían DeepSeek y GLM.`);
  }
  else if (r.state === 'error') {
    const what = r.unclear ? `Codex no ha podido revisar los cambios de ${name}.` : `La revisión de Codex de ${name} ha fallado.`;
    say(`${what} ${r.file ? 'Los detalles están en la carpeta de registros.' : 'Activa la depuración para guardar los detalles la próxima vez.'}`);
  }
  else if (r.state === 'skipped' && r.noGit) {
    // Sin git: en vez de un aviso de pasada, la tarjeta con «Crear git aquí» (ui/review-git.js). Si
    // ahí no se puede crear, se dice por qué, una vez por pestaña; si ya dijo que no, nada.
    // Solo hay un sitio para los avisos: si el turno acaba con las pruebas sin pasar, ese aviso se
    // decide junto con este (uno detrás de otro, el segundo taparía al primero).
    const tests = warn;
    warn = '';
    offerReviewGit(view).then((shown) => {
      if (!views.has(tabId)) return;
      const tell = shown !== 'card' && shown !== 'quiet' && !view.reviewSkipNoted;
      if (tell) view.reviewSkipNoted = true;
      const git = tell ? `${name}: Codex solo revisa proyectos con git, y este no lo tiene${shown ? ` (aquí no se puede crear: ${shown})` : ''}.` : '';
      if (tests || git) toast([tests, git].filter(Boolean).join(' '), tests ? 15000 : 9000);
    }).catch(() => { if (tests) toast(tests, 12000); });
  }
  else if (r.state === 'skipped' && !view.reviewSkipNoted) {
    view.reviewSkipNoted = true; // una vez por pestaña
    say(`${name}: ${r.reason}`);
  }
  if (warn) toast(warn, 12000);
}

export function onPtyExit(id, code) {
  if (id.endsWith(':sh')) {
    const view = views.get(id.slice(0, -3));
    const extra = view && view.extra;
    if (!extra) return;
    extra.started = false;
    extra.exited = true;
    extra.term.write('\r\n\x1b[2m[La terminal se ha cerrado. Pulsa Intro para abrirla de nuevo.]\x1b[0m\r\n');
    return;
  }
  const view = views.get(id);
  if (view) view.started = false;
  promptWatch.stop(id); // con el aviso de la cuenta en pantalla («Exit Claude Code»), deja de marcarse
  if (!view) return;
  view.exited = true;
  codexWait.forget(id);
  forgetBackground(id);
  if (view.closing) view.closing.finish('failed', 'gone'); // ha salido antes de terminar el resumen
  if (view.expectExit) return; // salida pedida por la app al cerrar
  const { failed, text } = afterExit(view, code, Date.now());
  view.resumeFailed = failed; // sigue unida a su conversación: puede ser un fallo pasajero
  setStatus(view, 'exited');
  view.term.write(`\r\n\x1b[2m[${text}]\x1b[0m\r\n`);
}
