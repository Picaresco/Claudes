// Panel «Actividad»: los pasos de Claude en palabras de todos los días, sin Haiku. Lo que hace
// cada herramienta (describe) y cada comando (commandLabel), cómo se nombra un archivo
// (shortName), lo que se puede abrir de lo que escribe Claude (showables) o enseñar en miniatura
// (seenFile), y los textos que se comparten (recortar, primera frase, frases parecidas).
const fs = require('fs');
const path = require('path');
const { redact } = require('./netlog');
const { isTestCommand } = require('./testcommands');

// ── Textos ───────────────────────────────────────────────────────

const { oneLine } = require('./text');
// Lo que escribe Claude (o Haiku), sin las marcas de Markdown: código entre acentos graves,
// negritas, títulos y citas. Lo demás se queda (test_activity.js, C#, 2 * 3).
const plain = (text) => oneLine(String(text || '')
  .replace(/```\w*/g, ' ')
  .replace(/`([^`\n]*)`/g, '$1')
  .replace(/\*\*([^*\n]+)\*\*/g, '$1')
  .replace(/__([^_\n]+)__/g, '$1')
  .replace(/^[ \t]{0,3}(?:#{1,6}|>)[ \t]+/gm, ''));
// Recortado por una palabra entera.
function clip(text, max) {
  const line = oneLine(text);
  return line.length > max ? `${line.slice(0, max).replace(/[\s,;:]+\S*$/, '')}…` : line;
}
// La primera frase (si no es demasiado corta), recortada.
function firstSentence(text, max = 160) {
  const line = plain(text);
  const m = /^(.{20,}?[.!?:])\s/.exec(line);
  return clip(m ? m[1] : line, max);
}
const lowerFirst = (text) => (text ? text[0].toLowerCase() + text.slice(1) : text);
const norm = (text) => plain(text).toLowerCase();
// Un patrón de búsqueda que se puede enseñar tal cual (palabras, no una expresión regular).
const simple = (pattern) => typeof pattern === 'string' && /^[\p{L}\p{N} _.,:'"-]{1,40}$/u.test(pattern);

// ¿Dos frases cuentan lo mismo? Haiku a veces repite con otras palabras lo que ya contó: si
// comparten la mayoría de sus palabras con significado, sí.
const FILLER = new Set(['para', 'pero', 'como', 'esta', 'este', 'esto', 'estoy', 'porque', 'donde', 'cuando', 'ahora', 'luego', 'sobre', 'entre', 'desde', 'hasta', 'tambien', 'todo', 'toda', 'todos', 'cada', 'otra', 'otro', 'solo', 'mismo', 'misma', 'primero', 'despues', 'antes', 'voy', 'vamos']);
const bare = (text) => norm(text).normalize('NFD').replace(/\p{M}/gu, '');
const words = (text) => new Set(bare(text).split(/[^a-z0-9%]+/).filter((w) => w.length > 3 && !FILLER.has(w)));
// Lo que cambia el sentido de una frase aunque las palabras sean casi las mismas.
const OUTCOMES = [/\b(no|ni|nunca|sin|tampoco)\b/, /\b(fall\w*|error\w*|rot[oa]s?)\b/, /\b(pasan?|funciona\w*|arreglad[oa]s?|bien|correct[oa]s?)\b/];
function similar(a, b) {
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return false;
  if (OUTCOMES.some((re) => re.test(bare(a)) !== re.test(bare(b)))) return false; // «pasan» y «no pasan» no son lo mismo
  let shared = 0;
  for (const w of x) if (y.has(w)) shared += 1;
  return shared / Math.min(x.size, y.size) >= 0.6;
}
// Lo que cuenta Haiku, sin lo repetido y con una línea como mucho por cada paso nuevo (el
// «Listo» y los fallos, siempre).
function fresh(lines, recent, max) {
  const kept = [];
  for (const line of lines) {
    if (line.kind !== 'done' && line.kind !== 'fail' && [...recent, ...kept.map((l) => l.text)].some((r) => similar(r, line.text))) continue;
    kept.push(line);
  }
  const done = kept.filter((l) => l.kind === 'done').slice(-1);
  return [...kept.filter((l) => l.kind !== 'done').slice(0, Math.max(1, max - done.length)), ...done];
}

// Cómo se nombra un archivo: relativo al proyecto si está dentro; si no, solo su nombre.
function shortName(file, folder, cwd) {
  if (typeof file !== 'string' || !file) return 'un archivo';
  const full = path.resolve(cwd || folder || '.', file);
  if (folder) {
    const rel = path.relative(folder, full);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      const parts = rel.split(/[\\/]+/);
      return parts.length > 3 ? `…/${parts.slice(-2).join('/')}` : parts.join('/');
    }
    if (!rel) return path.basename(full);
  }
  return path.basename(full);
}

// Lo que hace un comando, en palabras de todos los días (la descripción de Claude suele venir
// en inglés). Si no se reconoce, el principio del comando.
const PROGRAMS = [
  [/^git$/, (args) => {
    // La suborden, aunque antes vaya algo como «-C carpeta».
    const sub = args.find((a) => /^(status|diff|log|show|blame|commit|push|pull|fetch|clone|checkout|switch|branch|merge|rebase|worktree|add|restore|reset|stash|rm|mv)$/.test(a)) || '';
    if (/^(status|diff|log|show|blame)$/.test(sub)) return 'Mirando los cambios en git';
    if (sub === 'commit') return 'Guardando los cambios en git';
    if (sub === 'push') return 'Subiendo los cambios';
    if (/^(pull|fetch|clone)$/.test(sub)) return 'Bajando cambios de git';
    if (/^(checkout|switch|branch|merge|rebase|worktree)$/.test(sub)) return 'Trabajando con las ramas de git';
    if (/^(add|restore|reset|stash|rm|mv)$/.test(sub)) return 'Preparando cambios en git';
    return 'Usando git';
  }],
  [/^(npm|pnpm|yarn|bun)$/, (args) => (/^(i|install|ci|add)$/.test(args[0] || '') ? 'Instalando dependencias' : args[0] === 'run' && args[1] ? `Ejecutando «${args[1]}»` : null)],
  [/^(pip|pip3|uv|poetry)$/, (args) => (/^(install|add|sync)$/.test(args[0] || '') ? 'Instalando dependencias' : null)],
  [/^(ls|dir|tree|get-childitem|gci)$/, () => 'Mirando qué archivos hay'],
  [/^(cat|type|head|tail|get-content|gc|more|less)$/, () => 'Mirando un archivo'],
  [/^(grep|rg|findstr|select-string|sls|find)$/, () => 'Buscando en los archivos'],
  [/^(mkdir|md|new-item|ni)$/, () => 'Creando una carpeta o un archivo'],
  [/^(rm|del|rmdir|rd|remove-item|ri)$/, () => 'Borrando archivos'],
  [/^(cp|copy|copy-item|mv|move|move-item|ren|rename-item)$/, () => 'Copiando o moviendo archivos'],
  [/^(curl|wget|invoke-webrequest|iwr|invoke-restmethod|irm)$/, () => 'Descargando de internet'],
  [/^(node|deno|bun)$/, () => 'Ejecutando un programa de JavaScript'],
  [/^(python|python3|py)$/, () => 'Ejecutando un programa de Python'],
  [/^(gh)$/, () => 'Usando GitHub'],
  [/^(docker|docker-compose|podman)$/, () => 'Usando Docker'],
  [/^(tsc|eslint|prettier|ruff|black|flake8|mypy)$/, () => 'Revisando el código'],
  [/^(make|cmake|msbuild|dotnet|cargo|go|mvn|gradle)$/, (args) => (args[0] === 'build' ? 'Compilando el proyecto' : null)],
];
function commandLabel(cmd, shell) {
  const text = String(cmd || '').trim();
  if (!text) return 'Ejecutando un comando';
  try { if (isTestCommand(text, { shell })) return 'Pasando las pruebas'; } catch { /* no se reconoce */ }
  // Sin los «cd carpeta &&» del principio ni las variables de entorno.
  const rest = text.replace(/^(?:(?:cd|pushd|set-location|sl)\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*)+/i, '').replace(/^(?:\w+=\S*\s+)+/, '');
  // El programa puede ir entre comillas (una ruta con espacios) y, en PowerShell, tras «&».
  const head = /^(?:&\s*)?(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(rest);
  const program = (head ? head[1] || head[2] || head[3] : '').split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
  const args = rest.slice(head ? head[0].length : 0).split(/\s+/).filter((w) => w && !/^-/.test(w)).map((w) => w.toLowerCase());
  for (const [re, label] of PROGRAMS) {
    if (re.test(program)) {
      const said = label(args);
      if (said) return said;
    }
  }
  return `Ejecutando «${clip(redact(rest), 50)}»`;
}

// Un paso a partir de una herramienta: { kind, show (al momento), info (para Haiku), wait
// (mientras dura), verb + item (para juntar pasos iguales) }, o null si no merece contarse.
function describe(tool, input, { folder = null, cwd = null, exists = fs.existsSync } = {}) {
  const i = input && typeof input === 'object' ? input : {};
  const name = (file) => shortName(file, folder, cwd);
  const step = (kind, show, info, extra = {}) => ({ kind, show, info: info || show, ...extra });
  switch (tool) {
    case 'Read': return step('read', `Leyendo ${name(i.file)}`, `Lee el archivo ${name(i.file)}`, { verb: 'Leyendo', item: name(i.file) });
    case 'Write': {
      let there = false;
      try { there = Boolean(i.file) && exists(path.resolve(cwd || folder || '.', i.file)); } catch { /* no se sabe */ }
      const size = i.lines > 1 ? ` (${i.lines} líneas)` : '';
      return there
        ? step('edit', `Reescribiendo ${name(i.file)}`, `Reescribe entero el archivo ${name(i.file)}${size}`)
        : step('write', `Creando ${name(i.file)}`, `Crea el archivo nuevo ${name(i.file)}${size}`);
    }
    case 'Edit': {
      // Qué cambia, en corto y sin claves: así Haiku puede decir «cambio el IVA del 12 al 21 %».
      const was = clip(redact(i.old || ''), 120);
      const is = clip(redact(i.new || ''), 120);
      const what = was && is ? `: cambia «${was}» por «${is}»` : is ? `: añade «${is}»` : was ? `: quita «${was}»` : '';
      return step('edit', `Cambiando ${name(i.file)}`, `Cambia el archivo ${name(i.file)}${what}`);
    }
    case 'MultiEdit':
    case 'NotebookEdit': return step('edit', `Cambiando ${name(i.file)}`, `Cambia ${i.edits > 1 ? `${i.edits} partes` : 'una parte'} del archivo ${name(i.file)}`);
    case 'Glob': {
      const pattern = oneLine(i.pattern);
      const short = pattern && pattern.length <= 30 ? pattern : null;
      return step('search', short ? `Buscando archivos (${short})` : 'Buscando archivos', `Busca archivos con el patrón «${clip(pattern, 80)}»`, { verb: 'Buscando archivos', item: short });
    }
    case 'Grep': {
      const what = simple(i.pattern) ? `«${oneLine(i.pattern)}»` : 'en el código';
      return step('search', `Buscando ${what}`, `Busca ${simple(i.pattern) ? 'el texto' : 'con la expresión'} «${clip(i.pattern, 80)}» en ${i.path ? name(i.path) : 'el proyecto'}`, { verb: 'Buscando', item: what });
    }
    case 'WebFetch': {
      let host = 'una web';
      try { host = new URL(i.url).hostname.replace(/^www\./, ''); } catch { /* sin dirección */ }
      return step('web', `Leyendo la web ${host}`, `Lee la página web ${clip(redact(i.url || ''), 150)}`);
    }
    case 'WebSearch': return step('web', `Buscando en internet «${clip(i.query, 60)}»`, `Busca en internet «${clip(i.query, 150)}»`);
    case 'Bash':
    case 'PowerShell': {
      const label = commandLabel(i.command, tool === 'PowerShell' ? 'powershell' : 'bash');
      const said = i.description ? ` (su descripción: «${clip(i.description, 150)}»)` : '';
      return step('command', label, `Ejecuta un comando${said}: ${clip(redact(i.command || ''), 200)}`, { kind: label === 'Pasando las pruebas' ? 'tests' : 'command' });
    }
    case 'Agent':
    case 'Task': {
      const who = i.agent ? ` «${clip(i.agent, 40)}»` : '';
      const task = clip(i.task, 80);
      return step('agent', `Llamando a un agente${who}${task ? `: ${task}` : ''}`,
        `Lanza un agente${who} con la tarea «${task || 'sin descripción'}»${i.background ? ', en segundo plano' : ''}`,
        { wait: `Esperando al agente${task ? ` «${task}»` : who}` });
    }
    case 'TodoWrite': {
      const said = { pending: 'pendiente', in_progress: 'en curso', completed: 'hecha' };
      const todos = Array.isArray(i.todos) ? i.todos : [];
      // A Haiku, como mucho las 12 primeras (el panel del plan las enseña todas).
      const list = todos.slice(0, 12).map((t) => `${clip(t.content, 100)} (${said[t.status] || t.status || '¿?'})`).join('; ');
      return step('plan', 'Organizando sus tareas', `Apunta su lista de tareas: ${list || 'vacía'}`);
    }
    case 'TaskCreate': return step('plan', `Apuntando una tarea: ${clip(i.subject, 60)}`, `Se apunta la tarea «${clip(i.subject, 120)}»`);
    case 'TaskUpdate': return step('plan', 'Actualizando sus tareas', `Marca una tarea como «${i.status || 'cambiada'}»${i.subject ? `: ${clip(i.subject, 100)}` : ''}`);
    case 'EnterPlanMode': return step('plan', 'Preparando un plan', 'Se pone a preparar un plan antes de cambiar nada');
    case 'ExitPlanMode': return step('plan', 'Presentándote un plan', 'Presenta su plan al usuario para que lo apruebe');
    case 'AskUserQuestion': return step('ask', `Preguntándote: ${clip(i.question, 80) || 'una duda'}`, `Le pregunta al usuario: «${clip(i.question, 150)}»`);
    case 'Skill': return step('tool', `Usando la habilidad «${clip(i.skill, 40)}»`);
    case 'ToolSearch':
    case 'TaskList':
    case 'TaskGet':
    case 'SubagentHandback': return null; // preparativos y trámites sin interés
    case 'Monitor': return step('command', 'Vigilando un proceso en marcha');
    case 'ScheduleWakeup':
    case 'CronCreate': return step('wait', 'Programando una espera');
    default: break;
  }
  if (typeof tool === 'string' && tool.startsWith('mcp__')) {
    const [, server = '', what = ''] = /^mcp__(.+?)__(.+)$/.exec(tool) || [];
    if (what === 'segunda_opinion') return step('codex', 'Pidiendo una segunda opinión a Codex', 'Pide una segunda opinión a Codex (otro asistente)');
    if (what === 'generar_imagen') return step('codex', 'Pidiendo una imagen a Codex', 'Pide a Codex que dibuje una imagen');
    if (what === 'entender_medio') return step('codex', 'Pidiendo a Codex que escuche o vea un archivo', 'Pide a Codex lo que se oye o se ve en un audio o un vídeo');
    return step('tool', `Usando «${what.replace(/_/g, ' ')}» de ${server.replace(/^claude_ai_/, '').replace(/_/g, ' ')}`,
      `Usa la herramienta «${what}» del servicio ${server}${i.summary ? ` con ${clip(redact(i.summary), 150)}` : ''}`);
  }
  return typeof tool === 'string' && tool ? step('tool', `Usando ${tool}`) : null;
}

// ── Lo que Claude enseña ─────────────────────────────────────────

// Lo que se puede abrir de lo que escribe Claude: imágenes, PDF y páginas (archivos que existen,
// con ruta absoluta o relativa a la carpeta de trabajo) y direcciones web (urls: false, sin
// ellas). Como mucho 3.
const SHOW_EXT = /\.(png|jpe?g|gif|webp|bmp|svg|pdf|html?)$/i;
const SHOW_WHAT = { pdf: 'el PDF', html: 'la página', htm: 'la página' };
function showables(text, { folder = null, cwd = null, exists = fs.existsSync, urls = true } = {}) {
  const out = [];
  const seen = new Set();
  const add = (item) => { if (out.length < 3 && !seen.has(item.target.toLowerCase())) { seen.add(item.target.toLowerCase()); out.push(item); } };
  const body = String(text || '');
  // Primero los archivos (lo que Claude ha hecho o encontrado) y después las webs.
  const files = [
    ...[...body.matchAll(/[A-Za-z]:[\\/][^\s"'<>|*?`]+/g)].map((m) => m[0]),
    ...[...body.matchAll(/(?:^|[\s(`"'«[])((?:\.{1,2}[\\/])?[\w.-]+(?:[\\/][\w.-]+)*\.[A-Za-z]{2,4})(?=$|[\s)`"'»\],;:!?]|\.(?:\s|$))/g)].map((m) => m[1]),
  ];
  for (const raw of files) {
    const file = raw.replace(/[.,;:!?»)]+$/, '');
    if (!SHOW_EXT.test(file)) continue;
    const full = path.resolve(cwd || folder || '.', file);
    try { if (!exists(full)) continue; } catch { continue; }
    const ext = path.extname(full).slice(1).toLowerCase();
    add({ type: 'file', target: full, what: SHOW_WHAT[ext] || 'la imagen', name: path.basename(full) });
  }
  for (const m of urls ? body.matchAll(/https?:\/\/[^\s<>"'`)\]]+/gi) : []) {
    const url = m[0].replace(/[.,;:!?»]+$/, '');
    let where;
    try { const u = new URL(url); where = `${u.host}${u.pathname !== '/' ? u.pathname : ''}`; } catch { continue; }
    add({ type: 'url', target: url, what: 'la web', name: clip(where, 60) });
  }
  return out;
}

// ── Lo que el agente mira ────────────────────────────────────────

// Las imágenes que Claude (o uno de sus agentes) acaba de mirar con su visión, para el panel en
// miniatura. Solo imágenes (los documentos no). Solo archivos de este equipo: ni rutas de red
// (\\equipo\…), ni de dispositivo, ni flujos alternativos (archivo:flujo), para que la vista
// automática no toque la red.
const SEEN_EXT = /\.(png|jpe?g|gif|webp)$/i;
function seenFile(file, { folder = null, cwd = null, exists = fs.existsSync } = {}) {
  if (typeof file !== 'string' || !file || file.length > 1000 || /^[\\/]{2}/.test(file)) return null;
  const full = path.resolve(cwd || folder || '.', file);
  if (/^[\\/]{2}/.test(full)) return null;
  if ((/^[A-Za-z]:/.test(full) ? full.slice(2) : full).includes(':')) return null;
  if (!SEEN_EXT.test(full)) return null;
  try { return exists(full) ? full : null; } catch { return null; }
}

module.exports = {
  oneLine, plain, clip, firstSentence, lowerFirst, norm, similar, fresh, shortName, commandLabel, describe, showables, seenFile,
};
