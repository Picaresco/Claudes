// Panel «Actividad»: lo que va haciendo Claude en cada pestaña, contado como lo contaría un
// compañero («Voy a mirar cómo se calcula el IVA», «Me ha fallado la prueba; pruebo otra
// forma», «Listo: …»).
//
// De los avisos de Claude Code (hooks.js) salen los pasos: cada herramienta que usa (leer,
// cambiar o crear un archivo, buscar, ejecutar un comando, mirar una web, llamar a un agente…),
// lo que falla, los agentes que terminan y el final del turno. Del registro de la conversación
// (transcript_path) sale lo que Claude escribe entre un paso y otro. Cada paso aparece al
// momento con unas palabras fijas, en gris, y la línea «ahora» dice lo que está haciendo en
// ese instante. Cada pocos segundos, Haiku (haiku.js) junta los pasos nuevos y los cuenta en
// una a tres frases sencillas, que sustituyen a las grises.
//
// Solo se le pregunta a Haiku con la actividad activada (rueda de opciones), aunque la columna
// esté oculta; desactivada, no gasta nada y los pasos se
// quedan con sus palabras fijas. Si Haiku falla varias veces seguidas, se descansa un rato.
//
// Las palabras fijas de cada paso están en narrator-steps.js; lo hecho en cada tarea y en cada
// paso (archivos cambiados, pruebas, agentes plegados), en narrator-facts.js.
const { REPORT } = require('./turns');
const fs = require('fs');
const path = require('path');
const { redact } = require('./netlog');
const { maskSecrets } = require('./secrets');
const { haikuArgs, command, resultText, jsonIn, createRunner } = require('./haiku');
const {
  oneLine, plain, clip, firstSentence, lowerFirst, norm, similar, fresh, shortName, commandLabel, describe, showables, seenFile,
} = require('./narrator-steps');
const { createFacts } = require('./narrator-facts');
const { deep: deepClaims } = require('./claims');

const MAX_ENTRIES = 150; // líneas que se guardan de cada pestaña
const GATHER = 1800; // ms desde el primer paso nuevo hasta preguntar, para juntar los que vienen seguidos
const MIN_GAP = 3000; // ms como mínimo entre dos preguntas de la misma pestaña
const MAX_STEPS = 40; // pasos por pregunta (si hay más, se cuentan los últimos)
const MAX_ASKS = 3; // preguntas a la vez entre todas las pestañas
const TIMEOUT = 40 * 1000;
const MAX_LINE = 160; // caracteres de cada línea (el panel enseña dos renglones; el resto, al pasar el ratón)
const FAILS_TO_PAUSE = 3; // fallos seguidos tras los que se deja de preguntar un rato
const PAUSE = 5 * 60 * 1000;
const TRANSCRIPT_MAX = 2 * 1024 * 1024; // lo que se lee como mucho del registro de una vez
const MERGE_MS = 20000; // pasos iguales seguidos (leer, buscar) se juntan en una línea
const MERGEABLE = new Set(['read', 'search']);
const WAITING = new Set(['permission_prompt', 'elicitation_dialog', 'agent_needs_input']);
// Herramientas que no comprueban nada por sí mismas (leer, editar, llevar el plan): no hace falta
// contárselas a quien contrasta lo que dice Claude al terminar (noteUse).
const QUIET_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'NotebookRead', 'TodoWrite',
  'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'ToolSearch', 'Skill', 'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode']);
// ms que se espera tras terminar antes de contrastar lo que dice (SuperPowers): si Claude sigue
// (una revisión de Codex que encuentra algo), se contrasta la respuesta que dé al terminar de verdad.
const CLAIMS_DELAY = 4000;

const SYSTEM = 'Eres un compañero que cuenta en voz alta, a alguien que no es programador, lo que está haciendo Claude (un asistente que programa) en su proyecto. Hablas como si fueras Claude, en primera persona, en español de España, con frases cortas, naturales y sin jerga. Respondes solo con JSON válido, sin texto alrededor.';
const ARGS = haikuArgs(SYSTEM);
// El tipo de cada línea que cuenta Haiku → el icono del panel.
const TYPES = {
  plan: 'plan', leer: 'read', buscar: 'search', crear: 'write', cambiar: 'edit', comando: 'command',
  pruebas: 'tests', web: 'web', agente: 'agent', fallo: 'fail', listo: 'done', otro: 'say',
};

// ── Registro de la conversación ──────────────────────────────────

// Lo nuevo del registro (JSONL) desde `offset`: [{ type: 'text', text } | { type: 'tool', id }]
// de los mensajes de Claude (no de sus agentes), y hasta dónde se ha leído (solo líneas enteras).
function readTranscript(file, offset) {
  let size;
  try { size = fs.statSync(file).size; } catch { return { items: [], offset }; }
  let from = size < offset ? 0 : offset; // se ha rehecho: desde el principio
  if (size === from) return { items: [], offset: from };
  const skipFirst = size - from > TRANSCRIPT_MAX;
  if (skipFirst) from = size - TRANSCRIPT_MAX;
  const buf = Buffer.alloc(size - from);
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    fs.readSync(fd, buf, 0, buf.length, from);
  } catch { return { items: [], offset }; } finally { if (fd !== null) try { fs.closeSync(fd); } catch { /* ya cerrado */ } }
  const end = buf.lastIndexOf(0x0a);
  if (end < 0) return { items: [], offset: from };
  const lines = buf.subarray(0, end + 1).toString('utf8').split('\n');
  if (skipFirst) lines.shift();
  const items = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (!entry || entry.type !== 'assistant' || entry.isSidechain || !entry.message || !Array.isArray(entry.message.content)) continue;
    for (const block of entry.message.content) {
      if (block && block.type === 'text' && typeof block.text === 'string' && block.text.trim()) items.push({ type: 'text', text: block.text.slice(0, 3000) });
      else if (block && block.type === 'tool_use' && typeof block.id === 'string') items.push({ type: 'tool', id: block.id });
    }
  }
  return { items, offset: from + end + 1 };
}

// ── Haiku ────────────────────────────────────────────────────────

function buildPrompt({ request, recent, steps, final }) {
  const late = steps.filter((s) => s.late).slice(-4);
  const fresh = steps.filter((s) => !s.late);
  const shown = fresh.slice(-MAX_STEPS);
  const before = fresh.length - shown.length;
  return [
    request ? `Lo que ha pedido el usuario: «${request}»` : 'No se sabe qué ha pedido el usuario.',
    '',
    recent.length ? `Lo último que ya le has contado:\n${recent.map((r) => `- ${r}`).join('\n')}` : 'Aún no le has contado nada de esta tarea.',
    '',
    late.length ? `Esto lo escribió Claude antes de pasos que ya le has contado (no lo cuentes otra vez; úsalo solo si aclara algo nuevo):\n${late.map((s) => `- «${clip(plain(s.text), 300)}»`).join('\n')}\n` : '',
    `Lo que ha pasado desde entonces, en orden${before ? ` (antes hubo ${before} pasos más)` : ''}:`,
    ...shown.map((s, n) => `${n + 1}. ${s.agent ? `[un agente «${s.agent}» que trabaja para Claude] ` : ''}${s.info}`),
    '',
    'Cuéntaselo en una línea por cada idea distinta (1 a 3; si los pasos son parecidos, basta una). Cada línea es una sola frase corta, de 12 palabras como mucho (tiene que caber en dos renglones de un panel estrecho), como un compañero que va contando lo que hace: lo que vas a hacer y para qué, lo que has encontrado, si algo ha fallado y qué vas a probar en su lugar. Nombra los archivos y las webs por su nombre corto, sin rutas. Sin jerga: di «las pruebas» y no «npm test», y no expliques comandos. No inventes nada que no esté en los pasos ni repitas lo que ya le has contado, aunque sea con otras palabras.',
    final ? 'Con esto la tarea ha terminado: cuenta el resultado en una sola línea que empiece por «Listo:» (o por «No he podido…» si no lo ha conseguido). Añade otra antes solo si Claude avisa expresamente de un problema o de algo que ha quedado pendiente.' : '',
    'Responde solo con este JSON: {"lineas": [{"tipo": "…", "texto": "…"}]}. «tipo» es uno de: plan, leer, buscar, crear, cambiar, comando, pruebas, web, agente, fallo, listo, otro.',
  ].filter((line, n, all) => line || all[n - 1]).join('\n');
}

// Lo que contesta Claude Code: [{ kind, text }] o null si no se entiende.
function parseLines(stdout) {
  const answer = jsonIn(resultText(stdout));
  if (!answer || !Array.isArray(answer.lineas)) return null;
  return answer.lineas.slice(0, 4).map((line) => {
    const text = typeof line === 'string' ? line : line && typeof line === 'object' ? line.texto : null;
    if (typeof text !== 'string' || !plain(text)) return null;
    const kind = line && typeof line === 'object' && TYPES[String(line.tipo || '').toLowerCase()];
    return { kind: kind || (/^listo\b/i.test(plain(text)) ? 'done' : 'say'), text: clip(redact(plain(text)), MAX_LINE) };
  }).filter(Boolean);
}

// ── El narrador ──────────────────────────────────────────────────

// tabs: lo que se sabe de cada pestaña (su carpeta) · send(canal, …): a la interfaz ·
// findClaude(), env(cuenta), workDir(): cómo lanzar Haiku (haiku.js), con la cuenta con la que se
// hizo lo que se cuenta (tabs.get(id).profile al recogerlo) · open: si el panel está abierto ·
// run(cmd, entrada, cuenta): sustituye al lanzamiento real (pruebas) ·
// gather, gap: esperas (ms).
// La pasada final de SuperPowers en una frase (lo que se ve al pasar el ratón por la tarjeta).
function passText(pass) {
  const tests = {
    ok: 'pruebas pasadas', partial: 'solo una parte de las pruebas', launched: 'pruebas en segundo plano, sin resultado', failing: 'pruebas que fallan',
    pending: 'cambios sin probar', none: 'sin pruebas que pasar', unknown: 'pruebas sin saber',
  }[pass.tests] || 'pruebas sin saber';
  const shots = {
    ok: `${pass.captured} captura${pass.captured === 1 ? '' : 's'}`,
    partial: `capturas a medias (falta ${(pass.lacking || []).join(' y ') || 'algún tamaño'})`,
    missing: 'algo visual sin capturas después del cambio', skip: 'nada visual',
  }[pass.captures] || '';
  const codex = { running: 'Codex revisa', clean: 'Codex sin objeciones', found: `Codex: ${pass.found || 0} posibles problemas`, nothing: 'Codex sin cambios que revisar', none: 'Codex no ha podido revisar', off: 'sin Codex' }[pass.codex] || '';
  const repro = { ok: 'fallo reproducido antes del arreglo', missing: 'fallo sin reproducir antes del arreglo' }[pass.repro] || '';
  const said = {
    running: 'contrastando lo que dice', ok: 'lo que dice cuadra', found: `${(pass.claimItems || []).length} afirmaciones sin respaldo`, none: 'sin contrastar lo que dice',
  }[pass.claims] || '';
  return `Pasada final de SuperPowers: ${[tests, shots, repro, codex, said].filter(Boolean).join(' · ')}`;
}

function createNarrator({
  tabs, send, log = () => {}, findClaude, env, workDir, enabled = true, now = Date.now, run = null, gather = GATHER, gap = MIN_GAP,
  claimsDelay = CLAIMS_DELAY,
}) {
  const runner = createRunner({ env, workDir, timeout: TIMEOUT });
  const exec = run || runner.run;
  const states = new Map();
  const queued = new Set();
  let isOn = Boolean(enabled); // la actividad, activada en la rueda de opciones
  let asking = 0;
  let fails = 0;
  let pausedUntil = 0;
  let epoch = 0; // cambia al cerrar el panel: lo que contestara Haiku después ya no vale

  const haikuOn = () => isOn && now() >= pausedUntil;
  // La cuenta con la que trabaja ahora la sesión de esa pestaña. Se apunta en cada paso al recogerlo:
  // cuando por fin se le pregunta a Haiku, la pestaña puede haberse reiniciado con otra.
  const accountOf = (tabId) => (tabs.get(tabId) || {}).profile || null;
  const state = (tabId) => {
    if (!states.has(tabId)) {
      states.set(tabId, {
        entries: [], seq: 0, now: null, pending: [], firstAt: 0, asking: false, lastAsk: 0, timer: null, hurry: false,
        transcript: { file: null, offset: 0 }, tools: new Map(), lastWait: 0,
        turn: 0, turns: new Map(), // cada tarea (cada mensaje del usuario): su petición y lo ya contado de ella
        reviewing: null, // la respuesta final, mientras Codex revisa antes de dar la tarea por terminada
        agents: new Map(), // agentes trabajando ahora: id → tipo
        known: new Map(), // agentes que se han visto empezar (los de otros, como el de un plugin, no se cuentan)
        seenTools: new Set(), // herramientas que ya tienen su paso (para saber si un texto llega tarde)
        finals: [], // las últimas respuestas finales (llegan con Stop; en el registro, a veces más tarde)
        offered: new Set(), // lo que ya se ha ofrecido abrir («Pincha aquí»)
        looked: new Map(), // lo que ya tiene su miniatura en esta tarea («turno|ruta» → true)
        // Cada tarea (turno): lo pedido, cuándo empezó y acabó, cómo, y lo hecho (archivos
        // cambiados con sus líneas, pruebas, capturas, imágenes). Aunque Haiku resuma o se
        // recorten líneas, el resumen sale de aquí. Las 12 últimas.
        turnInfo: new Map(),
        agentRuns: new Map(), // id del agente → su trabajo, plegado en el paso que lo lanzó
        launchers: [], // pasos «Llamando a un agente» que aún no tienen agente
        cwd: null, // la carpeta de trabajo de la sesión (para las rutas relativas)
        agentDoneAt: 0, // cuándo terminó el último agente (su informe llega después como mensaje)
      });
    }
    return states.get(tabId);
  };

  const snapshot = (st) => ({
    entries: st.entries.slice(-MAX_ENTRIES).map(({ id, at, kind, text, src, pending, link, pass, turn, facts }) => {
      const data = factsView(st, facts);
      return { id, at, kind, text, src, pending, turn: turn || 0, ...(link ? { link } : {}), ...(pass ? { pass: { ...pass } } : {}), ...(data ? { facts: data } : {}) };
    }),
    tasks: [...st.turnInfo.values()].map((t) => taskView(st, t)),
    now: st.now,
    enabled: isOn,
  });
  // A la interfaz, una vez por vuelta aunque cambien varias cosas seguidas.
  function changed(tabId) {
    if (queued.has(tabId)) return;
    queued.add(tabId);
    setImmediate(() => {
      queued.delete(tabId);
      const st = states.get(tabId);
      if (st) send('activity:update', tabId, snapshot(st));
    });
  }

  // La línea «ahora» solo mientras Claude trabaja en un turno (un agente en segundo plano que
  // acaba después no la vuelve a encender).
  function setNow(st, kind, text) {
    if (!text) { st.now = null; return; }
    if (!st.busy) return;
    if (st.now && st.now.text === text) return; // sigue igual: se conserva desde cuándo
    st.now = { kind, text, since: now() };
  }
  // Sin herramienta en marcha, piensa (y quizá tiene agentes trabajando en paralelo).
  function idleNow(st) {
    const running = [...st.tools.values()].pop();
    if (running) setNow(st, running.d.kind, withAgent(running.agent, running.d.wait || running.d.show));
    else if (st.agents.size) setNow(st, 'think', `Pensando… (${st.agents.size === 1 ? `el agente «${[...st.agents.values()][0]}» trabaja` : `${st.agents.size} agentes trabajan`} en paralelo)`);
    else setNow(st, 'think', 'Pensando…');
  }
  const remember = (map, key, value, max = 300) => {
    map.set(key, value);
    if (map.size > max) map.delete(map.keys().next().value);
  };
  const withAgent = (agent, text) => (agent ? `Agente «${agent}»: ${lowerFirst(text)}` : text);

  function trim(st) {
    while (st.entries.length > MAX_ENTRIES) {
      const old = st.entries.findIndex((e) => !e.pending);
      if (old < 0) break;
      st.entries.splice(old, 1);
    }
  }

  // Lo hecho en cada tarea y en cada paso, y el trabajo de los agentes (narrator-facts.js).
  const { factsView, taskView, mergeFacts, closeTurn, addDiff, addShell, addTests, agentRun, agentStep } = createFacts({ now, remember, trim });

  // Un paso nuevo: su línea gris al momento y, con la actividad activada, a la cola de Haiku.
  // `late`: un texto de Claude que llega cuando lo que le sigue ya se ha contado: solo le
  // sirve a Haiku de contexto, sin línea propia.
  function addStep(tabId, st, d, { before = null } = {}) {
    const step = { ...d, id: ++st.seq, at: now(), turn: st.turn, account: accountOf(tabId) };
    const narrate = haikuOn();
    if (step.toolUseId) { st.seenTools.add(step.toolUseId); if (st.seenTools.size > 500) st.seenTools.delete(st.seenTools.values().next().value); }
    if (step.late && !narrate) return step;
    if (narrate) {
      const at = before === null ? -1 : st.pending.indexOf(before);
      if (at >= 0) st.pending.splice(at, 0, step); else st.pending.push(step);
    }
    if (step.late) return step;
    const text = withAgent(step.agent, step.show);
    const last = st.entries[st.entries.length - 1];
    if (before === null && last && last.src === 'local' && !last.sealed && last.pending === narrate && MERGEABLE.has(step.kind)
      && last.kind === step.kind && last.verb === step.verb && last.agent === step.agent && step.item && step.at - last.at < MERGE_MS) {
      if (!last.items.includes(step.item)) last.items.push(step.item);
      last.steps.push(step.id);
      const more = last.items.length - 3;
      last.text = withAgent(step.agent, `${step.verb} ${last.items.slice(0, 3).join(', ')}${more > 0 ? ` y ${more} más` : ''}`);
      if (step.kind === 'read') mergeFacts(last, { files: [step.item] }); // los archivos leídos, como etiquetas
    } else {
      const entry = {
        id: `p${tabId.slice(0, 8)}-${step.id}`, at: step.at, kind: step.kind, text, src: 'local', pending: narrate,
        steps: [step.id], verb: step.verb, items: step.item ? [step.item] : [], agent: step.agent, turn: step.turn,
        ...(step.kind === 'read' && step.item ? { facts: { files: [step.item] } } : {}),
      };
      const at = before === null ? -1 : st.entries.findIndex((e) => e.steps.includes(before.id));
      if (at >= 0) st.entries.splice(at, 0, entry); else st.entries.push(entry);
    }
    trim(st);
    if (narrate) {
      if (!st.firstAt) st.firstAt = step.at;
      schedule(tabId, st);
    }
    return step;
  }

  function schedule(tabId, st) {
    if (!st.pending.length || st.asking) return;
    const wait = st.hurry ? st.lastAsk + 800 - now() : Math.max(st.firstAt + gather, st.lastAsk + gap) - now();
    clearTimeout(st.timer);
    st.timer = setTimeout(() => { ask(tabId).catch((err) => log(`Actividad: ${err.message}`)); }, Math.max(0, wait));
  }

  // Lo que Claude ha escrito desde el último aviso. Al empezar un turno solo se avanza (lo
  // anterior ya se contó). Cada texto va delante de la herramienta que lo sigue, si aún no se ha contado.
  function pullTranscript(tabId, st, file, { skip = false } = {}) {
    if (!file) return;
    if (st.transcript.file !== file) {
      // Primera vez (o conversación nueva): desde el final, salvo que el archivo esté recién creado.
      let size = 0;
      try { size = fs.statSync(file).size; } catch { /* aún no existe */ }
      st.transcript = { file, offset: skip ? size : size < 4096 ? 0 : size };
      if (skip || size >= 4096) return;
    }
    const { items, offset } = readTranscript(file, st.transcript.offset);
    st.transcript.offset = offset;
    if (skip) return;
    for (const item of items) if (item.type === 'text') offerLinks(tabId, st, item.text);
    let held = [];
    for (const item of items) {
      // Una respuesta final que ya llegó con Stop no se cuenta otra vez.
      if (item.type === 'text' && st.finals.some((f) => f.includes(norm(item.text).slice(0, 200)))) continue;
      if (item.type === 'text') { held.push(item.text); continue; }
      if (!held.length) continue;
      const tool = st.pending.find((s) => s.toolUseId === item.id);
      const late = !tool && st.seenTools.has(item.id);
      for (const text of held) addStep(tabId, st, { ...sayStep(text), late }, { before: tool || null });
      held = [];
    }
    for (const text of held) addStep(tabId, st, sayStep(text));
  }
  // «Pincha aquí para ver la imagen x.png»: una línea propia (Haiku no la sustituye), una vez por cosa.
  // Las webs, solo de la respuesta final: lo que Claude cita de pasada mientras trabaja no se ofrece.
  function offerLinks(tabId, st, text, { urls = false } = {}) {
    const tab = tabs.get(tabId) || {};
    for (const item of showables(text, { folder: tab.folder || null, cwd: st.cwd || tab.folder || null, urls })) {
      const key = item.target.toLowerCase();
      if (st.offered.has(key)) continue;
      st.offered.add(key);
      if (st.offered.size > 300) st.offered.delete(st.offered.values().next().value);
      st.entries.push({
        id: `l${tabId.slice(0, 8)}-${++st.seq}`, at: now(), kind: 'link', text: `Pincha aquí para ver ${item.what} ${item.name}`,
        src: 'link', pending: false, steps: [], items: [], link: { target: item.target }, turn: st.turn,
      });
      trim(st);
    }
  }
  const sayStep = (text) => ({ kind: 'say', show: firstSentence(text), info: `Claude escribe: «${clip(plain(text), 600)}»`, text });

  // La imagen que ha mirado, con su miniatura: una línea propia que Haiku no sustituye, una vez
  // por tarea e imagen.
  // Un aviso de ClaudHome (no un paso de Claude): una línea fija que Haiku no sustituye.
  function addNotice(st, kind, text) {
    st.seq += 1;
    st.entries.push({ id: `n${st.seq}-${now()}`, at: now(), kind, text: clip(text, 220), src: 'local', pending: false, steps: [], items: [], turn: st.turn });
    trim(st);
  }
  function addLook(st, turn, key, entry) {
    if (st.looked.has(key)) return false;
    remember(st.looked, key, true);
    st.seq += 1;
    st.entries.push({ id: `v${st.seq}-${now()}`, at: now(), src: 'seen', pending: false, steps: [], items: [], turn, ...entry });
    trim(st);
    return true;
  }
  // Para el contraste de lo que dice Claude al terminar (claims.js, con SuperPowers): las órdenes de
  // la terminal de la tarea, con cómo acabaron, y las demás herramientas que no son de leer, editar
  // ni llevar el plan. Sin ellas, cualquier comprobación que no fuera la batería de pruebas salía
  // como «sin respaldo».
  function noteUse(t, tool, input, failed) {
    if (!t || !t.commands || typeof tool !== 'string') return;
    if (tool === 'Bash' || tool === 'PowerShell') {
      const command = oneLine(input && input.command);
      if (!command) return;
      t.commands.push({ command: clip(command, 160), failed: Boolean(failed) });
      if (t.commands.length > 80) t.commands.shift();
    } else if (!QUIET_TOOLS.has(tool)) {
      // Cuántas veces, y cuántas de ellas acabaron con error: abrir el navegador y que falle no es
      // haberlo comprobado.
      const use = t.tools.get(tool) || { times: 0, failed: 0 };
      use.times += 1;
      if (failed) use.failed += 1;
      t.tools.set(tool, use);
      if (t.tools.size > 40) t.tools.delete(t.tools.keys().next().value);
    }
  }
  function looked(st, tool, input, ctx, turn) {
    if (tool !== 'Read' || !input || typeof input !== 'object') return;
    const file = seenFile(input.file, ctx);
    if (file && addLook(st, turn, `${turn}|${file.toLowerCase()}`, { kind: 'read', text: path.basename(file), link: { target: file } })) {
      const t = st.turnInfo.get(turn);
      if (t) t.images += 1;
    }
  }

  // El final del turno ya llega entero con Stop: si también estaba en el registro (entero o
  // en trozos), se quita.
  function dropSaid(st, last) {
    if (!last) return;
    const whole = norm(last);
    const gone = new Set(st.pending.filter((s) => s.kind === 'say' && norm(s.text).length >= 8 && whole.includes(norm(s.text).slice(0, 200))).map((s) => s.id));
    if (!gone.size) return;
    st.pending = st.pending.filter((s) => !gone.has(s.id));
    st.entries = st.entries.filter((e) => !(e.pending && e.steps.every((id) => gone.has(id))));
  }

  async function ask(tabId) {
    const st = states.get(tabId);
    if (!st || st.asking || !st.pending.length) return;
    if (!haikuOn()) { settle(st); changed(tabId); return; }
    if (asking >= MAX_ASKS) { st.timer = setTimeout(() => { ask(tabId).catch(() => {}); }, 700); return; }
    const tab = tabs.get(tabId) || {};
    // Una pregunta, una tarea (y una cuenta): los pasos de la anterior no se mezclan con los de la siguiente.
    const { turn, account } = st.pending[0];
    let cut = st.pending.findIndex((s) => s.turn !== turn || s.account !== account);
    if (cut < 0) cut = st.pending.length;
    const batch = st.pending.splice(0, cut);
    st.firstAt = st.pending.length ? st.pending[0].at : 0;
    if (batch.every((s) => s.late)) { schedule(tabId, st); return; } // solo contexto de lo ya contado
    const ids = new Set(batch.map((s) => s.id));
    for (const e of st.entries) if (e.pending && e.steps.some((id) => ids.has(id))) e.sealed = true;
    const final = batch.some((s) => s.kind === 'done' || s.kind === 'error');
    const ctx = st.turns.get(turn) || { request: '', recent: [] };
    st.hurry = false;
    st.asking = true;
    st.lastAsk = now();
    asking += 1;
    const mine = epoch;
    const started = Date.now();
    let lines = null;
    try {
      const exe = findClaude();
      if (exe) {
        // Lo que parezca una clave, tapado (aunque ya lo tenga la conversación de Claude).
        const question = maskSecrets(buildPrompt({ request: ctx.request, recent: ctx.recent, steps: batch, final }));
        const { code, stdout } = await exec(command(exe, ARGS), question, account); // con la cuenta de esos pasos
        lines = code === 0 ? parseLines(stdout) : null;
        if (lines) lines = fresh(lines, ctx.recent, batch.filter((s) => !s.late).length);
      }
    } catch { lines = null; }
    asking -= 1;
    st.asking = false;
    if (states.get(tabId) !== st) return; // la pestaña se ha cerrado
    if (mine !== epoch) { schedule(tabId, st); return; } // se ha cerrado el panel mientras tanto: no vale
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (lines === null) {
      fails += 1;
      log(`Actividad de «${tab.name || tabId}»: Haiku no ha contestado (${seconds} s); se quedan los pasos tal cual`);
      if (fails >= FAILS_TO_PAUSE) {
        pausedUntil = now() + PAUSE;
        fails = 0;
        log(`Actividad: Haiku ha fallado ${FAILS_TO_PAUSE} veces seguidas; se le deja descansar ${PAUSE / 60000} min`);
      }
    } else {
      fails = 0;
      log(`Actividad de «${tab.name || tabId}»: ${batch.length} pasos → ${lines.length} líneas (${seconds} s)`);
    }
    apply(st, ids, lines);
    if (lines && lines.length) ctx.recent = [...ctx.recent, ...lines.map((l) => l.text)].slice(-5);
    changed(tabId);
    schedule(tabId, st);
  }

  // Las líneas de Haiku ocupan el sitio de las grises que cuentan (si no tiene nada nuevo que
  // contar, las grises se van sin más); si no ha contestado, se quedan las grises.
  function apply(st, ids, lines) {
    const mine = (e) => e.steps.some((id) => ids.has(id));
    if (!lines) {
      for (const e of st.entries) if (mine(e)) e.pending = false;
      return;
    }
    const first = st.entries.findIndex(mine);
    const replaced = st.entries.filter(mine);
    const at = now();
    const turn = replaced.length ? replaced[0].turn : st.turn;
    const fresh = lines.map((l, n) => ({ id: `h${at}-${st.seq}-${n}`, at, kind: l.kind, text: l.text, src: 'haiku', pending: false, steps: [], items: [], turn }));
    // Cada línea de Haiku hereda los pasos y los datos de las grises que cuenta (la del mismo
    // tipo o, si no la hay, la primera que no sea el «Listo»): así lo que llegue después (el
    // resultado de unas pruebas, el trabajo de un agente) encuentra su línea. Si Haiku no ha
    // dicho nada que las recoja, se queda la gris que lleva datos o los espera.
    const kindOf = (k) => (k === 'write' ? 'edit' : k);
    const stay = new Set();
    for (const old of replaced) {
      const target = fresh.find((l) => kindOf(l.kind) === kindOf(old.kind)) || fresh.find((l) => l.kind !== 'done');
      if (target) {
        target.steps.push(...old.steps);
        mergeFacts(target, old.facts);
      } else if (old.facts || ['tests', 'edit', 'write', 'agent'].includes(old.kind)) {
        old.pending = false;
        stay.add(old);
      }
    }
    const kept = st.entries.filter((e) => !mine(e) || stay.has(e));
    // En el sitio de la primera línea gris que cuentan (o al final, si no tenían ninguna).
    const pos = first < 0 ? kept.length : st.entries.slice(0, first).filter((e) => !mine(e) || stay.has(e)).length;
    st.entries = [...kept.slice(0, pos), ...fresh, ...kept.slice(pos)];
    trim(st);
  }

  // Sin Haiku: lo que esperaba se queda con sus palabras fijas.
  function settle(st) {
    clearTimeout(st.timer);
    st.pending = [];
    st.firstAt = 0;
    for (const e of st.entries) e.pending = false;
  }

  // Un aviso de Claude Code (el mismo objeto que hooks.js da al reparto, hook-routes.js, con `narr`).
  function event(tabId, ev) {
    if (!ev || typeof ev.event !== 'string') return;
    const st = state(tabId);
    const n = ev.narr || {};
    const tab = tabs.get(tabId) || {};
    const ctx = { folder: tab.folder || null, cwd: ev.cwd || tab.folder || null };
    const agent = n.agentId ? (n.agentType || 'agente') : null;
    if (ev.cwd && !agent) st.cwd = ev.cwd;
    if (n.transcript && !agent) pullTranscript(tabId, st, n.transcript, { skip: ev.event === 'UserPromptSubmit' });
    switch (ev.event) {
      case 'UserPromptSubmit': {
        const said = ev.request || ev.prompt || '';
        // No lo ha escrito el usuario: el informe de un agente que trabajaba en segundo plano o el
        // aviso de una tarea que ha terminado, que Claude Code le pasa a Claude como un mensaje.
        const system = REPORT.exec(said); // turns.js
        if (system) {
          const body = clip(plain(said.replace(/<[^>]*>/g, ' ').replace(/\[[^\]]*\]/g, ' ')), 600);
          const agentReport = /agent/i.test(system[1]);
          // El informe de un agente que acaba de terminar ya se contó con su final (SubagentStop).
          if (!(agentReport && now() - st.agentDoneAt < 20000)) addStep(tabId, st, agentReport
            ? { kind: 'agent', show: 'Le llega el informe de un agente', info: `Le llega el informe final de un agente que trabajaba en segundo plano: «${body}»` }
            : { kind: 'tool', show: 'Le llega un aviso', info: `Le llega un aviso automático (no del usuario): «${body}»` });
          st.busy = true;
          setNow(st, 'think', 'Pensando…');
          break;
        }
        if (st.pending.length && !st.asking) { clearTimeout(st.timer); ask(tabId).catch(() => {}); } // lo que quedara, con su petición
        st.turn += 1;
        st.turns.set(st.turn, { request: clip(said, 300), recent: [] });
        for (const old of st.turns.keys()) if (old < st.turn - 2) st.turns.delete(old);
        st.reviewing = null;
        st.passEntry = null; // la pasada final es de cada turno
        st.tools.clear();
        st.agents.clear();
        remember(st.turnInfo, st.turn, {
          id: st.turn, request: clip(said, 300), startedAt: now(), endedAt: null, state: 'running', files: new Map(), tests: null, captures: 0, images: 0,
          commands: [], tools: new Map(), // para el contraste de lo que dice al terminar (noteUse)
        }, 12);
        if (oneLine(said)) {
          st.entries.push({ id: `u${tabId.slice(0, 8)}-${++st.seq}`, at: now(), kind: 'user', text: clip(said, 160), src: 'user', pending: false, steps: [], items: [], turn: st.turn });
          trim(st);
        }
        st.busy = true;
        setNow(st, 'think', 'Pensando…');
        break;
      }
      case 'PreToolUse': {
        const d = describe(ev.toolName, n.input, ctx);
        if (!d) break;
        if (agent) remember(st.known, n.agentId, agent);
        else st.busy = true; // Claude trabaja (también si la app se abrió a mitad de un turno)
        setNow(st, d.kind, withAgent(agent, d.show));
        // Lo que hace un agente no tiene línea propia ni se le cuenta a Haiku: se suma al paso
        // que lo lanzó (se ve al desplegarlo). Haiku sí cuenta que empieza y lo que informa.
        const run = agent ? agentRun(st, n.agentId, agent) : null;
        let stepId = null;
        if (run) agentStep(st, run, d.show);
        else stepId = addStep(tabId, st, { ...d, agent, toolUseId: ev.toolUseId || null }).id;
        if (ev.toolUseId) st.tools.set(ev.toolUseId, { d, agent, tool: ev.toolName, input: n.input, stepId, turn: run ? run.turn : st.turn });
        if (!agent && (ev.toolName === 'Agent' || ev.toolName === 'Task')) {
          st.launchers = [...st.launchers, { stepId, type: String((n.input && n.input.agent) || '').toLowerCase(), turn: st.turn, at: now(), claimed: false }].slice(-20);
        }
        break;
      }
      case 'PostToolUse':
      case 'PostToolUseFailure': {
        // Sin identificador (aviso grande y cortado): la más antigua de esa herramienta.
        let key = ev.toolUseId && st.tools.has(ev.toolUseId) ? ev.toolUseId : null;
        if (!key) for (const [k, v] of st.tools) if (v.tool === ev.toolName && v.agent === agent) { key = k; break; }
        const running = key ? st.tools.get(key) : null;
        if (key) st.tools.delete(key);
        // Lo de este mismo paso (no el de otro parecido): su ruta, su línea y su tarea.
        const exact = running && key === ev.toolUseId ? running : null;
        const turnId = exact ? exact.turn : st.turn;
        noteUse(st.turnInfo.get(turnId), ev.toolName, ev.toolInput, ev.event === 'PostToolUseFailure');
        if (ev.event === 'PostToolUse') {
          const input = n.input && n.input.file ? n.input : exact ? exact.input : null;
          looked(st, ev.toolName, input, ctx, turnId);
          if (n.diff && input && input.file) addDiff(st, turnId, exact, input.file, n.diff, ctx);
        }
        if (exact && exact.d.kind === 'tests' && n.tests) addTests(st, turnId, exact, n.tests);
        if (ev.event === 'PostToolUseFailure') {
          const d = running ? running.d : describe(ev.toolName, n.input, ctx);
          const run = agent ? st.agentRuns.get(n.agentId) : null;
          if (d && run) agentStep(st, run, `No ha salido: ${lowerFirst(d.show)}`, true);
          else if (d) {
            const why = n.interrupted ? 'lo ha parado el usuario' : clip(redact(n.error || ''), 300) || 'sin detalle';
            addStep(tabId, st, { kind: 'fail', show: `No ha salido: ${lowerFirst(d.show)}`, info: `FALLA el paso «${d.info}»: ${why}`, agent });
          }
          // La misma orden ha fallado tres veces seguidas: ClaudHome le pide parar (loops.js).
          if (ev.loopAsk) addNotice(st, 'wait', `ClaudHome le pide parar y pensar: ${d ? lowerFirst(d.show) : 'la misma orden'} ha fallado 3 veces seguidas`);
        }
        idleNow(st);
        break;
      }
      case 'SubagentStart':
        if (n.agentId) {
          st.agents.set(n.agentId, n.agentType || 'agente');
          remember(st.known, n.agentId, n.agentType || 'agente');
          if (!st.agentStarts) st.agentStarts = new Map();
          remember(st.agentStarts, n.agentId, now(), 30); // su trabajo empieza a contar desde aquí
        }
        idleNow(st);
        break;
      case 'SubagentStop': {
        // Solo los agentes que se han visto trabajar, y una vez (otros, como el que vigila
        // por el plugin «You should know», también avisan al acabar).
        const type = st.known.get(n.agentId);
        st.agents.delete(n.agentId);
        const run = st.agentRuns.get(n.agentId);
        if (run && !run.endedAt) run.endedAt = now();
        if (type) {
          st.known.delete(n.agentId);
          st.agentDoneAt = now();
          addStep(tabId, st, { kind: 'agent', show: `El agente «${type}» ha terminado`, info: `El agente «${type}» termina${n.last ? ` y le cuenta a Claude: «${clip(plain(n.last), 500)}»` : ''}`, agent: null });
        }
        idleNow(st);
        break;
      }
      case 'PermissionRequest':
      case 'Notification': {
        if (ev.event === 'Notification' && !WAITING.has(ev.notificationType)) break;
        const permission = ev.event === 'PermissionRequest' || ev.notificationType === 'permission_prompt';
        setNow(st, 'wait', permission ? 'Esperando tu permiso' : 'Esperando tu respuesta');
        if (now() - st.lastWait > 5000) {
          addStep(tabId, st, { kind: 'wait', show: permission ? 'Te pide permiso para seguir' : 'Espera tu respuesta', info: permission ? `Se para a pedir permiso al usuario${ev.toolName ? ` para usar ${ev.toolName}` : ''}` : 'Se para a esperar una respuesta del usuario', agent });
        }
        st.lastWait = now();
        break;
      }
      case 'Stop': {
        if (ev.testFacts) st.testFacts = ev.testFacts; // lo último visto de las pruebas (para contrastar lo que dice)
        if (ev.superAsk) {
          addStep(tabId, st, { kind: 'power', show: 'SuperPowers le pide la pasada final antes de terminar', info: 'ClaudHome no le deja terminar todavía: SuperPowers le pide la pasada final (pasar las pruebas, repasar lo pedido punto por punto y, si ha cambiado algo que se ve, revisarlo con capturas)' });
          setNow(st, 'power', 'Pasada final de SuperPowers');
          break;
        }
        if (ev.superPass) addPass(tabId, st, ev.superPass);
        if (ev.testsAsk) {
          addStep(tabId, st, { kind: 'tests', show: 'ClaudHome le pide repasar las pruebas antes de terminar', info: 'ClaudHome no le deja terminar todavía: le pide que pase las pruebas (o que arregle las que fallan) antes de acabar' });
          setNow(st, 'think', 'Pensando…');
          break;
        }
        if (ev.claimAsk) {
          addStep(tabId, st, { kind: 'tests', show: 'ClaudHome le pide revisarlo: dice que las pruebas pasan y la última vez fallaron', info: 'ClaudHome no le deja terminar todavía: en su respuesta dice que las pruebas pasan, pero la última vez que las pasó fallaron; le pide que lo compruebe o que lo cuente bien' });
          setNow(st, 'think', 'Pensando…');
          break;
        }
        // Lo que dice no cuadra con lo visto (sin retenerle): un aviso fijo, que Haiku no cuenta.
        if (ev.claimWarn) addNotice(st, 'error', `Ojo: ${ev.claimWarn}`);
        if (ev.reviewing) {
          // Si Codex no encuentra nada (o no puede revisar), esta parada es la final: se guarda
          // la respuesta hasta saberlo (review()).
          st.reviewing = { last: n.last || null };
          addStep(tabId, st, { kind: 'codex', show: 'Codex revisa los cambios', info: 'Antes de dar la tarea por terminada, Codex (otro asistente) revisa los cambios' });
          setNow(st, 'codex', 'Codex revisa los cambios');
          break;
        }
        finish(tabId, st, n.last);
        break;
      }
      case 'PreCompact':
        addStep(tabId, st, { kind: 'plan', show: 'Resumiendo la conversación para hacer sitio', info: 'Resume la conversación para hacer sitio (se le está llenando la memoria)' });
        setNow(st, 'think', 'Resumiendo la conversación…');
        break;
      case 'Interrupted': { // lo ha parado el usuario (hook Interrupt o interrupted.js), otra sesión o el sistema
        if (!st.busy) break;
        const mine = !ev.by || ev.by === 'user';
        addStep(tabId, st, { kind: 'wait', show: mine ? 'Lo has parado' : 'Se ha parado', info: mine ? 'El usuario para a Claude antes de que termine' : 'Claude se para antes de terminar (no lo has parado tú)' });
        closeTurn(st, 'stopped');
        st.reviewing = null;
        st.tools.clear();
        st.busy = false;
        setNow(st, null, null);
        st.hurry = true;
        schedule(tabId, st);
        break;
      }
      case 'StopFailure':
        addStep(tabId, st, { kind: 'error', show: 'Se ha detenido por un error', info: 'Se detiene por un error del servicio de Anthropic' });
        closeTurn(st, 'error');
        st.tools.clear();
        st.busy = false;
        setNow(st, null, null);
        st.hurry = true;
        schedule(tabId, st);
        break;
      default:
        break;
    }
    changed(tabId);
  }

  // SuperPowers: la tarjeta de la pasada final, con lo que ha visto ClaudHome (superpowers.js).
  // Haiku no la cuenta: es un resumen fijo. La línea de Codex cambia cuando termina su revisión.
  function addPass(tabId, st, pass) {
    const entry = {
      id: `s${tabId.slice(0, 8)}-${++st.seq}`, at: now(), kind: 'pass', src: 'pass', pending: false, steps: [], items: [], turn: st.turn,
      account: accountOf(tabId), // la cuenta de esa tarea, para contrastar lo que dice
      // claims: Haiku contrastará lo que dice con lo visto al cerrarse la tarea (con la actividad activada).
      pass: { ...pass, codex: pass.codex ? 'running' : 'off', claims: haikuOn() ? 'waiting' : 'off', claimItems: [] },
    };
    entry.text = passText(entry.pass);
    st.entries.push(entry);
    st.passEntry = entry;
    trim(st);
  }

  // SuperPowers, al cerrarse la tarea: Haiku repasa lo que dice la respuesta final frente a lo
  // visto (claims.js) y la tarjeta enseña lo que no tiene respaldo. Sin bloquear nada: es para el
  // usuario. Se espera un poco por si Claude sigue (una revisión de Codex que encuentra algo): si
  // sigue, lo contrastado no vale y se repite al terminar otra vez. Con las pruebas vistas en el
  // último Stop (no las de la tarjeta) y dentro de los límites de preguntas a Haiku.
  function scheduleClaims(tabId, st, entry, last) {
    clearTimeout(st.claimsTimer);
    entry.pass.claims = 'running';
    entry.pass.claimItems = [];
    entry.text = passText(entry.pass);
    st.claimsTimer = setTimeout(() => runClaims(tabId, st, entry, last, 0), claimsDelay);
  }
  function runClaims(tabId, st, entry, last, tries) {
    if (states.get(tabId) !== st || st.passEntry !== entry) return; // pestaña cerrada u otra tarea
    const stale = () => { entry.pass.claims = 'waiting'; entry.text = passText(entry.pass); changed(tabId); };
    if (!isOn) { claimsOff(tabId, st); return; } // «Actividad» apagada mientras esperaba: a Haiku no le llega nada
    if (st.busy) { stale(); return; } // ha seguido trabajando: al terminar
    if (asking >= MAX_ASKS || st.asking) {
      if (tries < 30) st.claimsTimer = setTimeout(() => runClaims(tabId, st, entry, last, tries + 1), 700);
      else { entry.pass.claims = 'none'; entry.text = passText(entry.pass); changed(tabId); }
      return;
    }
    const t = st.turnInfo.get(entry.turn);
    const seen = st.testFacts || {};
    const facts = {
      verdict: seen.verdict || entry.pass.tests, launched: Boolean(seen.launched), tests: t && t.tests,
      files: t ? [...t.files.values()] : [], captures: t ? t.captures : 0, images: t ? t.images : 0,
      commands: t && t.commands ? t.commands : [], tools: t && t.tools ? [...t.tools].map(([name, use]) => [name, use.times, use.failed]) : [],
    };
    asking += 1;
    st.asking = true;
    const mine = epoch;
    deepClaims({ last: String(last || ''), facts, exe: findClaude(), ask: (cmd, input) => exec(cmd, input, entry.account) }).then((result) => {
      asking -= 1;
      st.asking = false;
      if (mine !== epoch) return; // «Actividad» se ha apagado mientras tanto: lo que diga ya no vale
      if (states.get(tabId) !== st) return; // la pestaña se ha cerrado
      schedule(tabId, st); // lo que Haiku tuviera pendiente de contar
      if (st.passEntry !== entry) return;
      if (st.busy) { stale(); return; }
      entry.pass.claims = result.state;
      entry.pass.claimItems = result.items;
      entry.text = passText(entry.pass);
      log(`Actividad: contraste de lo que dice en «${(tabs.get(tabId) || {}).name || tabId}»: ${result.state}${result.items.length ? ` (${result.items.length})` : ''}`);
      changed(tabId);
    });
  }

  // «Actividad» apagada: el contraste pendiente de la pasada no se hace (ni se espera).
  function claimsOff(tabId, st) {
    clearTimeout(st.claimsTimer);
    const entry = st.passEntry;
    if (entry && ['running', 'waiting'].includes(entry.pass.claims)) {
      entry.pass.claims = 'off';
      entry.pass.claimItems = [];
      entry.text = passText(entry.pass);
      changed(tabId);
    }
  }

  // Fin de la tarea: el «Ha terminado», con la respuesta final para que Haiku la resuma.
  function finish(tabId, st, last) {
    st.reviewing = null;
    if (last) offerLinks(tabId, st, last, { urls: true });
    dropSaid(st, last);
    if (last) st.finals = [...st.finals, norm(last)].slice(-3);
    addStep(tabId, st, { kind: 'done', show: 'Ha terminado', info: last ? `Termina la tarea y le responde al usuario: «${clip(plain(last), 900)}»` : 'Termina la tarea' });
    closeTurn(st, 'done');
    // (También si ya se contrastó: si ha vuelto a terminar, es otra respuesta.)
    if (st.passEntry && st.passEntry.pass.claims !== 'off') {
      if (haikuOn()) scheduleClaims(tabId, st, st.passEntry, last);
      else { st.passEntry.pass.claims = 'off'; st.passEntry.text = passText(st.passEntry.pass); }
    }
    st.tools.clear(); // los agentes en segundo plano pueden seguir: avisarán al acabar
    st.busy = false;
    setNow(st, null, null);
    st.hurry = true;
    schedule(tabId, st);
  }

  // Resultado de la revisión de Codex (review.js, el mismo que recibe la interfaz). Si ha
  // encontrado algo, Claude sigue con ello; si no, la tarea termina con la parada que esperaba.
  function review(tabId, result) {
    const st = states.get(tabId);
    if (!st || !st.reviewing || !result || typeof result.state !== 'string') return;
    if (['running', 'plan-running', 'plan-done', 'plan-error', 'plan-secret', 'opinion-running', 'opinion-done'].includes(result.state)) return;
    if (result.state === 'blocked' && result.op !== 'review') return;
    // La tarjeta de la pasada final, con lo que ha dicho Codex.
    const pass = st.passEntry && st.passEntry.pass;
    if (pass && pass.codex === 'running' && result.state !== 'secret-ask') { // (eso no es lo que dice Codex)
      pass.codex = result.state === 'found' ? 'found' : result.state === 'clean' ? 'clean' : result.state === 'nothing' ? 'nothing' : 'none';
      if (result.state === 'found') pass.found = Number(result.count) || 0;
      st.passEntry.text = passText(pass);
    }
    if (result.state === 'secret-ask') { // Claude sigue: quita la clave y vuelve a terminar
      st.reviewing = null;
      addStep(tabId, st, { kind: 'codex', show: 'Antes de que revise Codex, le pide que no deje escrita una clave', info: 'ClaudHome no envía a Codex lo que lleva algo con pinta de clave: le pide a Claude que no la deje escrita tal cual y vuelva a terminar' });
      setNow(st, 'think', 'Pensando…');
      changed(tabId);
      return;
    }
    if (result.state === 'found') {
      st.reviewing = null;
      const count = Number(result.count) || 0;
      const who = result.delegated ? (typeof result.who === 'string' && result.who ? result.who : 'DeepSeek y GLM') : 'Codex'; // con el escudo, quienes han respondido
      const many = / y /.test(who) ? 'han' : 'ha';
      addStep(tabId, st, { kind: 'codex', show: `${who} ${many} encontrado ${count === 1 ? 'un posible problema' : `${count} posibles problemas`}`, info: `${result.delegated ? `Codex no ha hecho la revisión, así que la hace${many === 'han' ? 'n' : ''} ${who} por OpenRouter: encuentra${many === 'han' ? 'n' : ''}` : 'Codex encuentra'} ${count === 1 ? 'un posible problema' : `${count} posibles problemas`} en los cambios y Claude se pone a revisarlos` });
      setNow(st, 'think', 'Pensando…');
    } else {
      finish(tabId, st, st.reviewing.last);
    }
    changed(tabId);
  }

  // El proceso de Claude ha terminado (se ha cerrado o ha fallado) sin avisar de que paraba:
  // ya no está haciendo nada. Lo contado se queda.
  function exited(tabId) {
    const st = states.get(tabId);
    if (!st || !st.busy) return;
    closeTurn(st, 'stopped');
    st.busy = false;
    st.reviewing = null;
    st.tools.clear();
    st.agents.clear();
    setNow(st, null, null);
    changed(tabId);
  }

  // Actividad activada o desactivada (rueda de opciones; la columna oculta no cuenta):
  // desactivada no se pregunta a Haiku, y lo que estuviera preguntando se corta.
  function setEnabled(on) {
    isOn = Boolean(on);
    if (!isOn) {
      epoch += 1;
      runner.stop();
      for (const [tabId, st] of states) { settle(st); claimsOff(tabId, st); changed(tabId); }
    }
    log(`Actividad: ${isOn ? 'activada (Haiku cuenta lo que pasa)' : 'desactivada (sin Haiku)'}`);
    return isOn;
  }
  // Las capturas de pantalla que acaba de hacer la herramienta «capturar_pantalla» (capture.js),
  // con su miniatura: son PNG de la app, en este equipo.
  function captured(tabId, files) {
    if (!Array.isArray(files) || !files.length) return;
    const st = state(tabId);
    for (const file of files.slice(0, 3)) {
      if (typeof file !== 'string' || !path.isAbsolute(file)) continue;
      if (addLook(st, st.turn, `${st.turn}|${file.toLowerCase()}`, { kind: 'read', text: `Captura de pantalla: ${path.basename(file)}`, link: { target: file } })) {
        const t = st.turnInfo.get(st.turn);
        if (t) t.captures += 1;
      }
    }
    changed(tabId);
  }
  // Lo que ha cambiado una orden de la terminal en la carpeta de la pestaña (session-events.js,
  // con SuperPowers): consta entre los archivos cambiados de la tarea. Sin esto, al contraste de lo que
  // dice se le contaba «archivos cambiados: ninguno» de una tarea hecha con un `sed`.
  // changes: [{ file (dentro de la carpeta), diff: { add, del } o null }].
  function shellChanged(tabId, changes) {
    const st = states.get(tabId);
    const folder = (tabs.get(tabId) || {}).folder;
    if (!st || !folder || !Array.isArray(changes) || !st.turnInfo.has(st.turn)) return;
    for (const change of changes.slice(0, 50)) if (change && typeof change.file === 'string') addShell(st, st.turn, change.file, change.diff, folder);
    changed(tabId);
  }
  const get = (tabId) => snapshot(state(tabId));
  function forget(tabId) {
    const st = states.get(tabId);
    if (st) { clearTimeout(st.timer); clearTimeout(st.claimsTimer); }
    states.delete(tabId);
  }
  function stop() {
    for (const st of states.values()) { clearTimeout(st.timer); clearTimeout(st.claimsTimer); }
    runner.stop();
  }
  return { event, review, exited, captured, shellChanged, setEnabled, isEnabled: () => isOn, get, forget, stop };
}

module.exports = { createNarrator, passText, showables, seenFile, describe, commandLabel, shortName, readTranscript, buildPrompt, parseLines, firstSentence, similar, fresh, ARGS };
