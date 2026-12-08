// La guardia de la preparación en segundo plano de «Optimiza» (optimize-prep.js). El Claude Code
// sin interfaz que prepara una mejora se lanza con `-p`, sin `--allowedTools` y con un único hook
// PreToolUse que llama aquí: en `-p` no hay a quién preguntar, así que lo que esta guardia no
// permite expresamente se rechaza solo. Si la guardia falla, tarda o contesta vacío, también
// (comprobado con Claude Code 2.1.334): falla cerrada.
//
// Lo que se permite:
//   - leer, buscar y planificar, solo dentro del taller (la copia desechable del proyecto);
//   - en el paso «medida»: escribir solo en MEASURE_DIR (los guiones con los que se mide);
//   - en el paso «mejora»: escribir en el taller, salvo en .git y en MEASURE_DIR;
//   - Bash, con las reglas de commandProblem (que también se aplican a las órdenes del
//     manifiesto que ejecuta ClaudHome).
// Las reglas de Bash miran el texto de la orden: cortan lo evidente (red, instalar, subir,
// rutas fuera del taller), pero no son un aislamiento del sistema; el permiso del usuario lo dice.
const { splitCommands } = require('./testcommands');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const MEASURE_DIR = '.claudhome-medida';
const MAX_BODY = 4 * 1024 * 1024; // un aviso más grande se rechaza sin leerlo entero
const MAX_COMMAND = 20000;
const HOOK_TIMEOUT = 5; // s que espera Claude Code a la guardia

const READ_TOOLS = { Read: 'file_path', Grep: 'path', Glob: 'path', LS: 'path', NotebookRead: 'notebook_path' };
const EDIT_TOOLS = { Edit: 'file_path', Write: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' };
// Herramientas que no tocan archivos ni ejecutan nada por sí mismas (los agentes que lance Task
// pasan por esta misma guardia).
const FREE_TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'Task', 'Agent', 'BashOutput', 'TaskOutput', 'KillShell', 'KillBash', 'TaskStop']);

// Lo que una orden no puede hacer, por su texto. Cada regla: [expresión, motivo].
// git seguido de sus opciones generales (-C ruta, -c clave=valor, --no-pager…) y de la orden.
const GIT = String.raw`\bgit(?:\s+-[cC]\s+\S+|\s+--?[\w-]+(?:=\S+)?)*\s+`;
const USER_VARS = 'USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|PROGRAMDATA|HOMEDRIVE|HOMEPATH|SYSTEMROOT|WINDIR|PUBLIC|ONEDRIVE|HOME';
const COMMAND_RULES = [
  [/\b(?:curl|wget|Invoke-WebRequest|iwr|Invoke-RestMethod|irm|Start-BitsTransfer|bitsadmin|certutil|ssh|scp|sftp|ftp|tftp|telnet|ncat|netcat|rsync)\b/i, 'usa la red'],
  [/\b(?:https?|ftp|ssh|git|file):\/\//i, 'usa la red'],
  [/\b(?:nslookup|Resolve-DnsName|dig|host|ping|tracert|traceroute|pathping|Test-Connection|Test-NetConnection|nc|socat|ftp|ssh-keyscan)\b/i, 'usa la red'],
  // Red desde un programa escrito en la propia orden (node -e, python -c…).
  [/\b(?:require|import)\s*\(?\s*['"](?:node:)?(?:https?|http2|net|dns|tls|dgram|child_process|worker_threads)['"]|\bfetch\s*\(|\bWebSocket\b|\b(?:urllib|socket|requests|httpx|http\.client|smtplib|ftplib)\b/i, 'usa la red o lanza otros programas'],
  [new RegExp(`${GIT}(?:push|pull|fetch|clone|remote|submodule|ls-remote|send-email|request-pull|daemon)\\b`, 'i'), 'usa la red con git'],
  [new RegExp(`${GIT}config\\b[^|;&\\n]*--(?:global|system)\\b`, 'i'), 'cambia la configuración de git del equipo'],
  [/\b(?:npm|pnpm|yarn|bun)\s+(?:install|i|ci|add|update|upgrade|up|publish|login|adduser|link|unlink|exec|dlx|x|create|init)\b/i, 'instala o publica paquetes'],
  [/\b(?:npx|bunx|pnpx)\b/i, 'puede descargar paquetes'],
  [/\b(?:pip3?|pipx|uv|poetry|conda|mamba|gem|cargo|go|dotnet|choco|winget|scoop|apt|apt-get|brew)\s+(?:install|add|get|sync|update|upgrade|publish|tool)\b/i, 'instala o publica paquetes'],
  [/\bpython3?\s+-m\s+pip\b/i, 'instala paquetes'],
  [/\b(?:sudo|runas|shutdown|regedit|schtasks|netsh|setx|takeown|icacls|diskpart|bcdedit|wmic)\b|\breg(?:\.exe)?\s+(?:add|delete|import|load|copy|restore)\b/i, 'toca el sistema'],
  [/(?:^|\s)-(?:e|en|enc|encodedcommand)\s+[A-Za-z0-9+/=]{16,}/i, 'lleva una orden codificada'],
  [/\b(?:Invoke-Expression|iex|FromBase64String)\b|\bbase64\s+(?:-d|--decode)\b|\beval\b/i, 'ejecuta texto como orden'],
  [new RegExp(String.raw`(?:^|[\s"'=(])~(?=[\\/\s"']|$)|\$\{?(?:${USER_VARS})\b|%(?:${USER_VARS})%|\$env:(?:${USER_VARS})\b`, 'i'), 'usa carpetas del usuario o del sistema'],
];

// Ruta de Windows o de Git Bash (/c/…) a ruta de Windows; null si no es una ruta absoluta conocida.
function windowsPath(p) {
  const text = String(p).trim().replace(/^["']|["']$/g, '');
  const bash = /^\/([a-zA-Z])(?:\/(.*))?$/.exec(text);
  if (bash) return `${bash[1].toUpperCase()}:\\${(bash[2] || '').replace(/\//g, '\\')}`;
  if (/^[a-zA-Z]:[\\/]/.test(text)) return text.replace(/\//g, '\\');
  return null;
}

// La ruta real (sigue enlaces) de la parte que ya existe; lo que aún no existe se añade tal cual.
function realOf(p) {
  let current = path.win32.resolve(p);
  const rest = [];
  for (let i = 0; i < 64; i += 1) {
    try { return path.win32.join(fs.realpathSync.native(current), ...rest.reverse()); } catch { /* aún no existe */ }
    const parent = path.win32.dirname(current);
    if (parent === current) break;
    rest.push(path.win32.basename(current));
    current = parent;
  }
  return path.win32.resolve(p);
}

// ¿Está `p` dentro de `root` (o es `root`)? `base` resuelve las rutas relativas.
function inside(root, p, base = root) {
  if (typeof p !== 'string' || !p || p.includes('\0')) return false;
  if (/^[a-zA-Z]:(?![\\/])/.test(p)) return false; // «C:archivo»: relativa a otra carpeta de esa unidad
  const abs = windowsPath(p) || (path.win32.isAbsolute(p) || /^[\\/]/.test(p) ? null : path.win32.resolve(base, p));
  if (!abs) return false; // /tmp, \\servidor… : fuera
  if (/~\d/.test(abs)) return false; // nombres cortos de Windows: Claude Code tampoco los admite
  const real = realOf(abs).toLowerCase();
  const top = root.toLowerCase();
  return real === top || real.startsWith(top.endsWith('\\') ? top : `${top}\\`);
}

const within = (root, p, sub) => inside(path.win32.join(root, sub), p, root);

// Por qué una orden de Bash no se puede ejecutar en el taller, o null si se puede.
function commandProblem(command, { root, cwd = root } = {}) {
  if (typeof command !== 'string' || !command.trim()) return 'orden vacía';
  if (command.length > MAX_COMMAND) return 'orden demasiado larga';
  for (const [rule, why] of COMMAND_RULES) if (rule.test(command)) return why;
  // Rutas absolutas (de Windows, de Git Bash, Unix o de red) y relativas que suben con «..».
  const paths = [
    ...command.matchAll(/(?<![\w])[a-zA-Z]:[\\/][^\s"'|;&<>()]*/g),
    // Unix y Git Bash, solo las que lo parecen de verdad (/c/…, /tmp, /home…): un «// comentario» o
    // una expresión regular dentro del código de la orden no son rutas.
    ...command.matchAll(/(?<![\w.:/\\-])\/(?:[a-zA-Z](?=[/\s"'|;&<>()]|$)|(?:tmp|home|etc|usr|var|mnt|proc|root|opt|bin|sbin|srv|boot|cygdrive|mingw64|dev(?!\/null\b))\b)[^\s"'|;&<>()]*/g),
    ...command.matchAll(/(?<![\w:/])\/\/[\w.-]+\/[^\s"'|;&<>()]+/g), // //servidor/recurso
    ...command.matchAll(/(?<![\w:])\\\\[^\s"'|;&<>()]+/g),
    ...command.matchAll(/(?:^|[\s"'=(])((?:[^\s"'|;&<>()]*[\\/])?\.\.(?=[\\/\s"';|&)]|$)(?:[\\/][^\s"'|;&<>()]*)?)/g),
  ].map((m) => (m[1] !== undefined ? m[1] : m[0]));
  for (const p of paths) {
    if (/^\/\//.test(p) || /^\\\\/.test(p)) return 'usa una ruta de red';
    if (!inside(root, p, cwd)) return `usa una ruta fuera de la copia (${p.slice(0, 80)})`;
  }
  return null;
}

// La decisión para un PreToolUse: { allow, reason }. step: 'medida' o 'mejora'.
function decide({ root, step }, event) {
  const tool = event && typeof event.tool_name === 'string' ? event.tool_name : '';
  const input = (event && event.tool_input && typeof event.tool_input === 'object') ? event.tool_input : {};
  const cwd = typeof event.cwd === 'string' && inside(root, event.cwd) ? event.cwd : root;
  const no = (reason) => ({ allow: false, reason });
  if (tool in READ_TOOLS) {
    const p = input[READ_TOOLS[tool]];
    if (p !== undefined && p !== null && p !== '' && !inside(root, p, cwd)) return no('solo se puede leer dentro de la copia');
    // Un patrón de Glob también puede apuntar fuera: se mira su parte fija.
    const pattern = tool === 'Glob' && typeof input.pattern === 'string' ? input.pattern : '';
    const fixed = pattern.split(/[*?[{]/)[0];
    if (fixed && (windowsPath(fixed) || /^[\\/]/.test(fixed) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(fixed)) && !inside(root, fixed || '.', typeof p === 'string' && p ? p : cwd)) {
      return no('solo se puede leer dentro de la copia');
    }
    return { allow: true, reason: 'lectura en la copia' };
  }
  if (tool in EDIT_TOOLS) {
    const p = input[EDIT_TOOLS[tool]];
    if (!inside(root, p, cwd)) return no('solo se puede escribir dentro de la copia');
    if (within(root, p, '.git')) return no('no se puede tocar .git');
    const measure = within(root, p, MEASURE_DIR);
    if (step === 'medida') return measure ? { allow: true, reason: 'guion de medida' } : no(`en este paso solo se escribe en ${MEASURE_DIR}`);
    if (measure) return no('la medida ya está fijada');
    return { allow: true, reason: 'cambio en la copia' };
  }
  if (tool === 'Bash' || tool === 'PowerShell') {
    const command = input.command;
    const problem = commandProblem(command, { root, cwd });
    if (problem) return no(`orden rechazada: ${problem}`);
    if (step === 'mejora' && new RegExp(`${MEASURE_DIR.replace('.', '\\.')}`, 'i').test(command)) return no('la medida ya está fijada');
    return { allow: true, reason: 'orden en la copia' };
  }
  if (FREE_TOOLS.has(tool)) return { allow: true, reason: 'sin efectos' };
  return no(`herramienta no permitida: ${tool || '?'}`);
}

// Una orden del manifiesto vale por cómo termina: no puede tapar su resultado. Solo órdenes unidas
// por «&&» («cd paquete && npm test»): con «|», «||», «;» o «&» termina bien aunque fallen las
// pruebas, y «true» o «echo» no comprueban nada.
const NO_CHECK = new Set(['true', ':', 'echo', 'printf', 'exit', 'false', '!']); // («! orden» termina bien cuando falla)
const INNER_SHELL = /^(?:\S*[\\/])?(?:bash|sh|zsh|dash|cmd|powershell|pwsh)(?:\.exe)?\s(?:.*?\s)?(?:-l?c|-ic|\/c|\/k|-command)\s+([\s\S]+)$/i;
function hidesResult(command) {
  const parts = splitCommands(command, 'bash');
  if (parts.some((part) => part.background || (part.op !== '' && part.op !== '&&'))) return 'no puede tapar su resultado (sin «|», «||», «;» ni «&»: solo órdenes unidas por «&&»)';
  // Entre paréntesis o llaves es lo mismo: «(! orden)» también termina bien cuando falla.
  const first = (part) => part.text.replace(/^[\s({]+/, '').split(/[\s)}]+/)[0];
  const idle = parts.find((part) => NO_CHECK.has(first(part)));
  if (idle) return `«${first(idle)}» no comprueba nada`;
  // Lo que va dentro de otra consola (bash -c "…") se mira igual: ahí también se puede tapar.
  for (const part of parts) {
    const inner = INNER_SHELL.exec(part.text);
    const problem = inner ? hidesResult(inner[1].trim().replace(/^(["'])([\s\S]*)\1$/, '$2')) : null;
    if (problem) return problem;
  }
  return null;
}

// El manifiesto del paso «medida» (lo que devuelve Claude): { ok, manifest, errors }.
// { tipo, pruebas, comprobacion, medidas: [{ nombre, operacion, orden, unidad, mejor }] }
// tipo «rendimiento»: de 1 a 3 medidas. «estructura»: la mide ClaudHome (structure.js), y las
// medidas de rendimiento, de 0 a 3, solo vigilan que nada vaya más lento.
function checkManifest(raw, { root }) {
  const errors = [];
  const text = (v, max) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null);
  const command = (v, name) => {
    const c = text(v, 500);
    if (!c) { errors.push(`${name}: falta o es demasiado larga`); return null; }
    const problem = commandProblem(c, { root }) || hidesResult(c);
    if (problem) { errors.push(`${name}: ${problem}`); return null; }
    return c;
  };
  if (!raw || typeof raw !== 'object') return { ok: false, manifest: null, errors: ['no es un objeto'] };
  const tipo = raw.tipo === 'estructura' ? 'estructura' : 'rendimiento';
  const pruebas = command(raw.pruebas, 'pruebas');
  const comprobacion = command(raw.comprobacion || raw.pruebas, 'comprobación');
  const list = Array.isArray(raw.medidas) ? raw.medidas : [];
  const least = tipo === 'estructura' ? 0 : 1;
  if (list.length < least || list.length > 3) errors.push(`medidas: tienen que ser de ${least} a 3`);
  const medidas = list.slice(0, 3).map((m, i) => {
    const item = m && typeof m === 'object' ? m : {};
    const nombre = text(item.nombre, 60);
    const operacion = text(item.operacion, 160);
    const unidad = text(item.unidad, 12);
    const mejor = item.mejor === 'mas' || item.mejor === 'más' ? 'mas' : item.mejor === 'menos' ? 'menos' : null;
    if (!nombre || !operacion || !unidad || !mejor) errors.push(`medida ${i + 1}: falta el nombre, la operación, la unidad o si es mejor «menos» o «mas»`);
    return { nombre, operacion, orden: command(item.orden, `medida ${i + 1}`), unidad, mejor };
  });
  if (errors.length) return { ok: false, manifest: null, errors };
  return { ok: true, manifest: { tipo, pruebas, comprobacion, medidas }, errors: [] };
}

// Lo que contesta el hook: permitir o rechazar, con el motivo.
const answer = ({ allow, reason }) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: allow ? 'allow' : 'deny', permissionDecisionReason: `ClaudHome: ${reason}` } });

// El servidor de la guardia: solo escucha en 127.0.0.1, con un token propio. Cada preparación se
// registra con open(id, { root, step }) y se cierra con close(id); un id que no esté abierto, un
// aviso que no se entienda o demasiado grande se rechazan.
function createGuardServer({ log = () => {} } = {}) {
  const token = crypto.randomBytes(16).toString('hex');
  const runs = new Map(); // id → { root, step, denied: [] }
  let server = null;
  let port = 0;

  function handle(req, res) {
    const send = (decision) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(answer(decision))); };
    const m = /^\/guardia\/([0-9a-f]{32})\/([\w-]{1,64})$/.exec(req.url || '');
    if (req.method !== 'POST' || !m || m[1] !== token) { res.writeHead(404); res.end(); return; }
    const run = runs.get(m[2]);
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (d) => { size += d.length; if (size > MAX_BODY) tooBig = true; else chunks.push(d); });
    req.on('error', () => { /* cortada */ });
    req.on('end', () => {
      if (!run) { send({ allow: false, reason: 'preparación cerrada' }); return; }
      let event = null;
      let decision;
      if (tooBig) decision = { allow: false, reason: 'aviso demasiado grande' };
      else {
        try { event = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* ilegible */ }
        if (!event || typeof event !== 'object') decision = { allow: false, reason: 'aviso ilegible' };
        else {
          try { decision = decide(run, event); } catch (err) { decision = { allow: false, reason: `error de la guardia (${err.message})` }; }
        }
      }
      if (!decision.allow) {
        const tool = event && typeof event.tool_name === 'string' ? event.tool_name : undefined;
        run.denied.push({ tool, reason: decision.reason });
        log(`Optimiza: la guardia rechaza ${tool || 'un aviso'} (${decision.reason})`);
      }
      send(decision);
    });
  }

  return {
    start() {
      if (server) return Promise.resolve();
      return new Promise((resolve, reject) => {
        server = http.createServer(handle);
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => { port = server.address().port; resolve(); });
      });
    },
    // root tiene que existir: se guarda su ruta real y larga (Claude Code rechaza las cortas).
    open(id, { root, step }) {
      runs.set(id, { root: fs.realpathSync.native(root), step, denied: [] });
      return `http://127.0.0.1:${port}/guardia/${token}/${id}`;
    },
    step(id, step) { const run = runs.get(id); if (run) run.step = step; },
    denied(id) { const run = runs.get(id); return run ? run.denied.slice() : []; },
    close(id) { runs.delete(id); },
    stop() { runs.clear(); if (server) { server.close(); server = null; } },
  };
}

// El archivo --settings de una preparación: solo la guardia.
function guardSettings(url) {
  return { hooks: { PreToolUse: [{ hooks: [{ type: 'http', url, timeout: HOOK_TIMEOUT }] }] } };
}

module.exports = { MEASURE_DIR, decide, commandProblem, checkManifest, inside, windowsPath, createGuardServer, guardSettings, answer };
