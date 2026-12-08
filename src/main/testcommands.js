// ¿Pasa pruebas una línea de órdenes de Bash o PowerShell, en qué carpeta y cómo han ido?
// Lo usa «pruebas antes de terminar» (testcheck.js). Es puro: no lee el disco.
//
// - Se trocea la línea respetando comillas, escapes, comentarios, «here-documents» y
//   bloques de PowerShell, y de cada orden se miran el ejecutable y sus argumentos:
//   «pip install pytest», un commit que diga «npm test» o «pytest --collect-only» no
//   cuentan. Tampoco lo que puede no haberse ejecutado («lint || npm test»).
// - Si han pasado o han fallado se sabe por cómo termina la orden (Claude Code lo dice) y,
//   cuando eso no lo aclara («npm test | tail», «npm test; git status»), por el resumen
//   que escriben las herramientas de pruebas («1 failed», «ℹ fail 0»). Ante la duda no se
//   dan por falladas ni por pasadas: sin un resumen a la vista, no se sabe (null).
// - De cada orden se dice también si pasa solo una parte de la batería (un archivo, un caso
//   o un filtro por nombre): `part`, con `sel` (qué parte; no se enseña ni se guarda).
const os = require('os');
const path = require('path');

const baseName = (file) => String(file || '').split(/[\\/]/).pop();
// ── ¿Es una orden de pruebas? ──────────────────────────────────────

// Trocea una línea en órdenes: [{ text, op, background }]. `op` es lo que une cada orden a
// la anterior ('' la primera; ';' también para el salto de línea; '&&', '||' o '|') y
// `background`, si acaba en «&» (Bash). No parte lo que va entre comillas (con sus escapes:
// \" en Bash, `" en PowerShell) ni el texto de un «here-document» (<<EOF … EOF) o de un
// bloque de PowerShell (@' … '@): el mensaje de un commit no es una orden.
// shell: 'bash', 'powershell' o 'cmd'.
function splitCommands(command, shell = 'bash') {
  const out = [];
  const esc = shell === 'powershell' ? '`' : shell === 'bash' ? '\\' : null;
  let current = '';
  let quote = null;
  let op = ''; // lo que une la orden en curso a la anterior
  const cut = (next, background = false) => {
    // Sin nada escrito no hay orden: tras «&&» puede venir un salto de línea, y sigue siendo «&&».
    if (current.trim()) { out.push({ text: current.trim(), op, background }); op = next; }
    current = '';
  };
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    const next = command[i + 1];
    // Bloques de texto: se saltan enteros, estén o no entre comillas.
    if (ch === '<' && next === '<') {
      const m = /^<<-?\s*(['"]?)([A-Za-z_]\w*)\1/.exec(command.slice(i, i + 80));
      if (m) {
        const end = new RegExp(`\\n[ \\t]*${m[2]}[ \\t]*(?=\\r?\\n|$)`).exec(command.slice(i));
        if (end) { i += end.index + end[0].length - 1; current += ' '; continue; }
      }
    }
    if (!quote && ch === '@' && (next === "'" || next === '"') && /\r?\n/.test(command.slice(i + 2, i + 4))) {
      const close = command.indexOf(`\n${next}@`, i + 2);
      if (close >= 0) { i = close + 2; current += ' x '; continue; }
    }
    // Un carácter escapado no abre ni cierra comillas ni separa órdenes; al final de la
    // línea, la continúa. (Entre comillas simples no hay escapes.)
    if (esc && ch === esc && next !== undefined && quote !== "'") {
      if (next === '\n' || (next === '\r' && command[i + 2] === '\n')) { current += ' '; i += next === '\r' ? 2 : 1; } else { current += ch + next; i += 1; }
      continue;
    }
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; current += ch; continue; }
    // Un comentario («orden # luego: npm test») llega hasta el final de la línea.
    if (ch === '#' && shell !== 'cmd' && (i === 0 || /\s/.test(command[i - 1]))) {
      const end = command.indexOf('\n', i);
      i = (end < 0 ? command.length : end) - 1;
      continue;
    }
    if (ch === '\n' || ch === ';') { cut(';'); continue; }
    if (ch === '&' && next === '&') { cut('&&'); i += 1; continue; }
    if (ch === '|' && next === '|') { cut('||'); i += 1; continue; }
    if (ch === '|') { cut('|'); if (next === '&') i += 1; continue; }
    // Un «&» suelto: en Bash deja la orden en segundo plano; en cmd, separa. (En PowerShell
    // es el operador de llamada; «2>&1» y «&>archivo» son redirecciones.)
    if (ch === '&' && shell !== 'powershell' && command[i - 1] !== '>' && command[i - 1] !== '<' && next !== '>') {
      cut(';', shell === 'bash');
      continue;
    }
    current += ch;
  }
  cut(';');
  return out;
}

// Las palabras de una orden: sin comillas, y sin los paréntesis o llaves de un subproceso.
const RAW = /"(?:[\\`][\s\S]|[^"\\`])*"|'[^']*'|\S+/g;
const isQuoted = (token) => /^["']/.test(token);
const rawTokens = (segment) => segment.match(RAW) || [];
const unwrap = (token) => (isQuoted(token) ? token.replace(/^["']|["']$/g, '') : token.replace(/^[({]+/, '').replace(/[)}]+$/, ''));
const tokens = (segment) => rawTokens(segment).map(unwrap).filter(Boolean);
const exeName = (token) => baseName(token).toLowerCase().replace(/\.(cmd|exe|bat|ps1)$/, '');

const RUNNERS = new Set(['jest', 'vitest', 'mocha', 'ava', 'tap', 'jasmine']);
const isRunner = (words) => {
  if (!words.length) return false;
  const exe = exeName(words[0]);
  return RUNNERS.has(exe) || (exe === 'playwright' && words[1] === 'test') || (exe === 'cypress' && words[1] === 'run');
};
const isTestScript = (name) => /^test(:|$)/.test(name || '');
const DIR_FLAGS = new Set(['--prefix', '-C', '--cwd', '--dir']); // cambian la carpeta de la orden
const VALUE_FLAGS = new Set([...DIR_FLAGS, '-w', '--workspace', '--filter', '-F', '-n', '--name', '-p', '--project', '--python', '--with', '-t', '--target', '--targets', '-e', '--scope', '--projects']);
const PNPM_VALUE_FLAGS = new Set([...VALUE_FLAGS].filter((flag) => flag !== '-w')); // en pnpm, -w no lleva valor
const WRAPPERS = new Set(['sudo', 'doas', 'time', 'nice', 'nohup', 'winpty', 'command', 'exec', 'env', 'call', 'cross-env', 'xvfb-run', 'stdbuf', 'unbuffer']);
const RUN_WRAPPERS = new Set(['uv', 'poetry', 'pipenv', 'pdm', 'hatch', 'rye', 'dotenv', 'conda', 'micromamba', 'pixi', 'bundle']);
const SHELLS = new Set(['cmd', 'powershell', 'pwsh', 'bash', 'sh', 'zsh']);
const MONOREPO = new Set(['turbo', 'nx', 'lerna']); // lanzan las pruebas de los paquetes de un monorepo

// Lo que hace que una orden de pruebas no ejecute ninguna: ayuda, versión, listados…
const NO_RUN = new Set(['--help', '--version', '--collect-only', '--co', '--list-tests', '--listtests', '--list', '--dry-run', '--no-run', '--showconfig',
  '--show-only', '--fixtures', '--markers', '--setup-plan', '--setup-only', '--clearcache', '--init', '--listenvs', '--listenvs-all', '--just-print', '--recon', '-?', '/?']);
const NO_RUN_BY_EXE = {
  pytest: ['-h', '-V'], 'py.test': ['-h', '-V'], jest: ['-h'], vitest: ['-h'], mocha: ['-h'], phpunit: ['-h'], rspec: ['-h'], ctest: ['-N'], make: ['-n'],
  tox: ['-l', '-a'], nox: ['-l'], go: ['-list', '-c'], dotnet: ['-t', '-h'], gradle: ['-m'], gradlew: ['-m'],
};
function noRun(exe, args) {
  const own = NO_RUN_BY_EXE[exe] || [];
  return args.some((arg) => { const name = arg.split('=')[0]; return NO_RUN.has(name.toLowerCase()) || own.includes(name); });
}

// ¿Pasa solo una parte de la batería? Un archivo o un caso concretos, o un filtro por nombre.
// Devuelve qué parte ('' si es la batería entera). Con un gestor de paquetes solo cuenta lo que
// llega al guion de pruebas («npm test -- archivo», «yarn test archivo»); lo que elige paquetes
// de un monorepo (--filter, -w) ya lo dicen `scope` y `select`.
const PACKAGERS = new Set(['pnpm', 'yarn', 'bun']);
const PART_FLAGS = new Set(['-t', '--testNamePattern', '--test-name-pattern', '--grep', '-g', '--fgrep', '-k', '--lf', '--last-failed', '-run', '--filter', '--tests',
  '--only', '--test-only', '--onlyChanged', '--changed', '--findRelatedTests', '--testPathPattern', '--testPathPatterns', '--onlyFailures', '-Dtest']);
// Opciones cuyo valor es un archivo que no es una prueba (--import ./preparar.js).
const FILE_FLAGS = new Set(['--import', '--require', '-r', '--loader', '--experimental-loader', '--config', '-c', '--setupFiles', '--reporter', '--rootdir', '--rootDir',
  '--cov-config', '--project', '-p', '--tsconfig', '--env-file', '--test-reporter', '--test-reporter-destination', '--outputFile', '--junitxml', '--log-file', '-o', '--output',
  '-f', '--file', '--manifest-path', '--settings', '--basetemp', '--cache-dir', '--coverageDirectory', '--results-directory']);
const TEST_FILE = /::|\.(?:[cm]?[jt]sx?|py|rb|php|go|rs|cs|java|kt|ps1)$/i;
const LAUNCHER = /(^|[\\/])(?:(?:jest|vitest|mocha)(?:\.[cm]?js)?|manage\.py|artisan)$/i; // el programa que las lanza, no una prueba
// Una carpeta de dentro («tests/unit», «./pkg/a»): tampoco es la batería entera («tests/» y «./...» sí).
function subFolder(arg) {
  const p = arg.replace(/^\.[\\/]/, '').replace(/[\\/]+$/, '');
  return /[\\/]/.test(p) && !p.endsWith('...');
}
// Un patrón que no coge todas: «test/optimi*.test.js», «test/unit/**/*.test.js». («test/**/*.test.js»
// y «*.test.js», en la carpeta de pruebas o en la del código, sí son todas.)
function narrowGlob(arg) {
  const p = arg.replace(/^\.[\\/]/, '').split('\\').join('/').replace(/^(?:tests?|__tests__|specs?|src)\//i, '');
  return !/^(?:\*\*\/)*\*{1,2}(?:\.[\w{},]+)*$/.test(p);
}
const GO_SWITCHES = new Set(['-v', '-race', '-short', '-cover', '-json', '-failfast', '-x', '-a', '-i', '-msan', '-asan', '-trimpath', '-work', '-benchmem', '-fullpath']);
// pytest: el marcador («-m smoke») y lo que deja pruebas fuera tampoco son la batería entera.
const PYTEST_PART = new Set(['-m', '--deselect', '--ignore', '--ignore-glob', '--sw', '--stepwise']);
function partOf(exe, args) {
  if (MONOREPO.has(exe)) return '';
  const cut = args.indexOf('--');
  let own = args;
  let pytest = exe === 'pytest' || exe === 'py.test';
  // «python -m pytest …»: lo suyo va detrás del módulo (el «-m» de delante es de Python).
  const module = /^python[0-9.]*$/.test(exe) || exe === 'py' ? args.indexOf('-m') : -1;
  if (module >= 0 && args[module + 1] === 'pytest') { own = args.slice(module + 2); pytest = true; }
  const picks = (flag) => PART_FLAGS.has(flag) || (pytest && PYTEST_PART.has(flag));
  if (exe === 'npm' || PACKAGERS.has(exe)) {
    // Lo que va detrás del nombre del guion («npm test archivo») y lo que va detrás de «--».
    const at = args.findIndex((a) => isTestScript(a) || (exe === 'npm' && (a === 't' || a === 'tst')) || RUNNERS.has(exeName(a)));
    const after = at >= 0 ? args.slice(at + 1, cut > at ? cut : undefined) : [];
    own = [...after, ...(cut >= 0 ? args.slice(cut + 1) : [])];
  }
  // Sin las redirecciones («> /dev/null», «2>errores.txt»): su destino no es lo que se prueba.
  own = own.filter((a, i) => !/^(?:\d*>>?|&>>?|<)/.test(a) && !(i > 0 && /^(?:\d*>>?|&>>?|<)$/.test(own[i - 1])));
  const chosen = own.filter((a, i) => {
    if (a.startsWith('-')) return picks(a.split('=')[0]) && !(a === '--filter' && exe !== 'dotnet' && exe !== 'php' && exe !== 'phpunit');
    if (i > 0 && picks(own[i - 1])) return true; // el valor de un filtro
    if (i > 0 && (FILE_FLAGS.has(own[i - 1]) || VALUE_FLAGS.has(own[i - 1]))) return false; // el de otra opción, no
    if (a.includes('*')) return narrowGlob(a);
    return !LAUNCHER.test(a) && (TEST_FILE.test(a) || subFolder(a));
  });
  // go test <paquete>: cualquiera que no sea «./...» (todos) es una parte.
  // (Solo lo que tiene forma de paquete, «./pkg» o «ejemplo.com/app/pkg»: el «1» de «-count 1» no lo es.)
  // Ni el valor de una opción («-coverprofile ./cobertura.out»): solo las de sí o no van sin valor.
  if (exe === 'go') {
    const valueOf = (i) => i > 0 && own[i - 1].startsWith('-') && !own[i - 1].includes('=') && !GO_SWITCHES.has(own[i - 1].replace(/^--/, '-'));
    chosen.push(...own.filter((a, i) => /^\.{1,2}[\\/]|\//.test(a) && !a.startsWith('-') && a !== './...' && !valueOf(i) && !chosen.includes(a)));
  }
  // cargo test <nombre>: un filtro sin opción.
  if (exe === 'cargo') {
    const names = positionals(own, new Set([...VALUE_FLAGS, ...FILE_FLAGS])).pos.filter((a) => !['test', 't', 'nextest', 'run'].includes(a));
    chosen.push(...names);
  }
  return chosen.join(' ');
}

// Argumentos sin opciones: { pos, dir, flags, values, first }. `first` es dónde empieza el
// primero; `values(…opciones)`, los valores dados a esas opciones. Lo que va tras «--» es
// para el programa, no cuenta.
function positionals(args, valueFlags = VALUE_FLAGS) {
  const pos = [];
  const flags = new Set();
  const given = [];
  let dir = '';
  let first = args.length;
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--') break;
    if (a.startsWith('-')) {
      const eq = a.indexOf('=');
      const flag = eq > 0 ? a.slice(0, eq) : a;
      flags.add(flag);
      const value = eq > 0 ? a.slice(eq + 1) : valueFlags.has(flag) ? (args[i + 1] || '') : null;
      if (value !== null) given.push([flag, value]);
      if (DIR_FLAGS.has(flag)) dir = value || '';
      if (eq < 0 && valueFlags.has(flag)) i += 1;
      continue;
    }
    if (!pos.length) first = i;
    pos.push(a);
  }
  const values = (...names) => given.filter(([flag, value]) => names.includes(flag) && value).flatMap(([, value]) => value.split(','));
  return { pos, dir, flags, values, first };
}

// Para nombrar una orden de pruebas en los avisos: el ejecutable y, como mucho, dos palabras
// sencillas («npm test», «npm run test:unit»). Nunca sus argumentos ni las variables que
// lleve delante: pueden ser claves, y el aviso va al registro y a una notificación.
// (Tampoco cualquier palabra suelta: en «npm test --token abc», «abc» es el valor de una opción.)
const SAFE_WORD = /^(?:test(?::[\w:.-]{1,24})?|t|tst|run|run-script|exec|x|dlx|verify|install|package|deploy|integration-test|check|build|spec|nextest|clean|affected|run-many|manage\.py|artisan)$/;
const labelOf = (exe, words) => [exe, ...words.filter((word) => SAFE_WORD.test(word)).slice(0, 2)].join(' ');

// Si las palabras son una orden que pasa pruebas: { dir, scope, select, label } con la
// carpeta que fija la propia orden ('' si no fija ninguna) y lo que prueba —'exact', el
// proyecto de esa carpeta; 'under', paquetes de dentro (un «workspace»): todos, o los que
// nombra `select`; 'tree', las dos cosas—. Si lanza otra línea de órdenes (bash -c "…"),
// { nested: [pruebas de esa línea] }. Si no, null.
function testSegment(words, shell = 'bash', depth = 0) {
  if (!words.length || depth > 3) return null;
  const exe = exeName(words[0]);
  const args = words.slice(1);
  const { pos, dir, flags, values, first } = positionals(args, exe === 'pnpm' ? PNPM_VALUE_FLAGS : VALUE_FLAGS);
  const dry = noRun(exe, args);
  const yes = (ok, scope = 'exact', select = null) => {
    if (!ok || dry) return null;
    const sel = partOf(exe, args);
    return { dir, scope, select, label: labelOf(exe, pos), ...(sel ? { part: true, sel } : {}) };
  };
  const again = (rest) => testSegment(rest, shell, depth + 1);
  // Lo que encuentra otra orden a la que esta llama, con la carpeta y el alcance de esta.
  const through = (rest, scope = 'exact', select = null) => {
    const found = again(rest);
    if (!found || found.nested) return found;
    const outer = found.scope === 'exact';
    return { ...found, dir: found.dir || dir, scope: outer ? scope : found.scope, select: outer ? select : found.select, label: `${exe} ${found.label}` };
  };
  // Lo que solo envuelve a otra orden.
  if (WRAPPERS.has(exe)) {
    let rest = args;
    while (rest.length && (rest[0].startsWith('-') || /^[A-Za-z_]\w*=/.test(rest[0]))) rest = rest.slice(1);
    return again(rest);
  }
  if (exe === 'timeout') { // timeout [opciones] 60 orden…
    let rest = args;
    while (rest.length && (rest[0].startsWith('-') || /^\d+(\.\d+)?[smhd]?$/.test(rest[0]))) rest = rest.slice(1);
    return again(rest);
  }
  if (exe === 'dotenv' && args.includes('--')) return again(args.slice(args.indexOf('--') + 1));
  if (RUN_WRAPPERS.has(exe) && ['run', 'exec'].includes(pos[0])) {
    // Lo que va detrás de «run», sin las opciones del envoltorio pero con las de la orden.
    let rest = args.slice(args.indexOf(pos[0]) + 1);
    while (rest.length && rest[0].startsWith('-')) rest = rest.slice(VALUE_FLAGS.has(rest[0]) ? 2 : 1);
    return exe === 'hatch' && isTestScript(rest[0]) ? yes(true) : again(rest);
  }
  if (SHELLS.has(exe)) {
    // «//c»: así lo escribe Git Bash para que no lo convierta en una ruta (cmd //c npm test).
    const at = args.findIndex((a) => /^(-c|-lc|-ic|-command|\/c|\/k|\/\/c|\/\/k)$/i.test(a));
    if (at < 0) return null;
    const inner = exe === 'cmd' ? 'cmd' : exe === 'powershell' || exe === 'pwsh' ? 'powershell' : 'bash';
    const nested = testRuns(args.slice(at + 1).join(' '), { shell: inner, depth: depth + 1 });
    return nested.length ? { nested } : null;
  }
  if (isRunner(words)) return yes(!(exe === 'vitest' && ['list', 'init'].includes(pos[0])));
  switch (exe) {
    case 'npm': {
      const all = flags.has('--workspaces') || flags.has('-ws');
      const named = values('-w', '--workspace');
      const scope = !all && !named.length ? 'exact' : flags.has('--include-workspace-root') || flags.has('-iwr') ? 'tree' : 'under';
      const select = all || !named.length ? null : named;
      if (pos[0] === 'exec' || pos[0] === 'x') return through(args.includes('--') ? args.slice(args.indexOf('--') + 1) : args.slice(first + 1), scope, select);
      return yes(pos[0] === 'test' || pos[0] === 't' || pos[0] === 'tst' || (['run', 'run-script'].includes(pos[0]) && isTestScript(pos[1])), scope, select);
    }
    case 'pnpm': case 'yarn': case 'bun': {
      const named = values('--filter', '-F');
      let scope = flags.has('-r') || flags.has('--recursive') || named.length ? 'under' : 'exact';
      let select = named.length ? named : null;
      let rest = pos;
      if (rest[0] === 'workspace') { scope = 'under'; select = [rest[1] || '']; rest = rest.slice(2); } // yarn workspace <paquete> test
      if (rest[0] === 'workspaces') { scope = 'under'; select = null; rest = rest.slice(rest[1] === 'foreach' ? 2 : 1); } // yarn workspaces foreach run test
      if (['exec', 'dlx', 'x'].includes(rest[0])) return through(args.slice(args.indexOf(rest[0]) + 1), scope, select);
      if (rest[0] === 'run') rest = rest.slice(1);
      if (isTestScript(rest[0]) || isRunner(rest)) return yes(true, scope, select);
      return rest.length && MONOREPO.has(exeName(rest[0])) ? through(args.slice(args.indexOf(rest[0])), scope, select) : null; // yarn turbo run test
    }
    case 'npx': case 'bunx': case 'pnpx': return through(args.slice(first));
    case 'turbo': {
      const named = values('--filter', '-F');
      return yes(isTestScript(pos[0]) || (pos[0] === 'run' && pos.slice(1).some(isTestScript)), named.length ? 'under' : 'tree', named.length ? named : null);
    }
    case 'nx': {
      const targets = args.flatMap((a, i) => (/^(-t|--targets?)$/.test(a) ? [args[i + 1] || ''] : /^--targets?=/.test(a) ? [a.slice(a.indexOf('=') + 1)] : [])).join(',').split(',');
      // nx test web · nx run web:test · nx run-many -t test --projects=web,api
      const named = isTestScript(pos[0]) && pos[1] ? [pos[1]] : pos[0] === 'run' ? [(pos[1] || '').split(':')[0]] : values('--projects', '-p');
      return yes(isTestScript(pos[0]) || pos[0] === 'affected:test' || (pos[0] === 'run' && /:test(:|$)/.test(pos[1] || ''))
        || (['run-many', 'affected'].includes(pos[0]) && targets.some(isTestScript)), named.length ? 'under' : 'tree', named.length ? named : null);
    }
    case 'lerna': {
      const named = values('--scope');
      return yes(pos[0] === 'test' || (pos[0] === 'run' && isTestScript(pos[1])), 'under', named.length ? named : null);
    }
    case 'node':
      return yes(args.includes('--test') || args.some((a, i) => a === '--run' && isTestScript(args[i + 1]))
        || args.some((a) => /(^|[\\/])(jest|vitest|mocha)(\.[cm]?js)?$/i.test(a)));
    case 'pytest': case 'py.test': case 'tox': case 'nox': case 'ctest': case 'phpunit': case 'rspec': return yes(true);
    case 'invoke-pester': { // sin -CI termina «bien» aunque fallen pruebas: lo dice su resumen
      const found = yes(true);
      return found && { ...found, weakExit: true };
    }
    case 'go': case 'deno': case 'dotnet': case 'swift': case 'mix': case 'flutter': case 'dart': case 'rails': case 'composer': case 'hatch':
      return yes(pos[0] === 'test');
    case 'rake': return yes(pos[0] === 'test' || pos[0] === 'spec');
    case 'php': return yes(/(^|[\\/])artisan$/.test(pos[0] || '') && pos[1] === 'test');
    case 'cargo': return yes(['test', 't', 'nextest'].includes(pos[0]));
    case 'mvn': case 'mvnw':
      if (args.some((a) => /^-D(skipTests|maven\.test\.skip)(=true)?$/i.test(a))) return null;
      return yes(pos.some((a) => ['test', 'verify', 'install', 'package', 'deploy', 'integration-test'].includes(a)));
    case 'gradle': case 'gradlew':
      if (args.some((a, i) => a === '-x' && /(^|:)test$/.test(args[i + 1] || ''))) return null;
      return yes(pos.some((a) => /^(?::?[\w-]+:)*(?:test|check|build)$/.test(a)));
    case 'make': return yes(pos.some((a) => a === 'test' || a === 'check'));
    default:
      if (/^python(\d+(\.\d+)?)?$/.test(exe) || exe === 'py') {
        const m = args.indexOf('-m');
        if (m >= 0) {
          const found = yes(['pytest', 'unittest', 'tox', 'nox'].includes(args[m + 1]) && !noRun(args[m + 1], args));
          return found && { ...found, label: `${exe} -m ${args[m + 1]}` };
        }
        return yes(/(^|[\\/])manage\.py$/.test(pos[0] || '') && pos[1] === 'test'); // Django
      }
      return null;
  }
}

// PowerShell: Start-Process <programa> -ArgumentList '…','…' (también «start» y «saps»), una
// forma frecuente de lanzar las pruebas con la salida a un archivo. `text`: lo que va detrás
// de Start-Process, tal cual (con sus comillas). Lo que lance se mira como otra línea; su
// código de salida no es el de las pruebas (Start-Process termina bien aunque fallen), así
// que un éxito solo lo dice su salida, si se ve. Sin -Wait ni -PassThru va en segundo plano.
const START = new Set(['start-process', 'saps', 'start']);
function startProcess(text, depth) {
  const toks = String(text).match(/'(?:[^']|'')*'|"(?:[^"`]|`.)*"|,|[^\s,]+/g) || [];
  const unq = (s) => (/^'.*'$/s.test(s) ? s.slice(1, -1).replace(/''/g, "'") : /^".*"$/s.test(s) ? s.slice(1, -1) : s);
  // Un valor, o una lista separada por comas ('/c','npm test').
  const list = (from) => {
    const vals = from < toks.length ? [toks[from]] : [];
    let j = from + 1;
    while (toks[j] === ',' && j + 1 < toks.length) { vals.push(toks[j + 1]); j += 2; }
    return [vals, j];
  };
  let file = null;
  let argv = null;
  let wait = false;
  const positional = [];
  for (let i = 0; i < toks.length;) {
    const t = toks[i];
    if (/^-[a-z]/i.test(t)) {
      const name = t.toLowerCase().replace(/:$/, '');
      if (name === '-wait' || name === '-passthru') { wait = true; i += 1; continue; }
      if (/^-(f|file\w*|path|a|args|arg\w*|wo|work\w*|r\w*|window\w*|verb|cred\w*|env\w*)$/.test(name) && !/^-(nonewwindow|loaduserprofile|useNewEnvironment)$/i.test(name)) {
        const [vals, j] = list(i + 1);
        if (/^-(f|file\w*|path)$/.test(name)) file = vals[0] || null;
        else if (/^-(a|args|arg\w*)$/.test(name)) argv = vals;
        i = j;
        continue;
      }
      i += 1; // una opción sin valor (-NoNewWindow…)
      continue;
    }
    if (t === ',' || /^[;|)}]/.test(t)) { if (/^[;|)}]/.test(t)) break; i += 1; continue; }
    const [vals, j] = list(i);
    positional.push(vals);
    i = j;
  }
  if (!file && positional.length) file = positional.shift()[0];
  if (!argv && positional.length) argv = positional.shift();
  if (!file) return null;
  const nested = testRuns([unq(file), ...(argv || []).map(unq)].join(' '), { shell: 'powershell', depth: depth + 1 });
  if (!nested.length) return null;
  return { nested: nested.map((run) => ({ ...run, exit: run.exit === 'own' ? 'pipe' : run.exit, background: run.background || !wait })) };
}

// En Windows, Git Bash escribe las rutas de disco como /c/proyecto (o /mnt/c, /cygdrive/c).
function nativeDir(dir, shell, platform = process.platform) {
  if (platform !== 'win32' || shell !== 'bash' || !dir) return dir;
  const m = /^\/(?:mnt\/|cygdrive\/)?([a-zA-Z])(?:\/(.*))?$/.exec(dir);
  return m ? `${m[1].toUpperCase()}:\\${(m[2] || '').split('/').join('\\')}` : dir;
}
// «~» y las variables de la carpeta personal, al principio de una ruta.
const expandHome = (dir) => dir.replace(/^(?:~|\$HOME|\$\{HOME\}|\$env:USERPROFILE|\$env:HOME|%USERPROFILE%)(?=$|[\\/])/i, () => os.homedir());

const CD = new Set(['cd', 'chdir', 'pushd', 'set-location', 'push-location', 'sl']);
const KEYWORDS = new Set(['do', 'then', 'else', 'if', 'elif', 'while', 'until', '!']); // «for …; do npm test; done»
const CLOSERS = new Set(['done', 'fi', 'esac']);
const BRANCHES = new Set(['then', 'else', 'elif', 'do']); // lo que va detrás puede no ejecutarse
const SEARCHERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'findstr']); // terminan con error si no encuentran nada
// Órdenes de PowerShell que no cambian el código de salida (el de la última orden nativa).
const PS_BUILTIN = new Set(['echo', 'select', 'sort', 'where', 'foreach', 'tee', 'measure', 'ft', 'fl', 'cd', 'sl', 'pwd', 'ls', 'dir', 'cat', 'type', 'gc', 'popd', 'pushd', 'chdir', '%', '?']);
const isCmdlet = (words) => !words.length || /^\$/.test(words[0]) || /^[a-z]+-[a-z]+$/i.test(words[0]) || PS_BUILTIN.has(words[0].toLowerCase());

// Lo que el código de salida de la línea dice de la orden `i`:
//   cond  'always' se ejecuta siempre · 'and' si lo anterior va bien («a && pruebas») ·
//         'cd' lo mismo, cuando lo anterior solo cambia de carpeta («cd app && pruebas») ·
//         'or' solo si lo anterior falla («a || pruebas») · 'maybe' va en una rama o un
//         bucle («if …; then pruebas; fi»): puede no ejecutarse
//   exit  'own' el código de la línea es el suyo · 'and' lo es si la línea va bien («pruebas
//         && b») · 'pipe' va por una tubería al final («pruebas | tail»: un fallo de la
//         línea es suyo, un éxito no dice nada) · 'hidden' no dice nada de ella
const HARMLESS = new Set(['true', ':', 'echo', 'printf', 'export', 'set', 'unset', 'pwd']);
function exitInfo(segs, i, shell) {
  let start = i;
  while (start > 0 && segs[start].op !== ';') start -= 1;
  let end = i;
  while (end + 1 < segs.length && segs[end + 1].op !== ';') end += 1;
  const before = segs.slice(start + 1, i + 1).map((s) => s.op);
  const after = segs.slice(i + 1, end + 1).map((s) => s.op);
  // (Un «cd» con la salida desviada, «cd x 2>/dev/null», puede fallar sin que se vea: no cuenta como solo «cd».)
  // Lo mismo si delante solo va algo que no puede fallar («true», «export CI=1», «echo…»).
  const assigns = (s) => s.words.length > 0 && s.words.every((w) => /^[A-Za-z_]\w*=/.test(w)); // «CI=true»
  const onlyCd = segs.slice(start, i).every((s) => (CD.has(exeName(s.words[0] || '')) || HARMLESS.has(exeName(s.words[0] || '')) || assigns(s)) && !/[<>]/.test(s.text));
  const cond = before.includes('||') ? 'or' : before.includes('&&') ? (onlyCd && before.every((op) => op === '&&') ? 'cd' : 'and') : 'always';
  const piped = after[0] === '|';
  const tail = after.includes('||') ? 'or' : after.includes('&&') ? 'and' : 'end';
  let last = i; // la última orden de su tubería: es la que lleva el «&»
  while (last + 1 < segs.length && segs[last + 1].op === '|') last += 1;
  // Lo que solo cierra un bucle o una condición («done», «fi») no cambia el código de salida.
  let lastReal = segs.length - 1;
  while (lastReal > i && (!segs[lastReal].words.length || CLOSERS.has(segs[lastReal].words.join(' ')))) lastReal -= 1;
  let exit;
  if (shell === 'powershell') {
    // PowerShell da el código de la última orden nativa, vaya o no por una tubería.
    exit = tail === 'or' || segs.slice(i + 1).some((s) => !isCmdlet(s.words)) ? 'hidden' : tail === 'and' ? 'and' : 'own';
  } else if (end < lastReal) exit = 'hidden'; // después van otras órdenes
  else if (piped) exit = tail === 'end' && !SEARCHERS.has(exeName(segs[last].words[0] || '')) ? 'pipe' : 'hidden';
  else exit = tail === 'end' ? 'own' : tail === 'and' ? 'and' : 'hidden';
  return { cond, exit, background: segs[last].background };
}
// Lo mismo para unas pruebas que van dentro de otra línea (bash -c "…").
function mergeExit(outer, inner) {
  const conds = [outer.cond, inner.cond];
  const cond = ['or', 'maybe', 'and', 'cd'].find((c) => conds.includes(c)) || 'always';
  let exit = 'hidden';
  if (outer.exit === 'own') exit = inner.exit;
  else if (outer.exit === 'and' && (inner.exit === 'own' || inner.exit === 'and')) exit = 'and';
  else if (outer.exit === 'pipe' && (inner.exit === 'own' || inner.exit === 'pipe')) exit = 'pipe';
  return { cond, exit, background: outer.background || inner.background };
}

// Las pruebas que pasa una línea de órdenes: [{ dir, scope, select, cond, exit, background,
// text }]. `dir` es la carpeta (relativa a la de trabajo, o absoluta; '' si es la de
// trabajo); `text`, cómo nombrarlas en un aviso (sin argumentos).
function testRuns(command, { shell = 'bash', depth = 0 } = {}) {
  if (typeof command !== 'string' || !command.trim() || depth > 3) return [];
  const segs = splitCommands(command, shell).map((seg) => ({ ...seg, raw: rawTokens(seg.text), words: tokens(seg.text) }));
  const runs = [];
  let cd = '';
  let before = ''; // la carpeta anterior, para «cd -»
  const scopes = []; // la carpeta al abrir cada subproceso «( … )»
  const pushed = []; // y al hacer cada pushd
  let over = false; // tras un «exit» o un «return» que se ejecuta siempre, lo demás no se ejecuta
  let blocks = 0; // dentro de un «if … fi» o de un bucle, lo que haya puede no ejecutarse
  segs.forEach((seg, i) => {
    if (over) return;
    const lead = (seg.words[0] || '').toLowerCase();
    if (['if', 'for', 'while', 'until', 'case'].includes(lead)) blocks += 1;
    if (CLOSERS.has(lead)) blocks = Math.max(0, blocks - 1);
    const head = seg.raw[0] || '';
    const foot = seg.raw[seg.raw.length - 1] || '';
    const opens = isQuoted(head) ? 0 : (/^\(+/.exec(head) || [''])[0].length;
    const closes = isQuoted(foot) ? 0 : (/\)+$/.exec(foot) || [''])[0].length;
    for (let n = 0; n < opens; n += 1) scopes.push(cd);
    let words = seg.words;
    // PowerShell: «$p = Start-Process …» (el resultado se guarda en una variable).
    if (shell === 'powershell' && words.length > 2 && /^\$[\w:]+$/.test(words[0]) && words[1] === '=') words = words.slice(2);
    // Lo que va delante de la orden: «& npm.cmd …», VAR=x, y las palabras de un bucle o una condición.
    let branch = false;
    let negated = false; // «! pruebas»: la línea termina bien si fallan
    while (words.length && (words[0] === '&' || /^\$?[A-Za-z_][\w:]*=/.test(words[0]) || KEYWORDS.has(words[0]))) {
      if (BRANCHES.has(words[0])) branch = true;
      if (words[0] === '!') negated = true;
      words = words.slice(1);
    }
    const exe = words.length ? exeName(words[0]) : '';
    // (En una tubería, «exit 0 | cat», solo termina su propio proceso.)
    const piped = seg.op === '|' || (segs[i + 1] || {}).op === '|';
    if ((exe === 'exit' || exe === 'return') && !branch && !piped && !blocks && !seg.background && !scopes.length && exitInfo(segs, i, shell).cond === 'always') { over = true; return; }
    if (CD.has(exe)) {
      if (exe === 'pushd' || exe === 'push-location') pushed.push(cd);
      let to = words.slice(1).find((w) => !w.startsWith('-') && !/^\/[a-z]$/i.test(w)) || ''; // sin opciones ni el «/d» de cmd
      if (words[1] === '-') [cd, before] = [before, cd];
      else if (to) {
        to = nativeDir(expandHome(to), shell);
        before = cd;
        cd = path.isAbsolute(to) ? to : path.join(cd, to);
      }
    } else if (exe === 'popd' || exe === 'pop-location') {
      if (pushed.length) cd = pushed.pop();
    } else if (exe) {
      let found;
      if (shell === 'powershell' && START.has(exe)) {
        const at = /(?:^|[\s;(=&])(?:start-process|saps|start)(?=\s)/i.exec(seg.text);
        found = at ? startProcess(seg.text.slice(at.index + at[0].length), depth) : null;
      } else found = testSegment(words, shell, depth);
      if (found) {
        const info = exitInfo(segs, i, shell);
        if (branch && info.cond !== 'or') info.cond = 'maybe';
        if (negated) info.exit = 'hidden';
        if (found.weakExit && info.exit === 'own') info.exit = 'pipe'; // un fallo es suyo; un éxito no dice nada
        const place = (dir) => { const d = nativeDir(expandHome(dir || ''), shell); return d && !path.isAbsolute(d) ? path.join(cd, d) : (d || cd); };
        if (found.nested) for (const run of found.nested) runs.push({ ...run, ...mergeExit(info, run), dir: place(run.dir) });
        else runs.push({ ...info, dir: place(found.dir), scope: found.scope, select: found.select || null, text: found.label, ...(found.part ? { part: true, sel: found.sel } : {}) });
      }
    }
    // Al cerrar un subproceso, la carpeta vuelve a ser la de antes.
    for (let n = 0; n < closes && scopes.length; n += 1) cd = scopes.pop();
  });
  return runs;
}
// La carpeta en la que una línea pasa pruebas (la primera, si pasa varias), o null.
const testInvocation = (command, options) => { const runs = testRuns(command, options); return runs.length ? runs[0].dir : null; };
const isTestCommand = (command, options) => testRuns(command, options).length > 0;

// Por si de la salida solo queda el final («| tail -12»), el detalle de una comprobación fallida. Solo
// cuenta si no se ve un resumen de éxito: una prueba que pasa puede llamarse «lanza AssertionError».
const FAIL_DETAIL = [/\bAssertionError\b/, /^\s*code: 'ERR_(?:ASSERTION|TEST_FAILURE)'/m, /^\s+at .*\(node:internal\/test_runner\//m, /^\s*(?:operator: '\w+'|generatedMessage: (?:true|false)|diff: 'simple'),?\s*$/m];
// El resumen con el que las herramientas de pruebas dicen que algo ha fallado.
const FAIL_OUTPUT = [
  /^\s*(?:ℹ|#) (?:fail|cancelled) [1-9]\d*\s*$/m, /^✖ failing tests:/m, /^\s*✖ .+\(\d+(?:\.\d+)?ms\)\s*$/m, /^\s*not ok \d+(?!.*#\s*(?:TODO|SKIP))/im, // node --test, TAP
  /^\s*Tests?(?: Suites| Files)?:?\s+(?:.*\D)?[1-9]\d* failed\b/m, // jest, vitest
  /^\s*[1-9]\d* failing\b/m, // mocha
  /^(?:=+ )?(?:.*, )?[1-9]\d* (?:failed|errors?)\b.* in [\d.]+s/m, // pytest
  /^FAILED \((?:failures|errors)=\d+/m, // unittest
  /^(?:--- FAIL:|FAIL\s|FAIL$)/m, // go test (y los archivos de jest)
  /^test result: FAILED\./m, /^error: test failed/m, /^error: could not compile/m, // cargo
  /^(?:Failed!|Con error!)\s+-\s/m, /^Build FAILED\./m, // dotnet
  /^\[ERROR\] Tests run:.*(?:Failures|Errors): [1-9]/m, /^\[INFO\] BUILD FAILURE/m, /^BUILD FAILED\b/m, // Maven, Gradle
  /^(?:FAILURES|ERRORS)!\s*$/m, // PHPUnit
  /^\d+ examples?, [1-9]\d* failures?\b/m, // RSpec
  /^Tests Passed: \d+, Failed: [1-9]/m, // Pester
  /^make(?:\[\d+\])?: \*\*\* /m, // make
  /^npm (?:ERR!|error) (?:Test failed|Lifecycle script .?test\S*.? failed)/m, // npm
];

// El resumen con el que dicen que han pasado. Solo se usa cuando el código de salida no es el
// suyo («npm test | tail», «npm test; echo fin»): sin él, que no se vea un fallo no dice nada (la
// salida puede ir a un archivo, o quedar solo su principio).
const PASS_OUTPUT = [
  /^\s*(?:ℹ|#) fail 0\s*$/m, // node --test, TAP
  /^\s*Tests?:?\s+(?:.*\D)?[1-9]\d* passed\b/m, /^\s*Test Files\s+[1-9]\d* passed\b/m, // jest, vitest
  /^\s*[1-9]\d* passing\b/m, // mocha
  /^(?:=+ )?[1-9]\d* passed\b.* in [\d.]+s/m, // pytest
  /^OK(?: \(.*\))?\s*$/m, // unittest, PHPUnit
  /^(?:ok\s+\S+\s+[\d.]+s|PASS\s*$)/m, // go test
  /^test result: ok\./m, // cargo
  /^(?:Passed!|Correctas!|Superado!)\s+-\s/m, // dotnet
  /^\[INFO\] Tests run: [1-9]\d*, Failures: 0, Errors: 0/m, /^\[INFO\] BUILD SUCCESS\b/m, /^BUILD SUCCESSFUL\b/m, // Maven, Gradle
  /^[1-9]\d* examples?, 0 failures\b/m, // RSpec
  /^Tests Passed: [1-9]\d*, Failed: 0\b/m, // Pester
];
// …salvo que diga que no se ha ejecutado ninguna.
const NONE_OUTPUT = [/^\s*(?:ℹ|#) (?:tests|pass) 0\s*$/m, /\bno tests ran\b/i, /^Ran 0 tests\b/m, /^\s*0 passing\b/m, /^0 examples?,/m, /\bNo tests found\b/i, /^\[INFO\] Tests run: 0,/m];
// «fail 0» junto a «pass 0» y ningún «pass N»: no ha fallado nada porque no se ha ejecutado nada.
const TAP_NONE = /^\s*(?:ℹ|#) pass 0\s*$/m;
const TAP_SOME = /^\s*(?:ℹ|#) pass [1-9]\d*\s*$/m;
const passSeen = (text) => PASS_OUTPUT.some((re, i) => re.test(text) && !(i === 0 && TAP_NONE.test(text) && !TAP_SOME.test(text)));
// «cd carpeta && pruebas» que falla porque no existe la carpeta: no han llegado a ejecutarse.
const CD_FAILED = /\bcd: .{0,300}(?:No such file or directory|Not a directory|Permission denied|too many arguments|(?:OLDPWD|HOME) not set)|Cannot find path|No se encuentra la ruta|cannot find the path/i;

// Cómo han ido unas pruebas, por cómo ha terminado su línea: 'passed', 'failed', 'launched'
// (en segundo plano: aún no se sabe) o null si no se puede decir (ni que se hayan ejecutado).
// failed: la línea terminó con error; output: el final de lo que escribió.
// partial: no se tiene lo que escribió (el aviso era demasiado grande).
// shared: la línea pasa más de una batería (el resumen de una no acredita la otra).
function outcome(run, { failed = false, output = '', interrupted = false, background = false, partial = false, shared = false } = {}) {
  if (interrupted) return null;
  if (background || run.background) return failed ? null : 'launched'; // si falla al lanzarlas, no se han lanzado
  if (run.cond === 'or') return failed && run.exit === 'own' ? 'failed' : null; // «a || pruebas»: si a va bien, no se ejecutan
  const text = partial ? '' : String(output || ''); // sin su salida no se puede decir
  const summary = () => passSeen(text) && !NONE_OUTPUT.some((re) => re.test(text));
  // (Con dos baterías en la línea, el resumen de éxito de una no quita el detalle del fallo de la otra.)
  // El detalle de un fallo cuenta siempre, salvo en la línea de una prueba que pasa (su nombre puede
  // decir «AssertionError»): un resumen de éxito no lo quita, que el guion puede pasar dos baterías.
  const bad = () => FAIL_OUTPUT.some((re) => re.test(text)) || FAIL_DETAIL.some((re) => re.test(text.replace(/^\s*(?:[✔✓√]|ok \d+\b|PASS\b).*$/gm, '')));
  const good = () => !shared && summary();
  const clear = failed ? run.exit === 'own' || run.exit === 'pipe' : run.exit === 'own' || run.exit === 'and'; // ¿lo dice el código de salida?
  // En una rama o un bucle solo se sabe que se han ejecutado si la línea falla por ellas o se ve su resumen.
  if (run.cond === 'maybe') return (failed && clear) || bad() ? 'failed' : null;
  // «a && pruebas» que falla: puede haber fallado «a», y entonces ni se han ejecutado.
  if (failed && clear && run.cond === 'and') return bad() ? 'failed' : null;
  // Sin su salida no se sabe si falló el «cd»; con el resumen de fallo a la vista, sí han fallado ellas.
  if (failed && clear && run.cond === 'cd' && !bad() && (partial || CD_FAILED.test(text))) return null;
  // Termina bien, pero dice que no ha ejecutado ninguna («No tests found»): eso no acredita nada.
  if (clear && !failed && NONE_OUTPUT.some((re) => re.test(text)) && !passSeen(text)) return null;
  if (clear) return failed ? 'failed' : 'passed';
  // Con dos baterías en la línea no se sabe de cuál es el resumen de fallo, pero han fallado: se apunta
  // a las dos (de más, se resuelve pasando cada una; de menos, dejaría en verde lo que falla).
  if (bad()) return 'failed';
  return good() ? 'passed' : null; // con el resultado tapado, solo vale un resumen de éxito a la vista
}

module.exports = { splitCommands, testRuns, testInvocation, isTestCommand, outcome, nativeDir, baseName };
