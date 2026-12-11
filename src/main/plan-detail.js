// ── Lo que pasa en cada punto del plan (ficha «Ver detalle», ui/plan-sheet.js) ──
// De cada punto: para qué es, qué hace, cómo se comprueba y cómo ha quedado, según Claude (la
// descripción y el resultado de su tarea), y lo que ve ClaudHome: cuánto ha trabajado en él, qué
// archivos ha leído y cambiado, las últimas pruebas y las capturas. Lo de Claude y lo visto no se
// mezclan, y lo que no se sabe se queda vacío: nunca se inventa.
//
// ¿De qué punto es cada cosa? Del que estaba en curso al EMPEZAR la herramienta, si había
// exactamente uno (con varios o ninguno, de nadie). Un cambio de punto vale desde que Claude lo
// pide, aunque aún no haya terminado: lo que lanza a la vez, detrás, ya es del siguiente. Lo de un
// agente es del punto en el que se lanzó, aunque siga en segundo plano. Un resultado sin número
// (los avisos muy grandes pueden llegar cortados) no se apunta a ninguno. Se guarda el propio
// punto, no su número: tras /clear o con un plan nuevo los números se repiten.
//
// Los archivos cambiados: los de las herramientas de edición en cuanto avisan, y todos los demás
// (órdenes, guiones, otros programas) al comparar fotos de la carpeta (plan-files.js). Si se
// compara, las líneas son las de la comparación; si no, las que dijo la herramienta.
//
// Unas pruebas valen mientras no cambie nada después de empezarlas. Si no se puede saber (no se
// mira la carpeta o aún no se ha mirado lo último), no se dan por buenas.
//
// El tiempo solo corre con el punto en curso y Claude trabajando: no mientras espera tu permiso,
// tu respuesta o el siguiente mensaje. Lo usa plan.js, que guarda el estado de cada pestaña (st).
const path = require('path');
const { performance } = require('node:perf_hooks');
const { EDIT_TOOLS } = require('./growth');
const { redact } = require('./redact');
const { maskSecrets } = require('./secrets');
const { shortName } = require('./narrator-steps');
const { oneLine, cutLine } = require('./text');
const { changes, same } = require('./plan-files');

const MAX_FIELD = 400; // caracteres de cada texto de Claude
const MAX_FILES = 200; // archivos de cada punto (de los demás, solo cuántos son)
const MAX_OMITTED = 5000;
const MAX_CALLS = 300; // herramientas en marcha que se recuerdan
const MAX_AGENTS = 60;
const MAX_NAMES = 3; // archivos que se nombran al decir qué ha cambiado después de unas pruebas
const LAUNCH_MS = 10 * 60 * 1000; // un agente que no ha empezado en este tiempo ya no se espera
const ASKS = new Set(['AskUserQuestion', 'ExitPlanMode']); // esperan al usuario
const WAITS = new Set(['permission_prompt', 'elicitation_dialog', 'agent_needs_input']);
const LAUNCHERS = new Set(['Agent', 'Task']);
const PLAN_TOOLS = new Set(['TaskCreate', 'TaskUpdate', 'TodoWrite']);
const CAPTURE = /__capturar_pantalla$/;
const STATUS = { pending: 'todo', in_progress: 'work', completed: 'done' };

const cut = (text, max = MAX_FIELD) => cutLine(text, max);
const remember = (map, key, value, max) => {
  map.delete(key);
  map.set(key, value);
  if (map.size > max) map.delete(map.keys().next().value);
};

// ── Lo que escribe Claude ──

const FIELDS = {
  why: 'para qu[eé]|finalidad|objetivo',
  work: 'qu[eé] (?:hace|har[aá])|trabajo',
  check: 'comprobaci[oó]n|c[oó]mo se comprueba',
  note: 'ojo|riesgo',
  result: 'resultado',
};
// Una etiqueta va al principio, en otra línea (quizá con un guion) o tras un signo que cierra lo anterior.
const LABEL = new RegExp(`(^(?:[-*]\\s*)?|[\\n.;·•|–—]\\s*(?:[-*]\\s+)?|\\s-\\s+)(${Object.values(FIELDS).join('|')})\\s*:\\s*`, 'gi');
const fieldOf = (label) => Object.keys(FIELDS).find((name) => new RegExp(`^(?:${FIELDS[name]})$`, 'i').test(label));

// La descripción de una tarea («Para qué: … Qué hace: … Comprobación: … Ojo: …»), por partes.
// Lo que no lleva etiqueta es lo que hace; si solo repite el título, nada.
function parseDescription(text, subject = '') {
  const clean = String(text || '').replace(/\*\*/g, '').trim(); // la negrita de Claude; «__» no: va en nombres como __dirname
  const out = { why: '', work: '', check: '', note: '', result: '' };
  const add = (field, value) => {
    const part = oneLine(value).replace(/^[-–—•*·\s]+|[-–—•*·;|\s]+$/g, '');
    if (part) out[field] = cut(out[field] ? `${out[field]} ${part}` : part);
  };
  const marks = [...clean.matchAll(LABEL)];
  const startOf = (mark) => mark.index + (mark[1].startsWith('.') ? 1 : 0); // el punto es de lo anterior
  marks.forEach((mark, n) => {
    add(fieldOf(mark[2]), clean.slice(mark.index + mark[0].length, n + 1 < marks.length ? startOf(marks[n + 1]) : clean.length));
  });
  const loose = marks.length ? clean.slice(0, startOf(marks[0])) : clean;
  const same = (a, b) => oneLine(a).replace(/\.$/, '').toLowerCase() === oneLine(b).replace(/\.$/, '').toLowerCase();
  if (!out.work && !same(loose, subject)) add('work', loose);
  return out;
}

// ── Las pruebas ──

// Las pruebas de una orden ya ejecutada, de lo que ha visto testcheck.js. runs: [{ command,
// result, clear }] (clear: el código de salida es el de las pruebas) · counts: cuántas pasan y
// fallan, si lo ha escrito. «ok» solo si no hay duda: con las cifras o con el código de salida.
// Las cifras solo valen si la orden lanza unas únicas pruebas y cuadran con el resultado.
function testSeen(runs, counts) {
  const single = runs.length === 1;
  const figures = single && counts && counts.pass + counts.fail > 0 ? counts : null;
  const none = single && counts && !figures; // «0 pruebas»: no se ha probado nada
  const states = runs.map((run) => {
    if (run.result === 'failed') return 'bad';
    if (run.result === 'launched') return 'launched';
    if (run.result !== 'passed' || none) return 'unclear';
    if (figures) return figures.fail ? 'unclear' : 'ok';
    return run.clear ? 'ok' : 'unclear';
  });
  const state = ['bad', 'launched', 'unclear'].find((s) => states.includes(s)) || 'ok';
  const shown = figures && (state === 'ok' || (state === 'bad' && figures.fail > 0)) ? figures : null;
  return {
    command: cut(maskSecrets(redact([...new Set(runs.map((run) => run.command))].join(' ; '))), 120),
    state, // ok · bad · launched (en segundo plano: no se sabe) · unclear
    pass: shown ? shown.pass : null,
    fail: shown ? shown.fail : null,
  };
}

// ── Los archivos ──

// Lo que se guarda de una foto de un archivo: lo justo para saber si es el mismo.
const slim = (mark) => (mark ? { hash: mark.hash, size: mark.size, mtime: mark.mtime, stamp: mark.stamp } : null);
// Suma unas líneas a lo que llevaba (si de algunas no se saben, no se enseña una suma a medias).
function sum(f, diff) {
  if (f.add === null || !diff || diff.add === null || diff.add === undefined) { f.add = null; f.del = null; return; }
  f.add += diff.add;
  f.del += diff.del;
}
// Cómo ha quedado el archivo en el punto, si se sabe del todo: nuevo, borrado, creado y borrado, o
// igual que estaba.
function kindOf(f) {
  if (f.blind || f.mixed || f.first === undefined) return '';
  if (!f.first) return f.last ? 'new' : 'temp';
  if (!f.last) return 'gone';
  return f.first.hash && f.first.hash === f.last.hash ? 'same' : '';
}

// now(): la hora · clock(): ms que no cambian si se ajusta el reloj · folderOf(pestaña): su
// carpeta · watches: lo que cambia en ella (plan-files.js).
function createPlanDetail({ now = Date.now, clock = () => performance.now(), folderOf = () => null, watches } = {}) {
  // Lo que se añade al estado de cada pestaña.
  const newState = () => ({
    active: false, // Claude está trabajando (no espera a nadie)
    calls: new Map(), // herramientas en marcha: número → { step, tool, rev, sure }
    intents: new Map(), // cambios de punto ya pedidos y sin terminar: número → { step, status }
    agents: new Map(), // agente → el punto en el que se lanzó (o null)
    launches: [], // agentes pedidos que aún no han empezado
    loose: new Map(), // archivos cambiados sin un punto claro: clave → nombre
    removed: [], // puntos quitados con el plan ya empezado
  });
  const newStep = (id, text, { description = '', result = '', status = 'todo', restored = false } = {}) => ({
    id,
    text,
    status,
    detail: {
      desc: parseDescription(description, text), result: cut(result),
      ms: null, from: null, startedAt: null, endedAt: null,
      partial: restored && status !== 'todo', // de antes de retomarla no se sabe nada
      files: new Map(), omitted: new Set(), reads: new Map(), readsOmitted: new Set(), tests: null, captures: 0,
      gap: false, // puede faltar algún archivo cambiado: hubo órdenes sin poder mirar la carpeta
      added: false, was: '', changed: false, reopened: false, // cambios del propio plan
    },
  });
  // Ya empezado: hay algún punto en marcha o terminado (sus cambios cuentan como cambios del plan).
  const begun = (st) => st.removed.length > 0 || st.steps.some((s) => s.status !== 'todo' || s.detail.partial || s.detail.startedAt !== null);

  // Los textos de Claude. Con el plan ya empezado, si cambia lo que se iba a hacer, se marca.
  function describe(st, step, { description, result }) {
    const d = step.detail;
    if (description !== undefined) {
      const next = parseDescription(description, step.text);
      const plan = ['why', 'work', 'check'];
      if (begun(st) && plan.some((k) => d.desc[k]) && plan.some((k) => next[k] !== d.desc[k])) d.changed = true;
      d.desc = next;
    }
    if (result !== undefined) d.result = cut(result);
  }
  function retitle(st, step, text) {
    if (!text || text === step.text) return;
    const d = step.detail;
    if (begun(st) && !d.was) d.was = step.text;
    else if (d.was === text) d.was = ''; // ha vuelto a lo de antes
    step.text = text;
  }
  // Un punto que sale del plan ya empezado: se nombra, y lo que cambió queda como cambiado sin punto.
  function removedStep(st, step) {
    if (!begun(st)) return;
    st.removed.push(step.text);
    for (const [key, f] of step.detail.files) st.loose.set(key, f.name);
  }

  // ── El tiempo ──
  const settle = (d) => {
    if (d.from === null) return;
    d.ms = (d.ms || 0) + Math.max(0, clock() - d.from);
    d.from = null;
  };
  const start = (d) => {
    if (d.from !== null) return;
    if (d.ms === null) d.ms = 0;
    d.from = clock();
  };
  function setActive(st, on) {
    if (st.active === on) return false;
    st.active = on;
    for (const step of st.steps) {
      if (step.status !== 'work') continue;
      if (on) start(step.detail); else settle(step.detail);
    }
    return true;
  }
  function setStatus(st, step, status) {
    if (step.status === status) return;
    const d = step.detail;
    if (step.status === 'done') {
      d.reopened = true;
      if (d.tests) { d.tests.own = null; d.tests.end = null; } // vuelven a valer solo mientras nada cambie
    }
    step.status = status;
    if (status === 'work') {
      if (d.startedAt === null && !d.partial) d.startedAt = now();
      d.endedAt = null; // si se reabre, sigue contando desde lo que llevaba
      if (st.active) start(d);
    } else {
      settle(d);
      d.endedAt = status === 'done' ? now() : null;
      if (status === 'done') freeze(st, step);
    }
  }
  // Un punto sin terminar que se queda atrás al empezar otro plan (plan.js, «Pendiente de antes»):
  // conserva lo suyo, pero su reloj se para aunque Claude lo dejara «en curso». ms: lo que llevaba
  // trabajado cuando llegó el encargo nuevo (worked); lo de después no es suyo.
  const worked = ({ detail: d }) => (d.from === null ? d.ms : (d.ms || 0) + Math.max(0, clock() - d.from));
  function park(step, ms) {
    settle(step.detail);
    if (ms !== undefined) step.detail.ms = ms;
  }
  // Y si Claude lo retoma, sigue contando desde lo que llevaba.
  function unpark(st, step, status) {
    setStatus(st, step, status);
    if (step.status === 'work' && st.active) start(step.detail); // ya estaba «en curso»: setStatus no lo toca
  }
  // Al terminar un punto: lo que había cambiado desde sus pruebas se queda como suyo; lo de
  // después ya es de otros puntos.
  function freeze(st, step) {
    const t = step.detail.tests;
    if (!t || t.end !== null || step.status !== 'done') return;
    const w = watches.of(st.tab);
    t.own = watches.since(w, t.rev, t.sure);
    t.end = w.rev;
  }

  // ── De qué punto es cada cosa ──
  function current(st) {
    const status = new Map(st.steps.map((step) => [step, step.status]));
    // También el aparcado que Claude ha pedido retomar: lo que lance a la vez ya es suyo.
    for (const intent of st.intents.values()) if (status.has(intent.step) || st.parked.includes(intent.step)) status.set(intent.step, intent.status);
    const working = [...status].filter(([, s]) => s === 'work');
    return working.length === 1 ? working[0][0] : null;
  }
  // Un agente empieza: es del punto en el que se pidió. Si se han pedido varios de ese tipo en
  // puntos distintos, no se sabe cuál es cuál: ni este ni los demás de ese grupo. Los que no ha
  // pedido nadie (los de un plugin), de ninguno.
  function agentStarted(st, agentId, type) {
    if (!agentId || st.agents.has(agentId)) return;
    const kind = String(type || '').toLowerCase();
    const waiting = st.launches.filter((l) => now() - l.at < LAUNCH_MS && (!l.type || l.type === kind));
    const steps = new Set(waiting.map((l) => l.step));
    if (steps.size > 1) for (const l of waiting) l.unsure = true;
    remember(st.agents, agentId, steps.size === 1 && !waiting.some((l) => l.unsure) ? waiting[0].step : null, MAX_AGENTS);
    if (waiting.length) st.launches = st.launches.filter((l) => l !== waiting[0]);
  }

  function fileKey(tabId, ev, file) {
    const folder = folderOf(tabId);
    const full = path.resolve(ev.cwd || folder || '.', file);
    return { key: full.toLowerCase(), name: shortName(full, folder, ev.cwd) };
  }
  const editedFile = (ev) => (EDIT_TOOLS.has(ev.toolName) && ev.toolInput && typeof ev.toolInput.file === 'string' ? ev.toolInput.file : '');

  function starting(st, tabId, ev, narr) {
    const id = ev.toolUseId;
    const input = narr.input || {};
    if (ev.toolName === 'TaskUpdate') {
      const step = narr.agentId ? null : st.steps.find((s) => s.id === input.id) || st.parked.find((s) => s.id === input.id);
      const status = input.status === 'deleted' ? 'todo' : STATUS[input.status];
      if (id && step && status) remember(st.intents, id, { step, status }, MAX_CALLS);
      return null;
    }
    const step = narr.agentId ? st.agents.get(narr.agentId) || null : current(st);
    if (LAUNCHERS.has(ev.toolName)) {
      st.launches = [...st.launches, { id, step, type: String(input.agent || '').toLowerCase(), at: now() }].slice(-20);
    }
    const w = st.steps.length ? watches.of(tabId) : null;
    if (id) remember(st.calls, id, { step, tool: ev.toolName, rev: w ? w.rev : 0, sure: false, holes: w ? w.holes : 0 }, MAX_CALLS);
    return step;
  }

  // El archivo de un punto (null si ya tiene demasiados: entonces solo se cuenta).
  function fileOf(step, key, name) {
    const { files, omitted } = step.detail;
    if (!files.has(key)) {
      if (files.size >= MAX_FILES) {
        if (omitted.size < MAX_OMITTED) omitted.add(key);
        return null;
      }
      files.set(key, { name, add: 0, del: 0, times: 0, cmd: false, first: undefined, last: undefined, mixed: false, blind: false, wait: null });
    }
    return files.get(key);
  }

  // ── Lo hecho ──
  function finished(st, tabId, ev, narr) {
    const id = ev.toolUseId;
    const call = id ? st.calls.get(id) : null;
    if (id) {
      st.calls.delete(id);
      st.intents.delete(id);
    }
    const ok = ev.event === 'PostToolUse';
    if (!ok && id && LAUNCHERS.has(ev.toolName)) st.launches = st.launches.filter((l) => l.id !== id); // no ha llegado a empezar
    const step = call ? call.step : null;
    const file = editedFile(ev);
    let changed = false;
    if (ok && file) {
      const { key, name } = fileKey(tabId, ev, file);
      watches.edited(tabId, key, name, step);
      const f = step && fileOf(step, key, name);
      if (f) {
        f.times += 1;
        const w = watches.of(tabId);
        const diff = narr.diff ? { add: narr.diff.add, del: narr.diff.del } : { add: null, del: null };
        if (w.state === 'on') {
          // Hasta que lo vea la siguiente foto, lo que dice la herramienta.
          const wait = f.wait || { add: 0, del: 0 };
          sum(wait, diff);
          f.wait = { add: wait.add, del: wait.del, seq: w.seq };
        } else {
          // Sin fotos, lo que dice la herramienta. Mientras se hace la primera, no se sabe.
          sum(f, w.state === 'starting' ? null : diff);
          f.blind = true;
          if (w.state === 'starting') step.detail.gap = true;
        }
      } else if (!step && st.steps.length) st.loose.set(key, name);
      changed = st.steps.length > 0;
    }
    if (!step) return changed;
    if (ok && ev.toolInput && typeof ev.toolInput.file === 'string' && ev.toolName === 'Read') {
      const { key, name } = fileKey(tabId, ev, ev.toolInput.file);
      const { reads } = step.detail;
      if (!reads.has(key)) {
        if (reads.size < MAX_FILES) { reads.set(key, name); changed = true; } else if (step.detail.readsOmitted.size < MAX_OMITTED) step.detail.readsOmitted.add(key);
      }
    }
    if (Array.isArray(ev.testRuns) && ev.testRuns.length) {
      const w = watches.of(tabId);
      // look: la foto que dirá si algo ha cambiado mientras corrían. Si han corrido fuera de la
      // carpeta que se mira (cd ../otro && npm test), no se sabe.
      const here = ev.testRuns.every((run) => !run.dir || watches.observes(w, run.dir));
      step.detail.tests = { ...testSeen(ev.testRuns, narr.tests), rev: call.rev, sure: call.sure && here, holes: call.holes, look: w.seq + 1, own: null, end: null };
      freeze(st, step);
      changed = true;
    }
    return changed;
  }
  // Capturas hechas mientras se usa su herramienta: de su punto, si solo puede ser de uno.
  function captured(st, count) {
    const steps = new Set([...st.calls.values()].filter((call) => CAPTURE.test(call.tool)).map((call) => call.step));
    const [step] = steps;
    if (steps.size !== 1 || !step || !(count > 0)) return false;
    step.detail.captures += count;
    return true;
  }

  // Lo que ha visto una foto (plan-files.js): items, de quién es cada cambio; edits, las ediciones
  // de ese tiempo; lost, los puntos que pueden haber cambiado algo que ya no se verá; states, el
  // estado de las pestañas que miran esa carpeta.
  function looked(w, items, edits, lost, states) {
    // Un punto de una pestaña que mira otra carpeta (una que contiene esta, o al revés) lo cuenta
    // su propia vigilancia: aquí, solo los de las pestañas de esta.
    // También los aparcados y los del plan recién apartado (prev), que puede volver entero.
    const mine = (step) => states.some((st) => st.steps.includes(step) || st.parked.includes(step) || Boolean(st.prev && st.prev.steps.includes(step)));
    for (const item of items) {
      if (item.owner && !mine(item.owner)) continue;
      if (!item.owner) {
        for (const st of states) if (st.steps.length) st.loose.set(item.key, item.name);
        continue;
      }
      const f = fileOf(item.owner, item.key, item.name);
      if (!f) continue;
      if (!item.edited) { f.times += 1; f.cmd = true; } // con una orden: no ha avisado ninguna herramienta
      if (item.edited && !item.exact) {
        // Otro trabajaba a la vez y pudo cambiarlo también: de las líneas, solo las de su herramienta.
        f.mixed = true;
        if (f.wait) { sum(f, f.wait); f.wait = null; } else f.pinned = true; // la herramienta aún no ha avisado
      } else sum(f, item);
      if (f.last !== undefined && !same(f.last, item.before)) f.mixed = true; // entre medias lo cambió otro
      if (f.first === undefined) f.first = slim(item.before);
      f.last = slim(item.after);
      if (f.wait && f.wait.seq < w.done) f.wait = null; // la foto ya lo cuenta
    }
    // Ediciones que esta foto ya cubre y no ha visto cambiar: fuera de lo que se mira (o se deja de
    // mirar), lo que dijo la herramienta.
    for (const [key, owners] of edits) {
      for (const step of owners) {
        const f = step && mine(step) && step.detail.files.get(key);
        if (!f || !f.wait || (w.state === 'on' && f.wait.seq >= w.done)) continue;
        if (w.state !== 'on' || !w.keys.has(key) || f.pinned) { sum(f, f.wait); f.blind = !f.pinned; }
        f.wait = null;
        f.pinned = false;
      }
    }
    if (lost) for (const step of lost) if (step) step.detail.gap = true;
  }

  // Antes de que empiece una herramienta que puede cambiar algo (o un cambio de punto), se espera a
  // haber mirado lo anterior: así se sabe de quién es cada cosa y qué había al empezar unas pruebas.
  async function ready(st, tabId, ev) {
    if (ev.event !== 'PreToolUse') return;
    const call = ev.toolUseId ? st.calls.get(ev.toolUseId) : null;
    const wait = st.steps.length > 0 && (changes(ev.toolName) || PLAN_TOOLS.has(ev.toolName));
    const sure = wait && await watches.settled(tabId, { fresh: changes(ev.toolName) && !editedFile(ev) });
    watches.started(tabId, ev.toolUseId); // desde ahora cuenta lo que cambie (también sin plan aquí)
    if (!wait || !call) return;
    const w = watches.of(tabId);
    call.sure = sure && !w.partial && watches.covers(w, ev.cwd);
    call.rev = w.rev;
    call.holes = w.holes;
    if (call.step && !call.sure && !editedFile(ev) && changes(ev.toolName)) call.step.detail.gap = true;
  }

  // Un aviso de Claude Code, antes de que plan.js cambie los puntos. Devuelve si cambia algo.
  function event(st, tabId, ev) {
    const narr = ev.narr || {};
    const mine = !narr.agentId; // lo de un agente no pone en marcha ni para el reloj
    switch (ev.event) {
      case 'SubagentStart':
        agentStarted(st, narr.agentId, narr.agentType);
        return false;
      case 'PreToolUse': {
        const moved = mine && setActive(st, !ASKS.has(ev.toolName));
        const file = editedFile(ev);
        watches.event(tabId, ev, starting(st, tabId, ev, narr), file ? fileKey(tabId, ev, file).key : null);
        return moved;
      }
      case 'PostToolUse':
      case 'PostToolUseFailure': {
        watches.event(tabId, ev);
        const moved = mine && !narr.interrupted && setActive(st, true);
        return finished(st, tabId, ev, narr) || moved;
      }
      case 'UserPromptSubmit':
        watches.event(tabId, ev);
        if (!ev.agentReport) st.intents.clear(); // los que quedaran a medias ya no cuentan
        return setActive(st, true);
      case 'PermissionRequest':
        return mine && setActive(st, false);
      case 'Notification':
        return mine && WAITS.has(ev.notificationType) && setActive(st, false);
      case 'Stop':
        watches.event(tabId, ev);
        if (!mine || ev.superAsk || ev.testsAsk || ev.claimAsk) return false; // ClaudHome le pide algo más: sigue
        return stopped(st);
      case 'StopFailure':
      case 'Interrupted':
        watches.event(tabId, ev);
        return mine && stopped(st);
      default:
        watches.event(tabId, ev);
        return false;
    }
  }
  function stopped(st) {
    st.intents.clear();
    return setActive(st, false);
  }

  // Las pruebas, para la ficha. fresh: yes (nada ha cambiado desde que empezaron) · no (ha cambiado
  // algo mientras el punto seguía abierto) · then (después de terminarlo) · unknown (no se puede
  // saber). changed: lo que ha cambiado (sin contar documentos), lo último primero.
  function testsView(w, t) {
    if (!t) return null;
    const real = (list) => list.filter((x) => !x.doc);
    const after = t.own || watches.since(w, t.rev, t.sure);
    const then = t.end === null ? [] : watches.since(w, t.end, t.sure);
    // Sin confirmar: no se ha mirado todo desde que empezaron, o queda algo por mirar ahora.
    const unsure = !t.sure || w.done < t.look || w.holes !== t.holes || w.partial || w.dirty || Boolean(w.span) || watches.busy(w);
    let fresh = 'yes';
    let list = [];
    if (real(after).length) { fresh = 'no'; list = real(after); } else if (unsure) fresh = 'unknown';
    else if (real(then).length) { fresh = 'then'; list = real(then); } else if (w.state !== 'on') fresh = 'unknown';
    const names = [...new Set(list.map((x) => x.name))];
    return {
      command: t.command, state: t.state, pass: t.pass, fail: t.fail, fresh,
      changed: names.slice(0, MAX_NAMES), more: Math.max(0, names.length - MAX_NAMES),
      docs: fresh === 'yes' && after.length + then.length > 0, // después solo han cambiado documentos
    };
  }

  // Un punto, para la ficha. Solo lo que se enseña, campo a campo.
  function view(st, step) {
    const d = step.detail;
    const w = watches.of(st.tab);
    const running = d.from !== null;
    return {
      id: step.id, text: step.text, status: step.status,
      why: d.desc.why, work: d.desc.work, check: d.desc.check, note: d.desc.note, result: d.result || d.desc.result,
      startedAt: d.startedAt, endedAt: d.endedAt, partial: d.partial, running,
      ms: d.ms === null ? null : Math.round(d.ms + (running ? Math.max(0, clock() - d.from) : 0)),
      files: [...d.files.values()].map((f) => {
        const lines = { add: f.add, del: f.del };
        if (f.wait) sum(lines, f.wait);
        return { name: f.name, add: lines.add, del: lines.del, times: f.times, kind: kindOf(f), cmd: f.cmd, mixed: f.mixed };
      }),
      moreFiles: d.omitted.size,
      reads: [...d.reads].filter(([key]) => !d.files.has(key)).map(([, name]) => name),
      moreReads: d.readsOmitted.size,
      tests: testsView(w, d.tests),
      captures: d.captures,
      gap: d.gap,
      added: d.added, was: d.was, changed: d.changed, reopened: d.reopened,
    };
  }
  // Lo de todo el plan: archivos sin punto, puntos quitados, si se mira la carpeta y lo que cuesta
  // mirarla (meter: ms de media, la foto más lenta y la última, y lo que ha esperado Claude).
  function planView(st) {
    const w = watches.of(st.tab);
    const loose = [...st.loose.values()];
    const s = w.stats;
    return {
      loose: { names: loose.slice(-MAX_NAMES).reverse(), total: loose.length },
      removed: { names: st.removed.slice(-MAX_NAMES).reverse(), total: st.removed.length },
      watch: { state: w.state, why: w.why, partial: w.partial },
      meter: s.looks ? {
        looks: s.looks, avg: Math.round(s.total / s.looks), max: Math.round(s.max), last: Math.round(s.last),
        waits: s.waits, waited: Math.round(s.waited), timeouts: s.timeouts,
      } : null,
    };
  }

  return { newState, newStep, begun, describe, retitle, removedStep, setStatus, worked, park, unpark, event, ready, captured, looked, stopped, view, planView };
}

module.exports = { createPlanDetail, parseDescription, testSeen, STATUS };
