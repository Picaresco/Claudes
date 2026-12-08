// ── Qué cambia en la carpeta mientras hay un plan, y de qué punto es ──
// Compara fotos de la carpeta (project-look.js) para ver también lo que Claude cambia con órdenes o
// guiones, no solo con sus herramientas de edición. Una vigilancia por carpeta, aunque la usen
// varias pestañas: lo que hace una cuenta para las demás. Los puntos los pone plan-detail.js.
//
// Cuándo mira: un momento después de la última herramienta que puede cambiar algo, al pararse
// Claude, con cada mensaje y al abrir la ficha. Y antes de que empiece otra herramienta así o un
// cambio de punto, espera a haber visto lo anterior (settled): así cada cambio tiene su dueño y
// unas pruebas saben qué había cuando empezaron.
//
// De quién es un cambio: de lo que estaba en marcha entre una foto y la siguiente, también lo que
// sigue en segundo plano. Una herramienta cuenta desde que EMPIEZA de verdad (started: tras esa
// espera), no desde que se anuncia: si no, se le apuntaría lo que hizo la anterior. Si todo era de un mismo punto, de ese punto; si no, de ninguno. Salvo el
// archivo que ha cambiado un solo punto con una herramienta de edición: ese es suyo, con las líneas
// que dijo la herramienta. Lo de una pestaña sin plan o de una conversación anterior es de nadie.
const path = require('path');
const { look: takeLook, same } = require('./project-look');

const WAIT_MS = 400; // tras la última herramienta, cuánto se espera para mirar
const SETTLE_MS = 1500; // lo que espera una herramienta a que se mire lo anterior (el hook caduca antes)
const REFRESH_MS = 3000; // al abrir la ficha, se mira si la última foto es más antigua
const FRESH_MS = 1000; // antes de una orden, se vuelve a mirar si la última foto es más antigua (algo pudo cambiar a mano)
const MAX_FAILS = 3; // fotos fallidas seguidas antes de dejar de mirar
const DOC = /\.(md|markdown|rst|adoc)$/i;
// Herramientas que no cambian archivos del proyecto por sí mismas (lo que lanzan avisa aparte).
const HARMLESS = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead', 'WebFetch', 'WebSearch', 'TodoWrite', 'TaskCreate',
  'TaskUpdate', 'TaskList', 'TaskGet', 'TaskOutput', 'TaskStop', 'BashOutput', 'KillShell', 'KillBash', 'AskUserQuestion',
  'EnterPlanMode', 'ExitPlanMode', 'ToolSearch', 'Agent', 'Task', 'Skill', 'SendMessage', 'ListAgents', 'ListMcpResourcesTool',
  'ReadMcpResourceTool', 'ScheduleWakeup', 'CronCreate', 'CronDelete', 'CronList', 'PushNotification', 'mcp__claudhome-codex__segunda_opinion',
  'mcp__claudhome-codex__capturar_pantalla']);
const changes = (tool) => typeof tool === 'string' && !HARMLESS.has(tool);

const keyOf = (folder) => path.resolve(folder).toLowerCase();
const inside = (dir, root) => dir === root || dir.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
const only = (set) => (set.size === 1 ? set.values().next().value : undefined);

// look: la de project-look.js (o una de prueba) · folderOf(pestaña): su carpeta · alive(punto): si
// es de un plan que se ve · changed(vigilancia): algo empieza y la ficha debe saberlo · now(): la hora ·
// looked(vigilancia, cambios, ediciones, perdidos): lo visto (ver attribute),
// los dueños de las ediciones de ese tiempo y, si se deja de mirar, los que pueden haber cambiado algo
// que ya no se verá · log: el registro de la app.
function createWatches({ look = takeLook, folderOf = () => null, alive = () => true, looked = () => {}, changed = () => {}, now = Date.now, log = () => {} } = {}) {
  const watches = new Map(); // carpeta → vigilancia

  const newWatch = (root) => ({
    root, // null: la pestaña no tiene carpeta y no se mira nada
    users: new Set(), // pestañas con un plan en esta carpeta
    state: 'off', // off · starting (primera foto) · on
    why: '', // por qué no se mira: big, slow, git, fail, none
    last: null, // la última foto (project-look.js)
    keys: new Set(), // sus archivos, con la ruta entera en minúsculas
    partial: false, // hay algo dentro que no se mira
    calls: new Map(), // herramientas que pueden cambiar algo: «pestaña número» → { owner, agent, tab, file, started }
    back: new Map(), // lo que sigue en segundo plano: número de la tarea → { owner, tab }
    owners: new Set(), // de quién puede ser lo que cambie desde que empezó la última foto
    runners: new Set(), // y, de ellos, quién ha lanzado algo que puede cambiar cualquier archivo (join)
    edits: new Map(), // archivos cambiados con herramientas de edición en ese tiempo: clave → Set(dueños)
    span: null, // los de la foto que se está haciendo
    dirty: false, seq: 0, done: 0, at: 0, fails: 0, timer: null, waiters: [],
    rev: 0, // cuántos cambios se han visto (para saber si unas pruebas son anteriores)
    holes: 0, // veces que ha dejado de verse todo (se deja de mirar, o hay algo dentro que no se mira)
    // Lo que cuesta (medidor de la ficha): fotos hechas, sus ms (en total, la más lenta y la última),
    // y las veces que Claude ha esperado antes de una orden, cuánto en total y cuántas se agotó la espera.
    stats: { looks: 0, total: 0, max: 0, last: 0, waits: 0, waited: 0, timeouts: 0 },
    revs: new Map(), // archivo → { name, rev, edit, doc }: cuándo se vio cambiar por última vez
  });

  // La vigilancia de una pestaña (se crea al pedirla: solo las que tienen plan).
  function of(tabId) {
    const folder = folderOf(tabId);
    const key = folder ? keyOf(folder) : `:${tabId}`;
    if (!watches.has(key)) watches.set(key, newWatch(folder ? path.resolve(folder) : null));
    const w = watches.get(key);
    w.users.add(tabId);
    return w;
  }
  // Las que miran la carpeta de una pestaña, la contengan o estén dentro.
  function near(tabId) {
    const folder = folderOf(tabId);
    if (!folder) return [...watches.values()].filter((w) => w.users.has(tabId));
    const dir = keyOf(folder);
    return [...watches.values()].filter((w) => w.root && (inside(dir, keyOf(w.root)) || inside(keyOf(w.root), dir)));
  }

  // ── Lo que se ha visto cambiar ──
  function touch(w, key, name, edit) {
    w.rev += 1;
    const r = w.revs.get(key) || { edit: 0 };
    w.revs.set(key, { name, rev: w.rev, edit: edit ? w.rev : r.edit, doc: DOC.test(name) });
  }
  // Lo que ha cambiado después de `rev`, lo último primero. sure: si se puede fiar de todo lo
  // visto; si no, solo de los cambios hechos con herramientas de edición.
  function since(w, rev, sure) {
    if (rev === null || rev === undefined) return [];
    return [...w.revs.values()].filter((r) => (sure ? r.rev : r.edit) > rev).sort((a, b) => b.rev - a.rev).map(({ name, doc }) => ({ name, doc }));
  }

  // ── Las fotos ──
  // runs: con algo que puede cambiar cualquier archivo (una orden, un guion), no con una herramienta
  // de edición, que solo cambia el suyo. Lo que cambie sin que nadie lo edite solo puede ser de quien
  // ha lanzado algo así: si en ese rato solo se editaba, lo ha cambiado otro (el usuario, a mano).
  function join(w, owner, runs = true) {
    w.owners.add(owner);
    if (runs) w.runners.add(owner);
    if (!w.span) return;
    w.span.owners.add(owner);
    if (runs) w.span.runners.add(owner);
  }
  function later(w, ms = WAIT_MS) {
    clearTimeout(w.timer);
    w.timer = setTimeout(() => pump(w), ms);
    if (w.timer.unref) w.timer.unref();
  }
  function pump(w) {
    clearTimeout(w.timer);
    if (w.span || w.state === 'off' || !w.root) return;
    if (w.dirty || !w.last) shoot(w);
  }
  async function shoot(w) {
    w.seq += 1;
    const seq = w.seq;
    w.dirty = false;
    const span = { owners: w.owners, edits: w.edits, runners: w.runners };
    w.span = span;
    w.owners = new Set([...[...w.calls.values()].map((c) => c.owner), ...[...w.back.values()].map((b) => b.owner)]);
    w.runners = new Set([...[...w.calls.values()].filter((c) => !c.file).map((c) => c.owner), ...[...w.back.values()].map((b) => b.owner)]);
    w.edits = new Map();
    let result = null;
    let failure = null;
    const began = performance.now();
    try { result = await look(w.root, w.last); } catch (err) { failure = err.why || 'fail'; }
    const took = performance.now() - began;
    Object.assign(w.stats, { looks: w.stats.looks + 1, total: w.stats.total + took, max: Math.max(w.stats.max, took), last: took });
    w.span = null;
    if (!watches.has(keyOf(w.root)) || watches.get(keyOf(w.root)) !== w) return; // ya no se vigila
    if (failure) {
      // Lo de este tiempo pasa a la siguiente.
      for (const owner of span.owners) w.owners.add(owner);
      for (const owner of span.runners) w.runners.add(owner);
      for (const [key, owners] of span.edits) w.edits.set(key, new Set([...(w.edits.get(key) || []), ...owners]));
      w.fails += 1;
      if (failure === 'big' || !w.last || w.fails >= MAX_FAILS) stop(w, failure);
      else w.dirty = true;
    } else {
      const first = !w.last;
      w.fails = 0;
      w.last = { files: result.files, skip: result.skip, memo: result.memo };
      w.keys = new Set([...result.files.keys()].map((rel) => keyOf(path.join(w.root, rel))));
      if (result.partial && !w.partial) w.holes += 1;
      w.partial = result.partial;
      w.state = 'on';
      w.at = now();
      w.done = seq;
      for (const change of result.changes) touch(w, keyOf(path.join(w.root, change.rel)), change.rel, false);
      looked(w, first ? [] : attribute(w, span, result.changes), span.edits, null);
    }
    settle(w);
    if (w.dirty && w.state !== 'off') { if (w.waiters.length) pump(w); else later(w); } // si alguien espera, enseguida
  }
  function stop(w, why) {
    w.state = 'off';
    w.holes += 1;
    w.why = why;
    w.last = null; // sin foto ya no se gasta memoria
    w.keys = new Set();
    clearTimeout(w.timer);
    log(`plan: deja de mirar los cambios de ${w.root} (${why})`);
    // Lo que estaba en marcha puede haber cambiado algo que ya no se verá.
    const lost = new Set([...w.owners, ...[...w.calls.values()].map((c) => c.owner), ...[...w.back.values()].map((b) => b.owner)]);
    looked(w, [], w.edits, lost);
    w.edits = new Map();
    settle(w);
  }
  function settle(w) {
    const left = [];
    for (const waiter of w.waiters) if (w.state === 'off' || w.done >= waiter.target) waiter.resolve(); else left.push(waiter);
    w.waiters = left;
  }

  // De quién es cada cambio: [{ key, name, before, after, add, del, owner, edited, exact }]. edited: el
  // dueño lo cambió con una herramienta de edición · exact: nadie más trabajaba (las líneas son suyas).
  function attribute(w, span, list) {
    const owners = new Set([...span.owners].map((o) => (o && alive(o) ? o : null)));
    const all = only(owners);
    const ran = new Set([...span.runners].map((o) => (o && alive(o) ? o : null))); // quién ha lanzado algo que cambia lo que sea
    return list.map((change) => {
      const key = keyOf(path.join(w.root, change.rel));
      const editors = new Set([...(span.edits.get(key) || [])].map((o) => (o && alive(o) ? o : null)));
      const editor = only(editors);
      // Si lo ha cambiado un solo punto con una herramienta de edición, es suyo aunque otro hiciera
      // algo a la vez (entonces, con las líneas de su herramienta). Si no, del único que trabajaba.
      let owner = null;
      if (editors.size === 1) owner = editor;
      else if (!editors.size && all !== undefined && ran.has(all)) owner = all; // sin editarlo nadie: de la orden del único que trabajaba
      return {
        key, name: change.rel.split('/').length > 3 ? `…/${change.rel.split('/').slice(-2).join('/')}` : change.rel,
        before: change.before, after: change.after, add: change.add, del: change.del,
        owner, edited: Boolean(owner) && editors.has(owner), exact: Boolean(owner) && all === owner,
      };
    });
  }

  // ── Lo que se le dice ──

  // Una pestaña tiene un plan: se empieza a mirar su carpeta, si no se mira ya. again: un plan
  // nuevo vuelve a intentarlo aunque antes no se pudiera.
  function open(tabId, again = false) {
    const w = of(tabId);
    if (!w.root || !look) { w.why = 'none'; return w; }
    if (w.state !== 'off' || (w.why && !again)) return w;
    w.state = 'starting';
    w.why = '';
    w.fails = 0;
    pump(w);
    return w;
  }

  // Un aviso de Claude Code. owner: el punto al que se apunta lo que haga (o null) · file: la clave
  // del archivo que va a cambiar una herramienta de edición.
  function event(tabId, ev, owner = null, file = null) {
    const narr = ev.narr || {};
    const agent = narr.agentId || null;
    const id = ev.toolUseId ? `${tabId} ${ev.toolUseId}` : null;
    const list = near(tabId);
    switch (ev.event) {
      case 'PreToolUse':
        if (!changes(ev.toolName)) return;
        // Se apunta, pero cuenta desde que empieza (started). Sin número, desde ya.
        for (const w of list) if (id) w.calls.set(id, { owner, agent, tab: tabId, file, started: false });
        if (!id) begin(list, { owner, file });
        return;
      case 'PostToolUse':
      case 'PostToolUseFailure':
        if (ev.stoppedTask) ended(list, tabId, [ev.stoppedTask]);
        if (!changes(ev.toolName)) return;
        for (const w of list) {
          const call = id && w.calls.get(id);
          if (call) {
            if (!call.started) begin([w], call); // no pasó por la espera: cuenta igual
            w.calls.delete(id);
          } else join(w, null); // sin número no se sabe de quién es
          // Lo que sigue en marcha: la orden en segundo plano o la llamada MCP que pasa a segundo plano.
          const left = ev.event === 'PostToolUse' ? narr.leftRunning || ev.backgroundTask || (ev.background ? id : null) : null;
          if (left) w.back.set(left, { owner: call ? call.owner : null, tab: tabId });
          w.dirty = true;
          if (w.users.size) later(w);
        }
        return;
      case 'SubagentStop':
        for (const w of list) for (const [key, call] of w.calls) if (call.tab === tabId && call.agent && call.agent === agent) w.calls.delete(key);
        return;
      case 'UserPromptSubmit':
      case 'Stop':
      case 'StopFailure':
      case 'Interrupted':
        if (agent) return;
        // Lo que ya ha terminado no cuenta desde la siguiente foto (en la que se hace ahora, sí).
        // Solo lo de esta pestaña: la lista de lo que sigue en marcha es de su sesión.
        if (ev.event === 'UserPromptSubmit') ended(list, tabId, ev.finishedTasks || []);
        if (ev.event === 'Stop' && Array.isArray(narr.running)) {
          for (const w of list) for (const [key, b] of w.back) if (b.tab === tabId && !narr.running.includes(key)) w.back.delete(key);
        }
        for (const w of list) {
          // Lo que no ha avisado de que termina (un permiso denegado, Esc) ya no está en marcha.
          for (const [key, call] of w.calls) if (call.tab === tabId && !call.agent) w.calls.delete(key);
          w.dirty = true;
          pump(w);
        }
        return;
      default:
    }
  }
  function ended(list, tabId, ids) {
    for (const w of list) for (const taskId of ids) if ((w.back.get(taskId) || {}).tab === tabId) w.back.delete(taskId);
  }

  // Una herramienta empieza de verdad (tras la espera): desde ahora, lo que cambie puede ser suyo.
  // La de edición apunta ya su archivo: puede que una foto lo vea cambiar antes de que avise.
  function begin(list, { owner, file }) {
    for (const w of list) {
      join(w, owner, !file);
      if (file) editing(w, file, owner);
      changed(w); // mientras corre, unas pruebas no se pueden dar por vigentes
    }
  }
  function started(tabId, toolUseId) {
    const id = toolUseId ? `${tabId} ${toolUseId}` : null;
    for (const w of near(tabId)) {
      const call = id && w.calls.get(id);
      if (!call || call.started) continue;
      call.started = true;
      begin([w], call);
    }
  }
  function editing(w, key, owner) {
    w.edits.set(key, new Set([...(w.edits.get(key) || []), owner]));
    if (w.span) w.span.edits.set(key, new Set([...(w.span.edits.get(key) || []), owner]));
  }
  // Ya cambiado (con su dueño), en cuanto lo dice la herramienta.
  function edited(tabId, key, name, owner) {
    for (const w of near(tabId)) {
      editing(w, key, owner);
      touch(w, key, name, true);
    }
  }
  // ¿Mira esta vigilancia la carpeta en la que trabaja la sesión?
  const covers = (w, dir) => Boolean(w.root) && (!dir || inside(keyOf(dir), keyOf(w.root)));
  // ¿Y ve de verdad lo que hay en ella? Una carpeta que se deja fuera (build, lo que git ignora) no.
  const observes = (w, dir) => {
    if (!covers(w, dir) || !dir || keyOf(dir) === keyOf(w.root)) return covers(w, dir);
    const top = keyOf(dir) + path.sep;
    for (const key of w.keys) if (key.startsWith(top)) return true;
    return false;
  };
  // ¿Hay algo que pueda cambiar archivos en marcha ahora mismo?
  const busy = (w) => [...w.calls.values()].some((c) => c.started);

  // Espera, como mucho `limit` ms, a que se haya mirado todo lo de antes. true si se ha podido.
  // fresh: antes de una orden, si hace un rato de la última foto, se hace otra (lo que se cambiara
  // a mano entre medias no es de la orden).
  function settled(tabId, { limit = SETTLE_MS, fresh = false } = {}) {
    const w = of(tabId);
    if (!w.root || w.state === 'off') return Promise.resolve(false);
    if (fresh && w.last && !w.span && now() - w.at > FRESH_MS) w.dirty = true;
    // La foto que lo cubre: la que se está haciendo, o la siguiente si ha cambiado algo después.
    const target = w.span ? w.seq + (w.dirty ? 1 : 0) : w.seq + (w.dirty || !w.last ? 1 : 0);
    if (w.done >= target && w.state === 'on') return Promise.resolve(true);
    pump(w);
    const began = performance.now();
    const waited = (gaveUp) => {
      w.stats.waits += 1;
      w.stats.waited += performance.now() - began;
      if (gaveUp) w.stats.timeouts += 1;
    };
    return new Promise((resolve) => {
      const waiter = { target, resolve: () => { clearTimeout(timer); waited(false); resolve(w.state === 'on' && w.done >= target); } };
      const timer = setTimeout(() => { w.waiters = w.waiters.filter((x) => x !== waiter); waited(true); resolve(false); }, limit);
      w.waiters.push(waiter);
    });
  }
  // Al abrir la ficha: si hace un rato que no se mira, se mira (por si ha cambiado algo a mano).
  function refresh(tabId) {
    const w = of(tabId);
    if (w.state !== 'on' || w.span || now() - w.at < REFRESH_MS) return;
    w.dirty = true;
    pump(w);
  }
  // Su proceso de Claude se ha cerrado: lo que tuviera en marcha, también lo de segundo plano.
  function exited(tabId) {
    for (const w of watches.values()) {
      for (const [id, call] of w.calls) if (call.tab === tabId) w.calls.delete(id);
      for (const [id, b] of w.back) if (b.tab === tabId) w.back.delete(id);
    }
  }
  // Una pestaña ya no tiene plan: si nadie más la usa, se deja de mirar la carpeta. closed: además,
  // la pestaña se cierra (lo suyo ya no avisará de que termina).
  function release(tabId, { closed = false } = {}) {
    if (closed) exited(tabId);
    for (const [key, w] of watches) {
      if (!w.users.delete(tabId) || w.users.size) continue;
      clearTimeout(w.timer);
      watches.delete(key);
      w.state = 'off';
      settle(w);
    }
  }

  return { of, open, event, started, edited, settled, refresh, release, exited, since, covers, observes, busy };
}

module.exports = { createWatches, changes, same, DOC };
