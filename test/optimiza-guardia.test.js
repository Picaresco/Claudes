// La guardia de la preparación en segundo plano de «Optimiza» (src/main/optimize-guard.js): qué
// puede hacer el Claude Code sin interfaz en la copia del proyecto, y que todo lo demás se rechaza.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { MEASURE_DIR, decide, commandProblem, checkManifest, inside, windowsPath, createGuardServer, guardSettings } = require('../src/main/optimize-guard');
const { tempDir } = require('./helpers');

function workshop(t) {
  const root = fs.realpathSync.native(tempDir(t, 'claudhome-taller-'));
  fs.mkdirSync(path.join(root, 'src'));
  fs.mkdirSync(path.join(root, '.git'));
  fs.writeFileSync(path.join(root, 'src', 'a.js'), 'x');
  return root;
}
const ev = (tool_name, tool_input, cwd) => ({ hook_event_name: 'PreToolUse', tool_name, tool_input, cwd });

test('las rutas: dentro de la copia sí; fuera, de red, cortas o relativas a otra unidad, no', (t) => {
  const root = workshop(t);
  assert.equal(windowsPath('/c/Users/x'), 'C:\\Users\\x');
  assert.equal(windowsPath('D:/a/b'), 'D:\\a\\b');
  assert.equal(windowsPath('src/a.js'), null);
  assert.ok(inside(root, path.join(root, 'src', 'a.js')));
  assert.ok(inside(root, 'src/nuevo.js'));
  assert.ok(inside(root, root));
  assert.ok(inside(root, `/${root[0].toLowerCase()}/${root.slice(3).replace(/\\/g, '/')}/src`));
  assert.ok(!inside(root, path.dirname(root)));
  assert.ok(!inside(root, '../fuera.js'));
  assert.ok(!inside(root, `${root}-otra\\a.js`)); // el mismo principio no basta
  assert.ok(!inside(root, '\\\\servidor\\recurso\\a.js'));
  assert.ok(!inside(root, '/tmp/a'));
  assert.ok(!inside(root, 'C:archivo.txt'));
  assert.ok(!inside(root, 'C:\\Users\\ALBERT~1.DIA\\a.js'));
});

test('herramientas: leer dentro, escribir según el paso, nunca .git ni lo desconocido', (t) => {
  const root = workshop(t);
  const medida = { root, step: 'medida' };
  const mejora = { root, step: 'mejora' };
  const a = path.join(root, 'src', 'a.js');
  const bench = path.join(root, MEASURE_DIR, 'medir.js');
  assert.equal(decide(mejora, ev('Read', { file_path: a })).allow, true);
  assert.equal(decide(mejora, ev('Read', { file_path: 'C:\\Windows\\win.ini' })).allow, false);
  assert.equal(decide(mejora, ev('Grep', { pattern: 'x' })).allow, true);
  assert.equal(decide(mejora, ev('Glob', { pattern: '**/*.js' })).allow, true);
  assert.equal(decide(mejora, ev('Glob', { pattern: 'C:/Users/**/*.txt' })).allow, false);
  assert.equal(decide(mejora, ev('Glob', { pattern: '../**/*' })).allow, false);
  // Paso «medida»: solo los guiones de medida.
  assert.equal(decide(medida, ev('Write', { file_path: bench })).allow, true);
  assert.match(decide(medida, ev('Edit', { file_path: a })).reason, /solo se escribe en \.claudhome-medida/);
  // Paso «mejora»: la copia, pero no .git ni la medida ya fijada.
  assert.equal(decide(mejora, ev('Edit', { file_path: a })).allow, true);
  assert.equal(decide(mejora, ev('Write', { file_path: 'src/nuevo.js' }, root)).allow, true);
  assert.match(decide(mejora, ev('Write', { file_path: bench })).reason, /la medida ya está fijada/);
  assert.match(decide(mejora, ev('Write', { file_path: path.join(root, '.git', 'config') })).reason, /\.git/);
  assert.equal(decide(mejora, ev('Write', { file_path: path.join(path.dirname(root), 'fuera.js') })).allow, false);
  assert.equal(decide(mejora, ev('NotebookEdit', { notebook_path: path.join(root, 'n.ipynb') })).allow, true);
  assert.equal(decide(mejora, ev('Bash', { command: `node ${MEASURE_DIR}/medir.js` })).allow, false);
  assert.equal(decide(medida, ev('Bash', { command: `node ${MEASURE_DIR}/medir.js` })).allow, true);
  // Sin efectos por sí mismas, sí; lo demás (web, MCP, lo que no se conoce), no.
  assert.equal(decide(mejora, ev('TodoWrite', { todos: [] })).allow, true);
  assert.equal(decide(mejora, ev('Task', { prompt: 'x' })).allow, true);
  for (const tool of ['WebFetch', 'WebSearch', 'mcp__algo__borrar', 'Desconocida', '']) assert.equal(decide(mejora, ev(tool, {})).allow, false, tool);
  assert.equal(decide(mejora, {}).allow, false);
  // Un cwd fuera de la copia no se usa para resolver rutas.
  assert.equal(decide(mejora, ev('Write', { file_path: 'x.js' }, path.dirname(root))).allow, true);
});

test('órdenes que se pueden ejecutar en la copia', (t) => {
  const root = workshop(t);
  const ok = [
    'npm test', 'npm run build', 'node --test', 'node src/a.js', 'git status --porcelain', 'git add -A && git commit -m "arreglo: fetch y remote del clone"',
    'git log --format=%H -1', 'git diff base..cabeza', 'git log HEAD~3..HEAD', 'printf "%s\\n" hola', 'ls 2>/dev/null', 'cd src && node a.js',
    `git -C "${root}" status`, `node "${path.join(root, 'src', 'a.js')}"`, `ls /${root[0].toLowerCase()}/${root.slice(3).replace(/\\/g, '/')}/src`,
    'node -e "console.log(\'...\')"', 'time node src/a.js', 'npm test -- --test-name-pattern="red"',
    // Lo que rechazaba por error en la prueba real: comentarios y expresiones regulares en el código.
    'node -e "// mide la media\nconsole.log(1)"', 'node -e "if (/if/.test(s)) console.log(2)"', 'node -e "const r = /^\\d+$/; console.log(r)"',
  ];
  for (const c of ok) assert.equal(commandProblem(c, { root }), null, c);
});

test('órdenes que se rechazan: red, instalar, subir, sistema, codificadas y rutas fuera', (t) => {
  const root = workshop(t);
  const no = {
    'curl https://ejemplo.com': /red/,
    'nslookup secreto.ejemplo.com': /red/,
    'ping -n 1 ejemplo.com': /red/,
    'Resolve-DnsName x.ejemplo.com': /red/,
    'node -e "require(\'dns\').lookup(\'x.y\', () => {})"': /red/,
    'node -e "require(\'node:https\').get(\'h\')"': /red/,
    'python -c "import socket; socket.create_connection((\'x\', 80))"': /red/,
    'node -e "require(\'child_process\').exec(\'calc\')"': /lanza otros programas/,
    'Invoke-WebRequest x': /red/,
    'node -e "fetch(\'https://x.y\')"': /red/,
    'git push origin main': /red con git/,
    'git -c a=b fetch': /red con git/,
    'git --no-pager pull': /red con git/,
    'git remote add o x': /red con git/,
    'git config --global user.name x': /configuración de git/,
    'npm install lodash': /instala/,
    'npm i': /instala/,
    'npx eslint .': /descargar/,
    'pip install numpy': /instala/,
    'python -m pip install x': /instala/,
    'reg add HKCU\\Software\\X': /sistema/,
    'shutdown /s': /sistema/,
    'powershell -enc SQBFAFgAIAAoAE4AZQB3AC0ATwBiAGoA': /codificada/,
    'eval "$x"': /texto como orden/,
    'cat ~/.bashrc': /carpetas del usuario/,
    'cat ~/.ssh/id_rsa': /red|carpetas del usuario/,
    'cat $HOME/.npmrc': /carpetas del usuario/,
    'type %USERPROFILE%\\x': /carpetas del usuario/,
    'echo $env:APPDATA': /carpetas del usuario/,
    'cat C:/Windows/win.ini': /fuera de la copia/,
    'cat /c/Users/otro/secreto.txt': /fuera de la copia/,
    'cat ../fuera.txt': /fuera de la copia/,
    'cd .. && rm -rf x': /fuera de la copia/,
    'rm -rf /tmp/x': /fuera de la copia/,
    'type \\\\servidor\\recurso\\x': /red/,
    'cat //servidor/recurso/x': /red/,
    'ls /home/otro': /fuera de la copia/,
    'cat /etc/passwd': /fuera de la copia/,
    '': /vacía/,
  };
  for (const [c, why] of Object.entries(no)) assert.match(String(commandProblem(c, { root })), why, c);
  assert.match(commandProblem('x'.repeat(20001), { root }), /demasiado larga/);
});

test('el manifiesto de la medida: completo y con órdenes que pasan la guardia', (t) => {
  const root = workshop(t);
  const good = {
    pruebas: 'npm test', comprobacion: `node ${MEASURE_DIR}/comprobar.js`,
    medidas: [{ nombre: 'Sumar 10 000 líneas', operacion: 'sumar() con 10 000 líneas', orden: `node ${MEASURE_DIR}/medir.js`, unidad: 'ms', mejor: 'menos' }],
  };
  const ok = checkManifest(good, { root });
  assert.equal(ok.ok, true);
  assert.equal(ok.manifest.medidas[0].mejor, 'menos');
  assert.equal(checkManifest({ ...good, comprobacion: undefined }, { root }).manifest.comprobacion, 'npm test'); // sin otra, valen las pruebas
  assert.equal(checkManifest({ ...good, medidas: [{ ...good.medidas[0], mejor: 'más' }] }, { root }).manifest.medidas[0].mejor, 'mas');
  const bad = (m) => checkManifest(m, { root }).errors.join(' | ');
  assert.match(bad(null), /no es un objeto/);
  assert.match(bad({ ...good, pruebas: 'curl x' }), /pruebas: usa la red/);
  assert.match(bad({ ...good, medidas: [] }), /de 1 a 3/);
  assert.match(bad({ ...good, medidas: Array(4).fill(good.medidas[0]) }), /de 1 a 3/);
  assert.match(bad({ ...good, medidas: [{ ...good.medidas[0], mejor: 'igual' }] }), /medida 1: falta/);
  assert.match(bad({ ...good, medidas: [{ ...good.medidas[0], orden: 'cat ../x' }] }), /medida 1: usa una ruta fuera/);
});

test('el servidor de la guardia: permite o rechaza, y rechaza lo cerrado, lo ilegible y lo enorme', async (t) => {
  const root = workshop(t);
  const logs = [];
  const guard = createGuardServer({ log: (x) => logs.push(x) });
  await guard.start();
  t.after(() => guard.stop());
  const url = guard.open('mejora-1', { root, step: 'mejora' });
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/guardia\/[0-9a-f]{32}\/mejora-1$/);
  assert.deepEqual(guardSettings(url), { hooks: { PreToolUse: [{ hooks: [{ type: 'http', url, timeout: 5 }] }] } });
  const post = async (u, body) => {
    const res = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    const text = await res.text();
    return { status: res.status, out: text ? JSON.parse(text).hookSpecificOutput : null };
  };
  const yes = await post(url, JSON.stringify(ev('Edit', { file_path: path.join(root, 'src', 'a.js') })));
  assert.deepEqual([yes.status, yes.out.permissionDecision, yes.out.hookEventName], [200, 'allow', 'PreToolUse']);
  const no = await post(url, JSON.stringify(ev('Bash', { command: 'git push' })));
  assert.equal(no.out.permissionDecision, 'deny');
  assert.match(no.out.permissionDecisionReason, /^ClaudHome: orden rechazada: usa la red con git/);
  assert.equal((await post(url, '{no es json')).out.permissionDecision, 'deny');
  assert.equal((await post(url, 'x'.repeat(4 * 1024 * 1024 + 10))).out.permissionDecision, 'deny');
  assert.equal((await post(url.replace('mejora-1', 'otra'), '{}')).out.permissionDecision, 'deny');
  assert.equal((await post(url.replace(/guardia\/[0-9a-f]+/, `guardia/${'0'.repeat(32)}`), '{}')).status, 404);
  assert.deepEqual(guard.denied('mejora-1').map((d) => d.tool), ['Bash', undefined, undefined]);
  assert.ok(logs.some((l) => /rechaza Bash/.test(l)));
  guard.step('mejora-1', 'medida');
  assert.equal((await post(url, JSON.stringify(ev('Edit', { file_path: path.join(root, 'src', 'a.js') })))).out.permissionDecision, 'deny');
  guard.close('mejora-1');
  assert.equal((await post(url, JSON.stringify(ev('Read', { file_path: path.join(root, 'src', 'a.js') })))).out.permissionDecision, 'deny');
});
