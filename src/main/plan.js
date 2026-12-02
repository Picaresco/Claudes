// ── Seguimiento del plan (panel «Actividad») ───────────────────────
// Los pasos que Claude apunta en su lista de tareas, con su estado: terminado, trabajando o
// pendiente. Claude Code trae esa lista apagada con los modelos nuevos; ClaudHome la enciende
// (CLAUDE_CODE_ENABLE_TODO_TOOLS) y le pide que la use en los trabajos de varios pasos (PLAN_NOTE).
//
// Se sigue con los avisos de Claude Code (hooks.js), no leyendo ~/.claude/tasks: así solo
// cuentan las tareas que apunta el hilo principal de esta conversación (no las de un agente
// ni las de otra sesión que comparta la lista). Con TaskCreate llega el número de la tarea en
// la respuesta; TaskUpdate la cambia o la borra; TodoWrite (modelos anteriores) trae la lista
// entera de una vez. Cada cambio puede llegar dos veces (relayed, hooks.js): la segunda lo
// deja igual.
//
// Esa carpeta solo se lee al retomar una conversación que aún no se sigue (savedTasks): la lista
// no se despliega en la conversación (src/plugins/claudhome-plan), así que, si el panel saliera
// vacío, el plan a medias no se vería en ningún sitio.
//
// Lo que pasa en cada punto (ficha «Ver detalle») está en plan-detail.js, y lo que cambia en la
// carpeta, en plan-files.js. Se pide aparte (plan:detail): plan:update sigue siendo corto, y
// plan:changed solo dice qué pestaña ha cambiado. La ficha enseña también los cambios del propio
// plan con el trabajo ya empezado: puntos añadidos, reescritos, reabiertos o quitados.
//
// «Plan actual»: las tareas apuntadas desde el último encargo. Si todas están terminadas y el
// usuario pide otra cosa, la siguiente tarea empieza un plan nuevo; si Claude añade un último
// paso dentro del mismo encargo, sigue siendo el mismo plan.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPlanDetail, STATUS } = require('./plan-detail');
const { createWatches } = require('./plan-files');

const MAX_STEPS = 60;
const MAX_TEXT = 140;

// Lo que ClaudHome le pide a Claude al empezar la sesión (va con el contexto del proyecto).
const PLAN_NOTE = [
  '# Plan de la tarea (ClaudHome)',
  'El usuario sigue tu trabajo en un panel de ClaudHome que enseña tu lista de tareas.',
  'En cualquier trabajo de tres pasos o más, antes de empezar apunta cada paso con TaskCreate (frases cortas, en español, en imperativo) y ve marcándolos con TaskUpdate: in_progress al empezar cada uno y completed en cuanto acabe, no al final. Un solo paso en curso a la vez.',
  'En la descripción de cada tarea (description) escribe tres líneas cortas, cada una con su etiqueta: «Para qué: …», «Qué hace: …» y «Comprobación: …» (cómo se sabrá que está bien). Si hay un riesgo, añade otra: «Ojo: …». Al completarla, añade en el mismo TaskUpdate metadata: {"resultado": "…"}, con una frase sobre lo que ha quedado hecho o lo que has encontrado. El usuario lo lee en la ficha del plan, al lado de los archivos, las pruebas y los tiempos que ve ClaudHome: cuenta solo lo que sepas seguro.',
  'Si presentas un plan en modo planificación y el usuario lo aprueba, convierte sus puntos en tareas de la misma forma antes de empezar.',
  'No la uses para una pregunta ni para un cambio de un solo paso. Si no tienes cargadas TaskCreate y TaskUpdate, búscalas con ToolSearch.',
].join('\n');

const clip = (text) => {
  const one = String(text || '').replace(/\s+/g, ' ').trim();
  return one.length > MAX_TEXT ? `${one.slice(0, MAX_TEXT - 1)}…` : one;
};

// Las tareas que Claude Code tiene guardadas de una conversación: [{ id, subject, status }] y, si
// las tienen, su descripción y su resultado, por orden (cuando se terminan todas, las borra). Su formato no está documentado: lo que no se entienda
// se deja. Con CLAUDE_CODE_TASK_LIST_ID la lista es de varias sesiones, así que no se mira.
async function savedTasks(session, env = process.env) {
  if (typeof session !== 'string' || !/^[\w-]{1,100}$/.test(session) || env.CLAUDE_CODE_TASK_LIST_ID) return [];
  const dir = path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'tasks', session);
  let names;
  try { names = await fs.promises.readdir(dir); } catch { return []; } // no tiene tareas
  const ids = names.filter((name) => /^\d{1,9}\.json$/.test(name)).map((name) => parseInt(name, 10)).sort((a, b) => a - b);
  const tasks = await Promise.all(ids.slice(-MAX_STEPS).map(async (id) => {
    try {
      const { subject, status, description, metadata } = JSON.parse(await fs.promises.readFile(path.join(dir, `${id}.json`), 'utf8'));
      const own = typeof subject === 'string' && Object.hasOwn(STATUS, status) && !(metadata && metadata._internal);
      if (!own) return null;
      const task = { id: String(id), subject, status };
      if (typeof description === 'string' && description) task.description = description.slice(0, 1600);
      if (metadata && typeof metadata.resultado === 'string') task.result = metadata.resultado.slice(0, 500);
      return task;
    } catch { return null; } // a medio escribir o con otro formato
  }));
  return tasks.filter(Boolean);
}

// send(canal, …): a la interfaz · folderOf(pestaña): su carpeta · now y clock: relojes (pruebas) ·
// look: cómo se hace una foto de la carpeta (project-look.js; null: no se mira) · log: el registro.
function createPlanTracker({ send = () => {}, folderOf = () => null, now = Date.now, clock, look, log } = {}) {
  const plans = new Map(); // id de pestaña → estado
  const queued = new Set();
  const watches = createWatches({
    folderOf, log, now,
    changed: (w) => { for (const id of w.users) if ((plans.get(id) || {}).steps?.length) detailChanged(id); },
    ...(look === undefined ? {} : { look }),
    alive: (step) => [...plans.values()].some((st) => st.steps.includes(step)),
    looked: (w, items, edits, lost) => {
      const states = [...w.users].map((id) => plans.get(id)).filter(Boolean);
      details.looked(w, items, edits, lost, states);
      for (const st of states) if (st.steps.length) detailChanged(st.tab);
    },
  });
  const details = createPlanDetail({ now, clock, folderOf, watches });

  // said: el último encargo · request: el que empezó el plan (va en la ficha).
  const state = (tabId) => {
    if (!plans.has(tabId)) plans.set(tabId, { tab: tabId, session: null, steps: [], newTask: false, at: 0, said: '', request: '', ...details.newState() });
    return plans.get(tabId);
  };

  const view = (st) => {
    if (!st || !st.steps.length) return null;
    const steps = st.steps.map(({ id, text, status }) => ({ id, text, status }));
    return {
      steps,
      done: steps.filter((s) => s.status === 'done').length,
      total: steps.length,
      at: st.at,
    };
  };
  const changed = (tabId, st) => {
    st.at = now();
    send('plan:update', tabId, view(st));
    detailChanged(tabId);
  };
  // Una vez por vuelta, aunque cambien varias cosas seguidas.
  function detailChanged(tabId) {
    if (queued.has(tabId)) return;
    queued.add(tabId);
    setImmediate(() => { queued.delete(tabId); send('plan:changed', tabId); });
  }

  const allDone = (st) => st.steps.length > 0 && st.steps.every((s) => s.status === 'done');
  const unfinished = (st) => st.steps.length > 0 && !allDone(st);
  // Un plan nuevo empieza sin lo del anterior.
  const fresh = (st) => { st.steps = []; st.loose = new Map(); st.removed = []; };

  function event(tabId, ev) {
    if (!ev || typeof ev.event !== 'string') return;
    const st = state(tabId);
    const narr = ev.narr || {};
    // Otra conversación en la pestaña (/clear, «Nueva conversación»): su plan empieza de cero.
    if (ev.sessionId && ev.sessionId !== st.session) {
      // Un agente de la conversación anterior que aún trabaja: lo que cambie no es de este plan.
      if (narr.agentId) { watches.event(tabId, ev, null); return; }
      const had = st.steps.length > 0;
      if (st.session) {
        Object.assign(st, { steps: [], newTask: false, said: '', request: '', ...details.newState() });
        watches.release(tabId);
      }
      st.session = ev.sessionId;
      if (had && !st.steps.length) changed(tabId, st);
    }
    // Con un plan, se mira lo que cambia en la carpeta (desde que se apunta el primer punto).
    const planning = !narr.agentId && ev.event === 'PreToolUse' && (ev.toolName === 'TaskCreate' || ev.toolName === 'TodoWrite');
    if (planning || (unfinished(st) && (ev.event === 'UserPromptSubmit' || ev.event === 'PreToolUse'))) watches.open(tabId, planning && !unfinished(st));
    if (details.event(st, tabId, ev) && st.steps.length) detailChanged(tabId);
    // Sin plan (una TaskCreate denegada, o al final no hubo ninguno): no se mira la carpeta.
    const noPlan = ev.event === 'Stop' || (ev.event === 'PostToolUseFailure' && (ev.toolName === 'TaskCreate' || ev.toolName === 'TodoWrite'));
    if (!narr.agentId && !st.steps.length && noPlan) watches.release(tabId);
    if (narr.agentId) return; // las tareas de un agente no son el plan de esta conversación
    if (ev.event === 'UserPromptSubmit') {
      if (ev.agentReport) return; // el informe de un agente no es un encargo nuevo (turns.js)
      st.said = clip(ev.request || ev.prompt);
      // Un encargo nuevo: si el plan anterior ya estaba terminado, lo siguiente es otro plan.
      if (allDone(st)) st.newTask = true;
      return;
    }
    if (ev.event !== 'PostToolUse') return;
    const task = narr.task;
    if (ev.toolName === 'TaskCreate' && task && task.id) {
      if (st.newTask && allDone(st)) fresh(st);
      st.newTask = false;
      // Sin puntos, empieza un plan; salvo si en este mismo encargo se acaba de quitar el último:
      // entonces es el mismo plan, rehecho, y se conserva lo quitado.
      if (!st.steps.length) {
        if (st.request !== st.said || !st.removed.length) fresh(st);
        st.request = st.said;
      }
      if (!st.steps.some((s) => s.id === task.id) && st.steps.length < MAX_STEPS) {
        const step = details.newStep(task.id, clip(task.subject) || `Paso ${task.id}`, { description: task.description, result: task.result });
        step.detail.added = details.begun(st); // con el trabajo ya empezado
        st.steps.push(step);
      }
      changed(tabId, st);
    } else if (ev.toolName === 'TaskUpdate' && task && task.id) {
      const step = st.steps.find((s) => s.id === task.id);
      if (!step) return; // de un plan anterior o de otra sesión
      if (task.status === 'deleted') {
        details.removedStep(st, step);
        st.steps = st.steps.filter((s) => s !== step);
        if (!st.steps.length) watches.release(tabId); // sin plan, no se mira la carpeta
      } else {
        if (STATUS[task.status]) details.setStatus(st, step, STATUS[task.status]);
        if (task.subject) details.retitle(st, step, clip(task.subject));
        details.describe(st, step, task);
      }
      changed(tabId, st);
    } else if (ev.toolName === 'TodoWrite' && narr.input && Array.isArray(narr.input.todos)) {
      // Sin números: un punto es el mismo si conserva su texto (y no hay otro igual).
      if (st.newTask && allDone(st)) fresh(st);
      const before = st.steps;
      const begun = details.begun(st);
      if (!before.length) {
        if (st.request !== st.said || !st.removed.length) fresh(st);
        st.request = st.said;
      }
      const todos = narr.input.todos.slice(0, MAX_STEPS).map((t, n) => ({ text: clip(t.content) || `Paso ${n + 1}`, status: STATUS[t.status] || 'todo' }));
      const only = (list, text) => { const same = list.filter((x) => x.text === text); return same.length === 1 ? same[0] : null; };
      st.steps = todos.map(({ text, status }, n) => {
        const kept = only(todos, text) && only(before, text);
        const step = kept || details.newStep('', text);
        if (!kept) step.detail.added = begun && before.length > 0;
        step.id = `t${n + 1}`;
        details.setStatus(st, step, status);
        return step;
      });
      for (const old of before) if (!st.steps.includes(old)) details.removedStep({ ...st, steps: before }, old);
      st.newTask = false;
      changed(tabId, st);
    }
  }

  // Al retomar una conversación, el plan que tenía (savedTasks). Si ya se seguía (la sesión se
  // reinicia con la app abierta), vale lo que hay.
  function restore(tabId, session, tasks) {
    const st = state(tabId);
    if (!tasks.length || (st.session === session && st.steps.length)) return;
    Object.assign(st, { session, newTask: false, said: '', request: '', ...details.newState() });
    watches.release(tabId); // lo que se mirara antes ya no vale
    st.steps = tasks.map(({ id, subject, status, description, result }) => (
      details.newStep(id, clip(subject) || `Paso ${id}`, { description, result, status: STATUS[status], restored: true })));
    changed(tabId, st);
  }

  // Todo lo de cada punto, para la ficha. at: la hora de estos datos (el tiempo sigue corriendo).
  function detail(tabId) {
    const st = plans.get(tabId);
    if (!st || !st.steps.length) return null;
    watches.refresh(tabId); // por si ha cambiado algo desde la última vez que se miró
    return { request: st.request, at: now(), steps: st.steps.map((step) => details.view(st, step)), ...details.planView(st) };
  }
  // Antes de que empiece una herramienta: espera a haber visto lo que cambió antes (plan-detail.js).
  async function ready(tabId, ev) {
    const st = plans.get(tabId);
    if (st && ev) await details.ready(st, tabId, ev);
  }
  // Capturas de pantalla hechas (capture.js), y el proceso de Claude que se cierra sin avisar.
  function captured(tabId, count) {
    const st = plans.get(tabId);
    if (st && details.captured(st, count)) detailChanged(tabId);
  }
  function exited(tabId) {
    watches.exited(tabId);
    const st = plans.get(tabId);
    if (st && details.stopped(st)) detailChanged(tabId);
  }

  const get = (tabId) => view(plans.get(tabId));
  const forget = (tabId) => { plans.delete(tabId); watches.release(tabId, { closed: true }); };
  return { event, ready, restore, get, detail, captured, exited, forget };
}

module.exports = { createPlanTracker, savedTasks, PLAN_NOTE };
