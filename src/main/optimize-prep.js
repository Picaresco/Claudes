// La preparación en segundo plano de «Optimiza» (con permiso del usuario para ese proyecto).
// Con una hipótesis de Haiku (optimize-check.js), ClaudHome:
//   1. hace un taller: una copia desechable del proyecto en su último commit, con sus propias
//      dependencias, y comprueba que sus pruebas pasan;
//   2. paso «medida»: Sonnet fija cómo medir (manifiesto) sin tocar el código; ClaudHome lo
//      valida, comprueba que la medida es estable y se lo guarda fuera de la copia;
//   3. paso «mejora»: Sonnet hace la mejora en el taller, un commit por cambio;
//   4. ClaudHome la comprueba en copias limpias (optimize-verify.js), con la revisión
//      independiente del cambio (Codex o, si no está, Sonnet sin herramientas).
// Claude Code va con -p, sin MCP ni ajustes del usuario o del proyecto, y con la guardia
// (optimize-guard.js) como único permiso. Solo una preparación a la vez en toda la app.
const crypto = require('crypto');
const { disk: fs } = require('./fs-tree'); // sin el soporte de .asar de Electron (fs-tree.js)
const path = require('path');
const { runGit } = require('./git');
const { spawn } = require('child_process');
const { command, jsonIn, resultText, createRunner } = require('./haiku');
const { scanText } = require('./secrets');
const { detectTests } = require('./testcheck');
const { MEASURE_DIR, checkManifest, guardSettings } = require('./optimize-guard');
const { cloneAt, depsSize, runCommand, stats, readNumber, verify, killTree, MAX_DEPS, MAX_NOISE } = require('./optimize-verify');
const { measureRepo, structureText } = require('./structure');
const { projectLoaded, MIN_COVERED } = require('./optimize-coverage');
const { removeTree } = require('./fs-tree');

const STEP_A_MS = 10 * 60 * 1000;
const STEP_B_MS = 40 * 60 * 1000;
const REVIEW_MS = 12 * 60 * 1000;
const STOP_GRACE_MS = 5000; // lo que se espera a que un paso cortado cierre su salida
const TURNS_A = 60;
const TURNS_B = 250;
const BASELINE_RUNS = 4;
const MAX_MEASURE_FILES = 20;
const MAX_MEASURE_BYTES = 200 * 1024;
const MAX_DIFF = 150000;
const STATE = 'estado.json';
const MAX_STEP_LOG = 8 * 1024 * 1024; // de lo que hace Claude en cada paso, como mucho
const KEEP_LOGS = 12; // registros de pasos que se guardan
const WHO = ['user.name=ClaudHome', 'user.email=claudhome@localhost'];
const BRANCH = 'claudhome-mejora'; // la rama del taller con la mejora comprobada

// Carpeta de trabajo de un proyecto dentro de la de las mejoras.
const keyDir = (root, folder) => path.join(root, crypto.createHash('sha1').update(path.resolve(folder).toLowerCase()).digest('hex').slice(0, 10));

// Argumentos de Claude Code para un paso. settings: archivo con la guardia.
function stepArgs({ settings, turns, model = 'sonnet' }) {
  return ['-p', '--model', model, '--permission-mode', 'default', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence',
    '--disable-slash-commands', '--output-format', 'stream-json', '--verbose', '--disallowedTools', 'WebFetch', 'WebSearch', '--max-turns', String(turns), '--settings', settings];
}

const describe = (h) => [
  `tipo: ${h.tipo === 'estructura' ? 'estructura (orden y claridad del código)' : 'rendimiento'}`,
  h.objetivo && `objetivo: ${h.objetivo}`,
  h.causa && `causa probable: ${h.causa}`,
  h.como_medir && `cómo medirlo: ${h.como_medir}`,
].filter(Boolean).join('; ');

function promptA({ name, hypothesis, tests, structure }) {
  return [
    `ClaudHome · preparar una mejora de «${name}», paso 1 de 2: cómo medirla.`,
    `Trabajas en una copia desechable del proyecto (la carpeta actual). En este paso no cambies el código del proyecto: solo puedes escribir dentro de ${MEASURE_DIR}/ (queda fuera de git), para los guiones con los que se medirá.`,
    '',
    `Posible mejora que hay que comprobar: ${describe(hypothesis)}.`,
    `Las pruebas del proyecto se lanzan con «${tests}» y ahora pasan.`,
    structure ? `\n${structureText(structure)}` : '',
    '',
    'Prepara:',
    `1. Medidas de rendimiento de esa operación: de 1 a 3 si el tipo es «rendimiento»; de 0 a 3 si es «estructura» (entonces solo sirven para vigilar que nada vaya más lento; la estructura la mide ClaudHome). Cada medida es una orden que imprime en su última línea un número mayor que cero, en la unidad que digas, y tarda como mucho unos 5 segundos: ClaudHome la repetirá unas 15 veces en cada versión. Si hace falta un guion, escríbelo en ${MEASURE_DIR}/ y que use el código del proyecto con rutas relativas. Pruébala 3 o 4 veces: basta con que no varíe más de un 5 % (si varía más, repite la operación dentro del guion y da la mediana). No busques más precisión: ClaudHome ya alterna las dos versiones y descarta lo que no gane con claridad.`,
    '2. La comprobación funcional: una orden que termine con código 0 solo si el proyecto hace lo mismo que ahora (las pruebas u otro guion que compare resultados con unos datos fijos). Si la medida es de escala (muchos datos), la comprobación tiene que confirmar también que el resultado es el mismo: no vale ganar tiempo perdiendo cobertura.',
    'Reglas: sin red, sin instalar nada y sin rutas fuera de la copia. Las órdenes se ejecutarán con Git Bash desde la raíz de la copia. Para crear o cambiar archivos usa siempre las herramientas Write y Edit; Bash, solo para ejecutar órdenes (nada de cat > archivo ni heredocs: la guardia lee su contenido como parte de la orden y puede rechazarlas).',
    'Tienes unos 8 minutos para este paso: hazlo sencillo y no te entretengas en afinar. Si no se puede medir de forma fiable, dilo con "medible": false.',
    '',
    'Termina con SOLO este JSON en tu último mensaje, sin texto alrededor:',
    `{"medible": true, "motivo": "", "tipo": "${hypothesis.tipo === 'estructura' ? 'estructura' : 'rendimiento'}", "pruebas": "${tests}", "comprobacion": "orden", "medidas": [{"nombre": "nombre corto para el usuario", "operacion": "qué se mide, en lenguaje sencillo", "orden": "orden", "unidad": "ms", "mejor": "menos"}]}`,
  ].join('\n');
}

function promptB({ name, hypothesis, tests, manifest, structure, coverable = false }) {
  const watched = manifest.medidas.map((m) => `«${m.operacion}» (${m.mejor === 'mas' ? 'más' : 'menos'} es mejor)`).join(', ');
  return [
    `ClaudHome · preparar una mejora de «${name}», paso 2 de 2: hacerla.`,
    'Trabajas solo en una copia desechable del proyecto (la carpeta actual), en su último commit. Nadie te va a contestar: trabaja de forma autónoma.',
    '',
    `Objetivo: ${describe(hypothesis)}.`,
    watched ? `Se medirá: ${watched}.` : '',
    hypothesis.tipo === 'estructura' ? `${structureText(structure)}\nSe comparará este medidor antes y después: tiene que bajar alguna de sus cifras y no subir ninguna. Mejora la claridad para cualquier persona o agente que lea el código: funciones con un solo propósito, sin repetir código, sin anidamientos profundos, sin dependencias circulares entre archivos y con nombres claros.` : '',
    '',
    'Reglas:',
    '- No cambies lo que hace el proyecto ni su interfaz pública: mismos resultados, mismas salidas, mismos errores.',
    `- Sin dependencias nuevas, sin red, sin instalar nada y sin rutas fuera de la copia. No toques ${MEASURE_DIR}/ ni .git.`,
    '- Para crear o cambiar archivos usa siempre las herramientas Write y Edit; Bash, solo para ejecutar órdenes (nada de cat > archivo ni heredocs: la guardia lee su contenido como parte de la orden y puede rechazarlas).',
    `- Pasos pequeños: un commit por mejora (git add y git commit). Tras cada uno, pasa las pruebas («${tests}»). Si algo falla y no lo arreglas a la primera, deshaz ese commit (git reset --hard HEAD~1) y sigue con otra cosa.`,
    '- Solo cuenta lo que quede confirmado con commit.',
    coverable ? `- ClaudHome mirará qué líneas de lo que cambies ejecutan las pruebas y la comprobación: si no pasan por al menos el ${Math.round(MIN_COVERED * 100)} %, la mejora no se ofrece. No toques código que las pruebas no ejecutan; si hace falta, añade pruebas que comprueben resultados (no solo que el código se ejecute).` : '',
    '- Si no encuentras una mejora clara, no cambies nada: es mejor no ofrecer nada que ofrecer algo dudoso.',
    '',
    'Termina con SOLO este JSON en tu último mensaje: {"cambios": número de commits, "resumen": "una o dos frases para el usuario, en lenguaje sencillo, de lo que has mejorado"}',
  ].filter((l) => l !== '').join('\n');
}

function reviewPrompt(diff) {
  return [
    'Revisa este cambio de un proyecto. Se ha hecho para mejorar su rendimiento o su estructura SIN cambiar lo que hace.',
    '¿Cambia el comportamiento observable (resultados, su orden, salidas, mensajes de error, interfaz pública, archivos que escribe)? ¿Introduce algún fallo o empeora la claridad?',
    'Juzga con entradas realistas para este proyecto: las que usan su código y sus pruebas. No cuentan casos artificiales (objetos con getters que lanzan errores, tipos que el código no espera, funciones de la plataforma cambiadas a mano) salvo que el proyecto los use de verdad.',
    '',
    '```diff',
    diff,
    '```',
    '',
    'Termina con SOLO este JSON en tu último mensaje: {"igual": true o false, "motivo": "una frase en español"}',
  ].join('\n');
}

// Por qué no pasan las pruebas en la copia, en una frase para el registro (o null): la primera
// que falla. Si usan git para copiar repositorios, eso: en la copia git no puede traer nada
// (GIT_ALLOW_PROTOCOL=none, para que nada de la copia llegue al repositorio del usuario). Lo
// destapó la prueba real con ClaudHome (2026-12-02): el motivo no quedaba en ninguna parte.
function testFailure(out) {
  const text = String(out || '');
  if (/transport '[\w+-]+' not allowed/.test(text)) return 'usan git para copiar repositorios, y en la copia git no puede traer nada';
  const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => /^(✖|not ok\b|FAIL\b|×)/.test(l) && !/failing tests/i.test(l));
  return line ? line.replace(/\s*\(\d+(?:\.\d+)?m?s\)\s*$/, '').slice(0, 160) : null;
}

// Los guiones de medida que ha dejado el paso «medida»: { nombre: contenido }, o null si son demasiados.
function measureFiles(taller) {
  const base = path.join(taller, MEASURE_DIR);
  const out = {};
  let size = 0;
  let count = 0;
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { walk(full); continue; }
      count += 1;
      size += fs.statSync(full).size;
      if (count > MAX_MEASURE_FILES || size > MAX_MEASURE_BYTES) throw new Error('demasiados guiones de medida');
      out[path.relative(base, full).split(path.sep).join('/')] = fs.readFileSync(full, 'utf8');
    }
  };
  if (!fs.existsSync(base)) return out;
  try { walk(base); } catch { return null; }
  return out;
}

// findClaude(): ruta de claude · env(): entorno para Claude Code y las órdenes (sin claves de
// API y con git protegido) · guard: createGuardServer() ya arrancado · root(): carpeta de las
// mejoras · bash: Git Bash · reviewWith({ cwd, prompt, signal }) → texto (Codex) o null si no hay
// Codex · netlog(detalle): apunta lo que sale del equipo · log(texto).
function createPreparer({ findClaude, env, guard, root, bash, reviewWith = null, netlog = () => {}, log = () => {}, git = runGit, runClaude = null }) {
  let current = null; // { key, controller, runners }

  // Un paso con Claude Code. Lo que hace (stream-json) se guarda en `logFile`, para poder ver
  // después por qué no ha salido; el resultado es el último evento «result». → { code, text, timedOut }
  async function claude(prompt, { cwd, settings, turns, timeout, model, signal, logFile = null }) {
    if (runClaude) return runClaude({ prompt, cwd, settings, turns, model, signal });
    const exe = findClaude();
    if (!exe) return { code: null, text: null, timedOut: false };
    const { file, args, verbatim } = command(exe, stepArgs({ settings, turns, model }));
    return new Promise((resolve) => {
      let child;
      try { child = spawn(file, args, { cwd, env: env(), windowsHide: true, windowsVerbatimArguments: verbatim }); } catch { resolve({ code: null, text: null, timedOut: false }); return; }
      const out = logFile ? fs.createWriteStream(logFile) : null;
      let written = 0;
      let pending = '';
      let text = null;
      let timedOut = false;
      const line = (l) => {
        if (!l.includes('"result"')) return;
        try { const ev = JSON.parse(l); if (ev.type === 'result') text = !ev.is_error && typeof ev.result === 'string' ? ev.result : null; } catch { /* a medias */ }
      };
      child.stdout.on('data', (d) => {
        if (out && written < MAX_STEP_LOG) { out.write(d); written += d.length; }
        pending += d;
        let nl = pending.indexOf('\n');
        while (nl >= 0) { line(pending.slice(0, nl)); pending = pending.slice(nl + 1); nl = pending.indexOf('\n'); }
      });
      child.stderr.on('data', () => { /* sin uso */ });
      // Al cortarlo (por plazo o al parar) solo se espera un momento a que cierre: si ha dejado algo
      // en marcha con su salida abierta, «close» no llegaría hasta que eso acabe (y nada más se prepararía).
      let settled = false;
      let grace = null;
      const done = (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(grace);
        if (signal) signal.removeEventListener('abort', kill);
        if (pending) line(pending);
        if (out) out.end();
        child.stdout.destroy();
        child.stderr.destroy();
        resolve({ code, text, timedOut });
      };
      function kill() { killTree(child); if (!grace) grace = setTimeout(() => done(null), STOP_GRACE_MS); }
      const timer = setTimeout(() => { timedOut = true; kill(); }, timeout);
      if (signal) signal.addEventListener('abort', kill, { once: true });
      child.on('error', () => done(null));
      child.on('close', done);
      child.stdin.on('error', () => { /* se cerró antes de tiempo */ });
      child.stdin.end(prompt);
    });
  }

  // El registro de un paso, en la carpeta «registros» de las mejoras (se guardan los últimos).
  function stepLog(name, step) {
    const dir = path.join(root(), 'registros');
    try {
      fs.mkdirSync(dir, { recursive: true });
      const old = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort();
      for (const f of old.slice(0, Math.max(0, old.length - KEEP_LOGS + 1))) fs.rmSync(path.join(dir, f), { force: true });
    } catch { return null; }
    const safe = String(name).replace(/[^\w.-]+/g, '_').slice(0, 40);
    return path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${safe}-${step}.jsonl`);
  }

  // La revisión independiente del cambio: Codex si está; si no, Sonnet sin herramientas.
  async function review({ diff, cwd, signal }) {
    if (scanText(diff).length) return { ok: false, reason: 'el cambio lleva algo que parece una clave: no se envía a revisar' };
    if (diff.length > MAX_DIFF) return { ok: false, reason: 'el cambio es demasiado grande para revisarlo' };
    const prompt = reviewPrompt(diff);
    let text = null;
    let who = 'Codex';
    if (signal && signal.aborted) return { ok: false, reason: 'parada' };
    if (reviewWith) text = await reviewWith({ cwd, prompt, signal });
    if (signal && signal.aborted) return { ok: false, reason: 'parada' }; // Codex parado: no se pasa a Sonnet
    if (text === null) {
      who = 'Sonnet';
      const exe = findClaude();
      if (runClaude) text = (await runClaude({ prompt, cwd, review: true, signal })).text;
      else if (exe) {
        const runner = createRunner({ env, workDir: () => cwd, timeout: REVIEW_MS });
        current.runners.add(runner);
        const args = ['-p', '--model', 'sonnet', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands', '--setting-sources', '', '--output-format', 'json'];
        try { text = resultText((await runner.run(command(exe, args), prompt)).stdout); } finally { current.runners.delete(runner); }
      }
    }
    netlog({ detail: `Optimiza: ${who} revisa el cambio preparado`, dest: who === 'Codex' ? 'OpenAI' : 'Anthropic', size: diff.length });
    const answer = jsonIn(text || '');
    if (!answer || typeof answer.igual !== 'boolean') return { ok: false, reason: `${who} no ha dado un veredicto`, who };
    return { ok: answer.igual, reason: String(answer.motivo || '').slice(0, 300), who };
  }

  // Prepara una mejora. project: { folder, name, branch, sha } (el último commit de su rama).
  // hypothesis: { tipo, objetivo, causa, como_medir, motivo }. → resultado:
  // { offer, reason, ... } con offer true: lista para aplicar (el taller se conserva).
  async function prepare({ key, project, hypothesis }) {
    if (current) return { offer: false, reason: 'ya hay otra preparación en marcha', busy: true };
    const controller = new AbortController();
    const { signal } = controller;
    current = { key, controller, runners: new Set() };
    const work = keyDir(root(), project.folder);
    const taller = path.join(work, 'taller');
    const id = `mejora-${crypto.randomBytes(6).toString('hex')}`;
    const saveState = (state) => fs.writeFileSync(path.join(work, STATE), JSON.stringify({ ...state, key, project, hypothesis, at: Date.now() }, null, 2));
    const end = (result) => {
      if (!result.offer) {
        try { removeTree(work); } catch { /* se limpia al arrancar */ }
      }
      log(`Optimiza: preparación de «${project.name}» ${result.offer ? 'lista' : `descartada (${result.reason})`}`);
      return result;
    };
    try {
      removeTree(work);
      fs.mkdirSync(work, { recursive: true });
      saveState({ phase: 'preparando' });
      // 1. El taller, con sus dependencias, y sus pruebas en verde.
      if ((await depsSize(project.folder, MAX_DEPS)) === Infinity) return end({ offer: false, reason: 'las dependencias ocupan demasiado' });
      const copy = await cloneAt({ from: project.folder, sha: project.sha, dest: taller, deps: project.folder, git });
      if (!copy.ok) return end({ offer: false, reason: copy.error, internal: true }); // no se ha podido montar el taller (disco, git…): no dice nada de la mejora
      const real = fs.realpathSync.native(taller);
      for (const option of WHO) await git(['config', ...option.split('=')], { cwd: real });
      const found = await detectTests(real);
      if (!found || !found.command) return end({ offer: false, reason: 'el proyecto no tiene pruebas que ClaudHome sepa lanzar' });
      const tests = found.command;
      // Con la cobertura de V8: así se sabe ya si se podrá medir qué ejecutan las pruebas.
      const startCoverage = path.join(work, 'cobertura-partida');
      const first = await runCommand(tests, { cwd: real, bash, env: { ...env(), NODE_V8_COVERAGE: startCoverage }, signal });
      const coverable = first.code === 0 && projectLoaded(startCoverage, real);
      try { removeTree(startCoverage); } catch { /* se borra con el resto */ }
      if (first.code !== 0) {
        const why = first.problem ? null : testFailure(first.out);
        return end({ offer: false, reason: first.problem ? `las pruebas no se pueden lanzar aquí (${first.problem})` : `las pruebas de partida no pasan en la copia${why ? `: ${why}` : ''}` });
      }
      // Una mejora solo de estructura no se ofrece sin saber que las pruebas pasan por lo cambiado:
      // si aquí no se puede medir, no se gasta nada en prepararla.
      if (hypothesis.tipo === 'estructura' && !coverable) return end({ offer: false, reason: 'en este proyecto no se puede comprobar qué ejecutan las pruebas (solo se mide en JavaScript con Node), y una mejora de estructura no se ofrece sin eso' });
      const structure = await measureRepo(real, { git });
      if (signal.aborted) return end({ offer: false, reason: 'parada' });

      // 2. Paso «medida».
      const settings = path.join(work, 'guardia.json');
      fs.writeFileSync(settings, JSON.stringify(guardSettings(guard.open(id, { root: real, step: 'medida' }))));
      netlog({ detail: `Optimiza: Sonnet prepara cómo medir una mejora de «${project.name}»`, dest: 'Anthropic' });
      if (signal.aborted) return end({ offer: false, reason: 'parada' });
      const a = await claude(promptA({ name: project.name, hypothesis, tests, structure }), { cwd: real, settings, turns: TURNS_A, timeout: STEP_A_MS, signal, logFile: stepLog(project.name, 'medida') });
      if (signal.aborted) return end({ offer: false, reason: 'parada' });
      const raw = jsonIn(a.text || '');
      if (!raw) return end({ offer: false, reason: a.timedOut ? 'el paso de la medida se ha quedado sin tiempo' : 'el paso de la medida no ha terminado bien' });
      if (raw.medible === false) return end({ offer: false, reason: `no se puede medir: ${String(raw.motivo || '').slice(0, 200)}` });
      // Las pruebas las fija ClaudHome (las que ha encontrado y ha visto pasar), no el modelo.
      const checked = checkManifest({ ...raw, pruebas: tests, comprobacion: raw.comprobacion || tests }, { root: real });
      if (!checked.ok) return end({ offer: false, reason: `manifiesto no válido (${checked.errors[0]})` });
      const manifest = checked.manifest;
      const files = measureFiles(real);
      if (!files) return end({ offer: false, reason: 'demasiados guiones de medida' });
      // La medida tiene que ser estable ya en la versión de partida.
      for (const m of manifest.medidas) {
        const values = [];
        for (let i = 0; i < BASELINE_RUNS; i += 1) {
          const r = await runCommand(m.orden, { cwd: real, bash, env: env(), signal, timeout: 2 * 60 * 1000 });
          values.push(r.code === 0 ? readNumber(r.out) : null);
        }
        const s = stats(values.slice(1)); // la primera calienta
        if (!(s.noise <= MAX_NOISE)) return end({ offer: false, reason: `la medida «${m.nombre}» no es estable` });
      }
      // El taller vuelve al commit de partida, sin los guiones de medida.
      removeTree(path.join(real, MEASURE_DIR));
      await git(['reset', '--hard', '--quiet', project.sha], { cwd: real });
      await git(['clean', '-fdq'], { cwd: real });
      if (signal.aborted) return end({ offer: false, reason: 'parada' });

      // 3. Paso «mejora».
      guard.step(id, 'mejora');
      netlog({ detail: `Optimiza: Sonnet prepara una mejora de «${project.name}» en una copia`, dest: 'Anthropic' });
      if (signal.aborted) return end({ offer: false, reason: 'parada' });
      const b = await claude(promptB({ name: project.name, hypothesis, tests, manifest, structure, coverable }), { cwd: real, settings, turns: TURNS_B, timeout: STEP_B_MS, signal, logFile: stepLog(project.name, 'mejora') });
      guard.close(id);
      if (signal.aborted) return end({ offer: false, reason: 'parada' });
      const head = await git(['rev-parse', 'HEAD'], { cwd: real });
      const newSha = head.ok ? head.stdout.trim() : null;
      if (!newSha || newSha === project.sha) return end({ offer: false, reason: 'no ha encontrado ninguna mejora clara' });
      const ancestor = await git(['merge-base', '--is-ancestor', project.sha, newSha], { cwd: real });
      if (!ancestor.ok) return end({ offer: false, reason: 'la mejora no parte del commit de partida' });
      const summary = jsonIn(b.text || '');

      // 4. La comprobación, en copias limpias.
      const verdict = await verify({
        manifest, files, base: { from: project.folder, sha: project.sha }, nueva: { from: real, sha: newSha },
        work, deps: project.folder, bash, env: env(), signal, log, git,
        review: ({ diff, cwd }) => review({ diff, cwd, signal }),
      });
      if (!verdict.offer) return end({ ...verdict, offer: false });
      // La mejora, con nombre en el taller: de ahí la trae «Aplicar» (optimize-apply.js).
      const named = await git(['branch', '-f', BRANCH, newSha], { cwd: real });
      if (!named.ok) return end({ offer: false, reason: 'no se ha podido guardar la mejora en el taller', internal: true });
      const offer = {
        offer: true, reason: verdict.reason, rows: verdict.rows, estructura: verdict.estructura, tests: verdict.tests, review: verdict.review,
        manifest, files, baseSha: project.sha, newSha, branch: project.branch, folder: project.folder, taller: real,
        resumen: summary && typeof summary.resumen === 'string' ? summary.resumen.slice(0, 400) : '',
        tipo: manifest.tipo, cobertura: verdict.cobertura || null, at: Date.now(),
      };
      saveState({ phase: 'lista', offer });
      return end(offer);
    } catch (err) {
      return end({ offer: false, reason: `error (${err.message})`, internal: true }); // un fallo de ClaudHome, no de la mejora
    } finally {
      guard.close(id);
      current = null;
    }
  }

  // El proyecto ha avanzado desde que se preparó la mejora: se vuelve a comprobar sobre su último
  // commit sin pedir otra mejora al modelo. En un taller nuevo se ponen encima los commits de la
  // mejora (cherry-pick) y se repite la comprobación completa con el mismo manifiesto (también la
  // revisión). → la oferta nueva, o { offer: false, reason } (y no queda nada).
  async function reverify({ key, project, offer: old }) {
    if (current) return { offer: false, reason: 'ya hay otra preparación en marcha', busy: true };
    const controller = new AbortController();
    const { signal } = controller;
    current = { key, controller, runners: new Set() };
    const work = keyDir(root(), project.folder);
    const fresh = path.join(work, 'taller-nuevo');
    const fail = (reason) => {
      try { removeTree(work); } catch { /* se limpia al arrancar */ }
      log(`Optimiza: la mejora de «${project.name}» no se mantiene sobre los últimos cambios (${reason})`);
      return { offer: false, reason };
    };
    try {
      if (project.branch !== old.branch) return fail(`el proyecto está en otra rama («${project.branch}»)`);
      removeTree(fresh);
      const copy = await cloneAt({ from: project.folder, sha: project.sha, dest: fresh, deps: project.folder, git });
      if (!copy.ok) return fail(copy.error);
      const real = fs.realpathSync.native(fresh);
      for (const option of WHO) await git(['config', ...option.split('=')], { cwd: real });
      const fetched = await git(['fetch', '--quiet', '--no-tags', old.taller, `refs/heads/${BRANCH}:refs/heads/${BRANCH}-antes`], { cwd: real, env: { GIT_ALLOW_PROTOCOL: 'file' }, timeout: 120000 });
      if (!fetched.ok) return fail('no se ha podido traer la mejora');
      const picked = await git(['cherry-pick', `${old.baseSha}..${old.newSha}`], { cwd: real, timeout: 120000 });
      if (!picked.ok) {
        await git(['cherry-pick', '--abort'], { cwd: real });
        return fail('ya no encaja con los últimos cambios');
      }
      const newSha = (await git(['rev-parse', 'HEAD'], { cwd: real })).stdout.trim();
      if (signal.aborted) return fail('parada');
      const verdict = await verify({
        manifest: old.manifest, files: old.files, base: { from: project.folder, sha: project.sha }, nueva: { from: real, sha: newSha },
        work, deps: project.folder, bash, env: env(), signal, log, git,
        review: ({ diff, cwd }) => review({ diff, cwd, signal }),
      });
      if (!verdict.offer) return fail(verdict.reason);
      if (!(await git(['branch', '-f', BRANCH, newSha], { cwd: real })).ok) return fail('no se ha podido guardar la mejora');
      // El taller nuevo sustituye al anterior.
      const taller = path.join(work, 'taller');
      removeTree(taller);
      fs.renameSync(fresh, taller);
      const offer = {
        ...old, offer: true, reason: verdict.reason, rows: verdict.rows, estructura: verdict.estructura, tests: verdict.tests, review: verdict.review,
        cobertura: verdict.cobertura || null, baseSha: project.sha, newSha, branch: project.branch, taller: fs.realpathSync.native(taller), at: Date.now(),
      };
      fs.writeFileSync(path.join(work, STATE), JSON.stringify({ phase: 'lista', key, project, offer, at: Date.now() }, null, 2));
      log(`Optimiza: la mejora de «${project.name}» se ha vuelto a comprobar sobre los últimos cambios (${verdict.reason})`);
      return offer;
    } catch (err) {
      return fail(`error (${err.message})`);
    } finally {
      current = null;
    }
  }

  // Para lo que esté en marcha (al cerrar la app, al retirar el permiso o con «Parar»).
  function stop(key = null) {
    if (!current || (key && current.key !== key)) return false;
    current.controller.abort();
    for (const runner of current.runners) runner.stop();
    return true;
  }

  // Al arrancar: las preparaciones interrumpidas se borran; las ofertas listas se conservan.
  // → [{ key, offer }] de las listas.
  function restore() {
    const ready = [];
    let dirs;
    try { dirs = fs.readdirSync(root(), { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return ready; }
    for (const d of dirs) {
      if (d.name === 'registros') continue; // lo que hizo Claude en cada paso: se conserva
      const dir = path.join(root(), d.name);
      let state = null;
      try { state = JSON.parse(fs.readFileSync(path.join(dir, STATE), 'utf8')); } catch { /* sin estado */ }
      if (state && state.phase === 'lista' && state.offer && fs.existsSync(state.offer.taller)) ready.push({ key: state.key, offer: state.offer });
      else {
        try { removeTree(dir); } catch { /* en uso */ }
      }
    }
    return ready;
  }

  // Borra lo de un proyecto (al aplicar o descartar).
  function forget(folder) {
    try { removeTree(keyDir(root(), folder)); } catch { /* en uso: al arrancar */ }
  }

  const running = () => (current ? current.key : null);
  return { prepare, reverify, stop, restore, forget, running };
}

module.exports = { createPreparer, stepArgs, promptA, promptB, reviewPrompt, measureFiles, keyDir, testFailure, BRANCH };
