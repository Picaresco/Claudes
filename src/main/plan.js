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
// «Plan actual»: las tareas apuntadas desde el último encargo. Cuando el usuario pide otra cosa con
// el turno ya terminado (o con todo hecho), la siguiente tarea empieza un plan nuevo, numerado desde
// 1; si Claude añade un último paso dentro del mismo encargo, o sigue con el plan que tenía (avanza
// uno de sus pasos), es el mismo plan. Lo que quedó sin terminar no se pierde ni pega un plan con
// otro: pasa a «Pendiente de antes» (parked), fuera de la cuenta, y vuelve al plan si Claude lo
// retoma. Claude Code no borra sus tareas guardadas mientras quede una pendiente, así que al retomar
// una conversación hace falta saber cuáles eran del plan: se guardan sus números (planMemory).

const fs = require('fs');
const path = require('path');
const { createPlanDetail, STATUS } = require('./plan-detail');
const { createWatches } = require('./plan-files');
const { configDir } = require('./claude-config');
const { cutLine } = require('./text');

const MAX_STEPS = 200; // pasos de un plan: con más, los nuevos no se apuntan (queda en el registro)
const MAX_SAVED = 60; // tareas guardadas que se leen al retomar sin saber cuáles son del plan
const MAX_PARKED = 200; // pasos pendientes de planes anteriores que se recuerdan (los últimos)
const MAX_MEMORY = 200; // conversaciones de las que se guarda qué tareas son de su plan
const MAX_KEPT = 1000; // números de tarea que se guardan de cada una, como mucho
const MAX_TEXT = 140;
const TASK_ID = /^\d{1,9}$/;
const SESSION = /^[\w-]{1,100}$/;

// Lo que ClaudHome le pide a Claude al empezar la sesión (va con el contexto del proyecto).
const PLAN_NOTE = [
  '# Plan de la tarea (ClaudHome)',
  'El usuario sigue tu trabajo en un panel de ClaudHome que enseña tu lista de tareas.',
  'En cualquier trabajo de tres pasos o más, antes de empezar apunta cada paso con TaskCreate (frases cortas, en español, en imperativo) y ve marcándolos con TaskUpdate: in_progress al empezar cada uno y completed en cuanto acabe, no al final. Un solo paso en curso a la vez.',
  'En la descripción de cada tarea (description) escribe tres líneas cortas, cada una con su etiqueta: «Para qué: …», «Qué hace: …» y «Comprobación: …» (cómo se sabrá que está bien). Si hay un riesgo, añade otra: «Ojo: …». Al completarla, añade en el mismo TaskUpdate metadata: {"resultado": "…"}, con una frase sobre lo que ha quedado hecho o lo que has encontrado. El usuario lo lee en la ficha del plan, al lado de los archivos, las pruebas y los tiempos que ve ClaudHome: cuenta solo lo que sepas seguro.',
  'Si presentas un plan en modo planificación y el usuario lo aprueba, convierte sus puntos en tareas de la misma forma antes de empezar.',
  'No la uses para una pregunta ni para un cambio de un solo paso. Si no tienes cargadas TaskCreate y TaskUpdate, búscalas con ToolSearch.',
].join('\n');

const clip = (text) => cutLine(text, MAX_TEXT);

// Las tareas que Claude Code tiene guardadas de una conversación: [{ id, subject, status }] y, si
// las tienen, su descripción y su resultado, por orden (cuando se terminan todas, las borra). Su formato no está documentado: lo que no se entienda
// se deja. Con CLAUDE_CODE_TASK_LIST_ID la lista es de varias sesiones, así que no se mira.
// Se leen las últimas y, además, las de `keep` (los números que el plan tenía apuntados: known).
async function savedTasks(session, env = process.env, keep = []) {
  if (typeof session !== 'string' || !SESSION.test(session) || env.CLAUDE_CODE_TASK_LIST_ID) return [];
  const dir = path.join(configDir(env), 'tasks', session);
  let names;
  try { names = await fs.promises.readdir(dir); } catch { return []; } // no tiene tareas
  const ids = names.filter((name) => /^\d{1,9}\.json$/.test(name)).map((name) => parseInt(name, 10)).sort((a, b) => a - b);
  const wanted = new Set([...ids.slice(-MAX_SAVED), ...(Array.isArray(keep) ? keep : []).filter((id) => typeof id === 'string' && TASK_ID.test(id)).map(Number)]);
  const tasks = await Promise.all(ids.filter((id) => wanted.has(id)).map(async (id) => {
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

// Qué tareas son del plan de cada conversación y cuáles quedaron pendientes de antes: solo sus
// números, en el estado de la app (store), de las últimas conversaciones. Sin esto, al volver a
// abrir la app no se sabría dónde empieza el plan (ver arriba). top: el número más alto que se ha
// visto en ella; una tarea guardada con un número mayor es posterior, y las demás que no estén
// apuntadas son de planes ya cerrados.
function planMemory(store, { max = MAX_MEMORY } = {}) {
  const KEY = 'planMemory';
  const valid = (session) => typeof session === 'string' && SESSION.test(session) && session !== '__proto__';
  const ids = (list) => (Array.isArray(list) ? list.filter((id) => typeof id === 'string' && TASK_ID.test(id)).slice(-MAX_KEPT) : []);
  const clean = (value) => {
    const v = value && typeof value === 'object' ? value : {};
    const steps = ids(v.steps);
    const parked = ids(v.parked);
    return { steps, parked, top: Math.max(Number.isSafeInteger(v.top) && v.top > 0 ? v.top : 0, ...steps.map(Number), ...parked.map(Number)) };
  };
  const load = () => {
    const all = store.get(KEY, null);
    return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  };
  function get(session) {
    if (!valid(session)) return null;
    const all = load();
    const out = clean(Object.hasOwn(all, session) ? all[session] : null);
    return out.top ? out : null;
  }
  function set(session, value) {
    if (!valid(session)) return;
    const all = { ...load() };
    delete all[session]; // la última que cambia, al final
    const next = clean(value);
    if (next.top) all[session] = next;
    const names = Object.keys(all);
    for (const old of names.slice(0, Math.max(0, names.length - max))) delete all[old];
    store.set(KEY, all);
  }
  return { get, set };
}

// send(canal, …): a la interfaz · folderOf(pestaña): su carpeta · now y clock: relojes (pruebas) ·
// look: cómo se hace una foto de la carpeta (project-look.js; null: no se mira) · log: el registro ·
// memory: dónde se guarda qué tareas son de cada plan (planMemory; null: no se guarda).
function createPlanTracker({ send = () => {}, folderOf = () => null, now = Date.now, clock, look, log, memory = null } = {}) {
  const plans = new Map(); // id de pestaña → estado
  const queued = new Set();
  const holds = (st, step) => st.steps.includes(step) || st.parked.includes(step) || Boolean(st.prev && st.prev.steps.includes(step));
  const watches = createWatches({
    folderOf, log, now,
    changed: (w) => { for (const id of w.users) if ((plans.get(id) || {}).steps?.length) detailChanged(id); },
    ...(look === undefined ? {} : { look }),
    // Los aparcados siguen siendo suyos: lo que cambió una herramienta que aún corría no es «de nadie».
    alive: (step) => [...plans.values()].some((st) => holds(st, step)),
    looked: (w, items, edits, lost) => {
      const states = [...w.users].map((id) => plans.get(id)).filter(Boolean);
      details.looked(w, items, edits, lost, states);
      for (const st of states) if (st.steps.length) detailChanged(st.tab);
    },
  });
  const details = createPlanDetail({ now, clock, folderOf, watches });

  // Lo que no es de ficha (plan-detail.js): steps, el plan · parked, lo pendiente de planes
  // anteriores · newTask, lo siguiente que se apunte empieza otro plan · turn, hay un turno abierto ·
  // said: el último encargo · request: el que empezó el plan (va en la ficha) · since: lo que llevaba
  // trabajado cada punto en curso al llegar ese encargo · top: el número de tarea más alto que se ha
  // visto · carry: números apuntados de esta conversación que aún no se han leído · kept: lo guardado.
  // prev: el plan a medias que se acaba de apartar en este encargo, por si resulta que seguía (rejoin) ·
  // asked y cut: cómo acabó el último turno (preguntando algo, o cortado: Esc, un error, el proceso
  // cerrado) · open: al llegar el encargo, el plan estaba abierto (isOpen) · moved: los pasos de un
  // plan no abierto que Claude ha retomado en este encargo · gen: cuántos planes van (para la interfaz).
  const blank = () => ({ steps: [], parked: [], prev: null, asked: false, cut: false, open: false, moved: [], gen: 0, newTask: false, turn: false, full: false, said: '', request: '', since: null, top: 0, carry: [], kept: '', ...details.newState() });
  const state = (tabId) => {
    if (!plans.has(tabId)) plans.set(tabId, { tab: tabId, session: null, at: 0, ...blank() });
    return plans.get(tabId);
  };

  const brief = ({ id, text, status }) => ({ id, text, status });
  // Sin plan en curso pero con algo pendiente de antes, el panel sigue (total 0): no se pierde de vista.
  const view = (st) => {
    if (!st || (!st.steps.length && !st.parked.length)) return null;
    const steps = st.steps.map(brief);
    return {
      steps,
      done: steps.filter((s) => s.status === 'done').length,
      total: steps.length,
      at: st.at,
      parked: st.parked.map(brief), // fuera de la cuenta
      gen: st.gen, // otro número, otro plan (la interfaz olvida lo que se plegó a mano)
    };
  };
  // Para retomarla otro día: los números de las tareas del plan y de lo pendiente de antes.
  function remember(st) {
    if (!memory || !st.session) return;
    const own = (list) => list.map((s) => s.id).filter((id) => TASK_ID.test(id));
    const steps = own(st.steps);
    const mine = new Set([...steps, ...own(st.parked)]);
    const next = { steps, parked: [...st.carry.filter((id) => !mine.has(id)), ...own(st.parked)], top: st.top };
    const mark = JSON.stringify(next);
    if (mark === st.kept) return;
    // Otra conversación recién llegada a la pestaña, aún sin plan aquí: no se pisa lo guardado de ella.
    if (!st.kept && !st.steps.length && !st.parked.length) return;
    st.kept = mark;
    memory.set(st.session, next);
  }
  const changed = (tabId, st) => {
    st.at = now();
    remember(st);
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
  const fresh = (st) => { st.steps = []; st.loose = new Map(); st.removed = []; st.full = false; st.gen += 1; };
  // ¿Un plan abierto? El que está a medias (lo sin terminar, al final; no un paso suelto con otros
  // terminados detrás) y además quedó así de verdad: Claude acabó preguntando algo, se le cortó, dejó
  // un paso «en curso» o le quedan varios. Un último paso que se deja para otro día no lo es. Se
  // mira al llegar el mensaje (st.open): lo que pase después en una consulta sin tareas no cuenta.
  function isOpen(st) {
    const first = st.steps.findIndex((s) => s.status !== 'done');
    const left = first < 0 ? [] : st.steps.slice(first);
    if (!left.length || left.some((s) => s.status === 'done')) return false;
    return st.asked || st.cut || left.length > 1 || left[0].status === 'work';
  }
  // Otro encargo: el plan empieza de cero. Lo que quedó sin terminar (pendiente o a medias) pasa a
  // «Pendiente de antes» tal como está, con su reloj parado: ni se pierde ni pega un plan con otro.
  // El tiempo desde que llegó el encargo no es de los que estaban «en curso»: se quedan con lo que
  // llevaban entonces (since). Los pasos que Claude ya ha retomado en este encargo (moved) no se
  // quedan atrás: son los primeros del plan nuevo, se apunte antes la tarea nueva o se retomen antes ellos.
  //
  // Puede que no fuera otro encargo, sino una aclaración a mitad de plan a la que Claude contesta
  // apuntando una tarea antes de seguir. Eso solo se sabe después: si el plan estaba abierto, se
  // guarda (prev) hasta el siguiente encargo, y si Claude retoma uno de sus pasos, vuelve entero (rejoin).
  function nextPlan(st) {
    const keep = st.moved.filter((s) => st.steps.includes(s));
    const left = st.steps.filter((s) => s.status !== 'done' && !keep.includes(s));
    const prev = st.open ? { steps: [...st.steps], request: st.request, loose: st.loose, removed: st.removed, gen: st.gen } : null;
    for (const step of left) details.park(step, st.since && st.since.has(step) ? st.since.get(step) : undefined);
    st.since = null;
    fresh(st);
    st.steps = keep;
    st.request = st.said;
    st.parked = [...st.parked, ...left].slice(-MAX_PARKED);
    st.prev = prev;
    st.moved = [];
  }
  // Era el mismo plan: vuelve como estaba (con lo ya terminado y por su orden), y lo que se ha
  // apuntado desde entonces queda al final, como añadido con el plan empezado.
  function rejoin(st) {
    const old = st.prev;
    st.prev = null;
    const back = st.parked.filter((s) => old.steps.includes(s));
    const added = st.steps.filter((s) => !old.steps.includes(s));
    st.parked = st.parked.filter((s) => !old.steps.includes(s));
    st.steps = [...old.steps, ...added];
    st.gen = old.gen;
    st.request = old.request;
    st.loose = new Map([...old.loose, ...st.loose]);
    st.removed = [...old.removed, ...st.removed];
    for (const step of added) step.detail.added = true;
    for (const step of back) details.unpark(st, step, step.status); // el que estaba «en curso» sigue contando
  }
  // Un paso que ya no existe (borrado, o su número lo tiene otra tarea) no está aparte ni vuelve con el plan.
  function gone(st, same) {
    st.parked = st.parked.filter((s) => !same(s));
    if (st.prev) st.prev.steps = st.prev.steps.filter((s) => !same(s));
  }
  // ¿Trabaja Claude en ese paso con este cambio? Sí si lo pone «en curso» (aunque ya lo estuviera:
  // dice que sigue con él) o si le cambia el estado de verdad (lo termina o lo reabre). Repetir que
  // está terminado (p. ej. para corregir su resultado) o cambiarle el título, no. El mismo criterio
  // vale para un paso del plan, para uno aparcado y para uno terminado del plan recién apartado: así
  // da igual en qué orden lleguen ese cambio y la tarea nueva.
  const touches = (step, status) => status === 'work' || (Boolean(status) && status !== step.status);
  // Un cambio en un paso de «Pendiente de antes». Si Claude lo retoma (lo pone en curso o lo
  // termina), vuelve al plan; si es lo primero que hace con un encargo nuevo, el plan empieza con él.
  function parkedChange(st, step, task) {
    const drop = () => { st.parked = st.parked.filter((s) => s !== step); };
    if (task.status === 'deleted') { gone(st, (s) => s === step); return; }
    if (task.subject) step.text = clip(task.subject);
    details.describe(st, step, task);
    const status = STATUS[task.status];
    if (st.prev && st.prev.steps.includes(step) && touches(step, status)) {
      rejoin(st);
      st.newTask = false;
      st.since = null;
      details.setStatus(st, step, status);
      return;
    }
    if (status === 'todo') details.setStatus(st, step, 'todo'); // deja de estar «en curso», pero sigue aparte
    if (status !== 'work' && status !== 'done') return;
    drop();
    if (st.newTask) nextPlan(st);
    st.newTask = false;
    st.since = null;
    if (!st.steps.length) { fresh(st); st.request = st.said; }
    step.detail.added = details.begun(st);
    st.steps.push(step);
    details.unpark(st, step, status);
  }
  // Un cambio en un paso ya terminado del plan que se acaba de apartar (solo está en prev). Borrado,
  // deja de ser suyo; reabierto, es que el plan seguía: vuelve entero. Devuelve si cambia lo que se ve.
  function keptChange(st, step, task) {
    if (task.status === 'deleted') { gone(st, (s) => s === step); return false; }
    if (task.subject) step.text = clip(task.subject);
    details.describe(st, step, task); // lo que se corrija de él (su resultado) vuelve con el plan
    const status = STATUS[task.status];
    if (!touches(step, status)) return false;
    rejoin(st);
    st.newTask = false;
    st.since = null;
    details.setStatus(st, step, status);
    return true;
  }

  function event(tabId, ev) {
    if (!ev || typeof ev.event !== 'string') return;
    const st = state(tabId);
    const narr = ev.narr || {};
    // Otra conversación en la pestaña (/clear, «Nueva conversación»): su plan empieza de cero.
    if (ev.sessionId && ev.sessionId !== st.session) {
      // Un agente de la conversación anterior que aún trabaja: lo que cambie no es de este plan.
      if (narr.agentId) { watches.event(tabId, ev, null); return; }
      const had = Boolean(view(st)); // también si solo se veía lo pendiente de antes
      if (st.session) {
        Object.assign(st, blank());
        watches.release(tabId);
      }
      st.session = ev.sessionId;
      // Una conversación que ya tenía plan apuntado (se retoma dentro de la sesión, sin leer sus
      // tareas): lo que tenía sin cerrar sigue apuntado como pendiente de antes para la próxima vez.
      const saved = memory ? memory.get(st.session) : null;
      if (saved) Object.assign(st, { top: saved.top, carry: [...saved.parked, ...saved.steps] });
      if (had && !view(st)) changed(tabId, st);
    }
    // El número más alto que se ha visto apuntar (también a un agente: comparten la lista, y lo
    // suyo no cambia el plan, así que se guarda aquí).
    if (ev.event === 'PostToolUse' && ev.toolName === 'TaskCreate' && narr.task && TASK_ID.test(narr.task.id) && Number(narr.task.id) > st.top) {
      st.top = Number(narr.task.id);
      if (narr.agentId) remember(st);
    }
    // Lo que lleva trabajado cada punto en curso justo antes de este mensaje (ver nextPlan).
    const worked = ev.event === 'UserPromptSubmit' ? new Map(st.steps.filter((s) => s.status === 'work').map((s) => [s, details.worked(s)])) : null;
    // ¿El mensaje llega con Claude aún trabajando? Lo dice el reparto de avisos (hook-routes.js, midTurn: sabe si algo retiene el
    // turno); si no, lo que se ha visto aquí.
    const mid = typeof ev.midTurn === 'boolean' ? ev.midTurn : st.turn;
    if (!narr.agentId) {
      if (ev.event === 'UserPromptSubmit' && !ev.agentReport) st.turn = true;
      else if (ev.event === 'StopFailure' || ev.event === 'Interrupted') Object.assign(st, { turn: false, asked: false, cut: true });
      else if (ev.event === 'Stop' && !ev.superAsk && !ev.testsAsk && !ev.claimAsk) Object.assign(st, { turn: false, asked: narr.asks === true, cut: false });
    }
    // Con un plan, se mira lo que cambia en la carpeta (desde que se apunta el primer punto).
    const planning = !narr.agentId && ev.event === 'PreToolUse' && (ev.toolName === 'TaskCreate' || ev.toolName === 'TodoWrite');
    if (planning || (unfinished(st) && (ev.event === 'UserPromptSubmit' || ev.event === 'PreToolUse'))) watches.open(tabId, planning && (!unfinished(st) || st.newTask));
    if (details.event(st, tabId, ev) && st.steps.length) detailChanged(tabId);
    // Sin plan (una TaskCreate denegada, o al final no hubo ninguno): no se mira la carpeta.
    const noPlan = ev.event === 'Stop' || (ev.event === 'PostToolUseFailure' && (ev.toolName === 'TaskCreate' || ev.toolName === 'TodoWrite'));
    if (!narr.agentId && !st.steps.length && noPlan) watches.release(tabId);
    if (narr.agentId) return; // las tareas de un agente no son el plan de esta conversación
    if (ev.event === 'UserPromptSubmit') {
      if (ev.agentReport) return; // el informe de un agente no es un encargo nuevo (turns.js)
      st.said = clip(ev.request || ev.prompt);
      // Un encargo nuevo si el plan anterior ya estaba terminado o el turno había acabado: lo
      // siguiente que se apunte es otro plan. Un mensaje a mitad de turno sigue en el mismo.
      if (st.steps.length && (allDone(st) || !mid)) {
        // Cómo estaba el plan al quedar pendiente de sustituir. Si desde el mensaje anterior no se
        // ha tocado (una consulta sin tareas), vale lo que se vio entonces.
        if (!st.newTask || (!mid && st.moved.length)) Object.assign(st, { since: worked, open: isOpen(st) });
        st.newTask = true;
        if (!mid) st.moved = []; // lo retomado en el encargo anterior ya no es de este
      }
      if (!mid) st.prev = null; // otro mensaje con el turno ya cerrado: lo apartado antes ya no vuelve entero
      return;
    }
    if (ev.event !== 'PostToolUse') return;
    const task = narr.task;
    if (ev.toolName === 'TaskCreate' && task && task.id) {
      if (st.newTask) nextPlan(st);
      st.newTask = false;
      st.since = null;
      // Una tarea con el número de un paso aparcado (también el que se acaba de aparcar): Claude
      // Code ha empezado otra lista y aquel ya no existe.
      gone(st, (s) => s.id === task.id);
      st.carry = st.carry.filter((id) => id !== task.id);
      // Sin puntos, empieza un plan; salvo si en este mismo encargo se acaba de quitar el último:
      // entonces es el mismo plan, rehecho, y se conserva lo quitado.
      if (!st.steps.length) {
        if (st.request !== st.said || !st.removed.length) fresh(st);
        st.request = st.said;
      }
      if (!st.steps.some((s) => s.id === task.id)) {
        if (st.steps.length < MAX_STEPS) {
          const step = details.newStep(task.id, clip(task.subject) || `Paso ${task.id}`, { description: task.description, result: task.result });
          step.detail.added = details.begun(st); // con el trabajo ya empezado
          st.steps.push(step);
        } else if (!st.full) {
          st.full = true; // una vez por plan
          if (log) log(`plan: más de ${MAX_STEPS} pasos en un mismo plan; los siguientes no se enseñan en el panel`);
        }
      }
      changed(tabId, st);
    } else if (ev.toolName === 'TaskUpdate' && task && task.id) {
      const step = st.steps.find((s) => s.id === task.id);
      const old = step ? null : st.parked.find((s) => s.id === task.id);
      if (!step && !old) {
        const kept = st.prev ? st.prev.steps.find((s) => s.id === task.id) : null;
        if (!kept || !keptChange(st, kept, task)) return; // de un plan anterior o de otra sesión
      } else if (old) parkedChange(st, old, task);
      else if (task.status === 'deleted') {
        details.removedStep(st, step);
        st.steps = st.steps.filter((s) => s !== step);
        if (!st.steps.length) watches.release(tabId); // sin plan, no se mira la carpeta
      } else {
        const touched = touches(step, STATUS[task.status]);
        if (STATUS[task.status]) details.setStatus(st, step, STATUS[task.status]);
        // Claude trabaja en un paso del plan que tenía (touches). Si el plan estaba abierto, sigue
        // vivo y lo que apunte después es suyo. Si no (un paso que quedó de otro día), aún puede
        // ser otro encargo: se apunta (moved) y, si después llega una tarea nueva, el plan nuevo
        // empieza con él.
        if (touched) {
          if (st.newTask && !st.open) { if (!st.moved.includes(step)) st.moved.push(step); } else Object.assign(st, { newTask: false, since: null });
        }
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
  // Con lo guardado de esa conversación (memory), el plan es el que era: sus tareas por su orden,
  // las apuntadas después, y aparte lo que seguía pendiente de antes. Sin nada guardado no se sabe
  // dónde empieza: la lista entera, como un solo plan (el siguiente encargo ya abre otro).
  function restore(tabId, session, tasks) {
    const st = state(tabId);
    if (!tasks.length || (st.session === session && st.steps.length)) return;
    Object.assign(st, blank(), { session });
    watches.release(tabId); // lo que se mirara antes ya no vale
    const step = ({ id, subject, status, description, result }) => (
      details.newStep(id, clip(subject) || `Paso ${id}`, { description, result, status: STATUS[status], restored: true }));
    const saved = memory ? memory.get(session) : null;
    if (saved) {
      const byId = new Map(tasks.map((task) => [task.id, task]));
      // Las de número mayor que el último visto se apuntaron después; las demás que no estén
      // guardadas son de planes ya cerrados.
      const mine = [...saved.steps.map((id) => byId.get(id)).filter(Boolean), ...tasks.filter((task) => Number(task.id) > saved.top)];
      st.steps = mine.map(step); // todos los que tenía: el tope es solo para apuntar tareas nuevas
      st.parked = saved.parked.map((id) => byId.get(id)).filter((task) => task && task.status !== 'completed').slice(-MAX_PARKED).map(step);
    } else st.steps = tasks.slice(-MAX_STEPS).map(step);
    st.top = Math.max(saved ? saved.top : 0, ...tasks.map((task) => Number(task.id)).filter(Number.isFinite));
    changed(tabId, st);
  }
  // Los números de las tareas que hay que leer al retomarla (savedTasks), aunque no sean las últimas.
  function known(session) {
    const saved = memory ? memory.get(session) : null;
    return saved ? [...saved.steps, ...saved.parked] : [];
  }

  // Todo lo de cada punto, para la ficha. at: la hora de estos datos (el tiempo sigue corriendo).
  // parked: lo pendiente de planes anteriores ({ names, total }; los últimos, primero).
  function detail(tabId) {
    const st = plans.get(tabId);
    if (!st || !st.steps.length) return null;
    watches.refresh(tabId); // por si ha cambiado algo desde la última vez que se miró
    return {
      request: st.request, at: now(), steps: st.steps.map((step) => details.view(st, step)), ...details.planView(st),
      parked: { names: st.parked.slice(-3).reverse().map((step) => step.text), total: st.parked.length },
    };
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
  // open: si main.js daba el turno por abierto (lo sabe mejor: puede estar retenido por una revisión).
  function exited(tabId, open) {
    watches.exited(tabId);
    const st = plans.get(tabId);
    if (st && (typeof open === 'boolean' ? open : st.turn)) Object.assign(st, { turn: false, asked: false, cut: true }); // su turno ha acabado con él, a medias
    else if (st) st.turn = false;
    if (st && details.stopped(st)) detailChanged(tabId);
  }

  const get = (tabId) => view(plans.get(tabId));
  const forget = (tabId) => { plans.delete(tabId); watches.release(tabId, { closed: true }); };
  return { event, ready, restore, known, get, detail, captured, exited, forget };
}

module.exports = { createPlanTracker, savedTasks, planMemory, PLAN_NOTE };
