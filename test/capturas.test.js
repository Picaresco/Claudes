// Capturas de pantalla de SuperPowers (src/main/capture.js): qué se deja capturar y cargar, y el
// MCP de la app con herramientas por pestaña y resultados con imágenes (src/main/mcp.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const vm = require('vm');
const { resolveTarget, allowRequest, allowCdn, widthsFrom, report, proxyScript, fence, hardenNetwork, removeWebRtc, shownLabel, blockedAs, CAPTURE_TOOL, CDN_HOSTS } = require('../src/main/capture');
const { createMcp } = require('../src/main/mcp');
const { tempDir } = require('./helpers');

function project(t) {
  const dir = tempDir(t);
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>Hola</h1>');
  fs.writeFileSync(path.join(dir, 'docs', 'demo.htm'), '<p>demo</p>');
  fs.writeFileSync(path.join(dir, 'app.js'), 'x');
  return dir;
}

test('se captura una página del proyecto o de localhost, y nada más', (t) => {
  const dir = project(t);
  const outside = tempDir(t);
  fs.writeFileSync(path.join(outside, 'fuera.html'), '<p>fuera</p>');
  const roots = [dir];
  assert.equal(resolveTarget('index.html', roots).url, pathToFileURL(fs.realpathSync.native(path.join(dir, 'index.html'))).href);
  assert.equal(resolveTarget(path.join(dir, 'docs', 'demo.htm'), roots).label, path.join('docs', 'demo.htm'));
  assert.equal(resolveTarget('localhost:5173/citas', roots).url, 'http://localhost:5173/citas');
  assert.equal(resolveTarget('http://127.0.0.1:8080', roots).url, 'http://127.0.0.1:8080/');
  assert.equal(resolveTarget('http://[::1]:3000/', roots).url, 'http://[::1]:3000/');
  assert.throws(() => resolveTarget('https://example.com', roots), /no webs de internet/);
  assert.throws(() => resolveTarget('http://192.168.1.10:3000', roots), /no webs de internet/);
  assert.throws(() => resolveTarget('http://localhost.example.com', roots), /no webs de internet/);
  assert.throws(() => resolveTarget('ftp://localhost/x', roots), /no webs de internet/);
  assert.throws(() => resolveTarget('app.js', roots), /Solo se capturan páginas/);
  assert.throws(() => resolveTarget('no-existe.html', roots), /No encuentro/);
  assert.throws(() => resolveTarget(path.join(outside, 'fuera.html'), roots), /fuera de la carpeta/);
  assert.throws(() => resolveTarget('../' + path.basename(outside) + '/fuera.html', roots), /fuera de la carpeta|No encuentro/);
  assert.throws(() => resolveTarget('', roots), /Falta/);
  assert.throws(() => resolveTarget('index.html', []), /ya no está abierta/);
});

test('la carpeta en la que trabaja la sesión solo vale para las rutas relativas, y las rutas de red de fuera ni se abren', (t) => {
  const dir = project(t);
  // Relativa a una subcarpeta del proyecto.
  assert.equal(resolveTarget('demo.htm', [dir], path.join(dir, 'docs')).label, 'demo.htm');
  // Aunque la sesión trabaje fuera, eso no abre esa carpeta.
  const outside = tempDir(t);
  fs.writeFileSync(path.join(outside, 'x.html'), '<p>x</p>');
  assert.throws(() => resolveTarget(path.join(outside, 'x.html'), [dir], outside), /fuera de la carpeta/);
  // Una ruta de red de fuera se rechaza sin intentar abrirla (no se queda esperando a la red).
  const started = Date.now();
  assert.throws(() => resolveTarget('\\\\servidor-que-no-existe\\carpeta\\x.html', [dir]), /fuera de la carpeta/);
  assert.equal(allowRequest('file://servidor-que-no-existe/carpeta/x.css', [dir]), false);
  assert.ok(Date.now() - started < 1000);
});

test('un enlace dentro del proyecto que apunta fuera no sirve para salirse', (t) => {
  const dir = project(t);
  const outside = tempDir(t);
  fs.writeFileSync(path.join(outside, 'secreto.html'), '<p>x</p>');
  try {
    fs.symlinkSync(outside, path.join(dir, 'enlace'), 'junction');
  } catch {
    t.skip('no se pueden crear enlaces en este equipo');
    return;
  }
  assert.throws(() => resolveTarget('enlace/secreto.html', [dir]), /fuera de la carpeta/);
  assert.equal(allowRequest(pathToFileURL(path.join(dir, 'enlace', 'secreto.html')).href, [dir]), false);
});

test('lo que suele llevar claves no se captura ni se carga, aunque esté en el proyecto', (t) => {
  const dir = project(t);
  const roots = [dir];
  const make = (rel) => {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, 'x');
    return full;
  };
  const load = (full) => allowRequest(pathToFileURL(full).href, roots);
  for (const rel of ['.env', '.env.local', 'api/.ENV.production', '.git/config', '.git/COMMIT_EDITMSG', '.ssh/config', '.aws/credentials', '.npmrc', '.netrc', '_netrc',
    '.git-credentials', '.htpasswd', 'claves/servidor.pem', 'tls.key', 'cert.pfx', 'putty.ppk', 'id_ed25519', 'id_rsa.bak', 'credentials.json', 'secrets.yaml',
    'mi-secret-prod.json', 'service-account-prod.json', 'terraform.tfstate', 'prod.tfvars']) {
    assert.equal(load(make(rel)), false, rel);
  }
  assert.throws(() => resolveTarget(make('.git/informe.html'), roots), /claves/);
  assert.throws(() => resolveTarget(make('.env.html'), roots), /claves/);
  // Las páginas y sus piezas normales siguen funcionando.
  for (const rel of ['credentials.html', 'secretos.html', 'js/credentials.js', 'css/env.css', 'img/key.png', 'environment.js', '.github/pagina.html', '.claude/worktrees/idea/index.html', 'datos.json', 'key', 'src/ssh/cliente.js']) {
    assert.equal(load(make(rel)), true, rel);
  }
  // Un enlace con otro nombre, o un nombre que Windows entiende de otra manera, no lo cuelan.
  fs.symlinkSync(path.join(dir, '.git'), path.join(dir, 'fotos'), 'junction');
  assert.equal(load(path.join(dir, 'fotos', 'config')), false);
  make('datos/config');
  fs.symlinkSync(path.join(dir, 'datos'), path.join(dir, '.kube'), 'junction');
  assert.equal(load(path.join(dir, '.kube', 'config')), false);
  if (process.platform === 'win32') {
    const base = pathToFileURL(dir).href;
    for (const name of ['.env.', '.env%20', '.env::$DATA', '.env:oculto', 'index.html:oculto.css', '.git./config', '.GIT::$INDEX_ALLOCATION/config']) {
      assert.equal(allowRequest(`${base}/${name}`, roots), false, name);
    }
  }
  // Y si el proyecto entero cuelga de una carpeta así, sus páginas sí se ven.
  const inner = make('.aws/web/index.html');
  assert.equal(allowRequest(pathToFileURL(inner).href, [path.dirname(inner)]), true);
});

test('un servidor de este equipo tampoco puede servir lo que suele llevar claves', (t) => {
  const roots = [project(t)];
  for (const rel of ['.env', '.ENV.local', '%2eenv', '.%65nv', '.env%20', '.env.', '.env/', '.env::$DATA', '.env?raw', 'api/.env.production#x', '.git/config', '.git%2Fconfig', '.git%5Cconfig',
    '%E0%A4%A/.git/HEAD', '@fs/C:/proyecto/.env', '.ssh/id_rsa', '.aws/credentials', '.npmrc', '.htpasswd', 'claves/servidor.pem', 'tls.key', 'cert.pfx', 'id_ed25519', 'prod.tfvars']) {
    for (const scheme of ['http', 'https', 'ws', 'wss']) assert.equal(allowRequest(`${scheme}://localhost:5173/${rel}`, roots), false, `${scheme} ${rel}`);
    assert.throws(() => resolveTarget(`localhost:5173/${rel}`, roots), /claves/, rel);
  }
  // Los nombres que también son páginas, datos o piezas normales de una web, sí.
  for (const rel of ['', 'admin/credentials', 'credentials', 'locales/credentials.json', 'api/secrets.json', 'js/credentials.js', 'env', 'environment.js', 'key', 'img/key.png', '.well-known/x.json',
    'node_modules/.vite/deps/vue.js', '@vite/client', '%E0%A4%A', 'a%20b.css', 'src/ssh/cliente.js', 'buscar?archivo=.env']) {
    assert.equal(allowRequest(`http://localhost:5173/${rel}`, roots), true, rel);
    assert.equal(resolveTarget(`http://localhost:5173/${rel}`, roots).url, new URL(`http://localhost:5173/${rel}`).href);
  }
});

test('lo que pide la página: del proyecto y de este equipo sí; de internet, no', (t) => {
  const dir = project(t);
  const roots = [dir];
  assert.equal(allowRequest(pathToFileURL(path.join(dir, 'docs', 'estilo.css')).href, roots), true);
  assert.equal(allowRequest(pathToFileURL(path.join(dir, '..', 'otro', 'x.css')).href, roots), false);
  assert.equal(allowRequest('http://localhost:5173/@vite/client', roots), true);
  assert.equal(allowRequest('ws://localhost:5173/', roots), true);
  assert.equal(allowRequest('http://app.localhost/', roots), true);
  assert.equal(allowRequest('data:image/png;base64,AAA', roots), true);
  assert.equal(allowRequest('https://fonts.googleapis.com/css2?family=Inter', roots), false);
  assert.equal(allowRequest('http://10.0.0.5/', roots), false);
  assert.equal(allowRequest('chrome://settings', roots), false);
  assert.equal(allowRequest('no es una url', roots), false);
});

test('anchos: los de serie, o hasta 3 entre 320 y 1920 sin repetir', () => {
  assert.deepEqual(widthsFrom(undefined), [390, 1024, 1440]);
  assert.deepEqual(widthsFrom([]), [390, 1024, 1440]);
  assert.deepEqual(widthsFrom([100, 5000, 800]), [320, 1920, 800]);
  assert.deepEqual(widthsFrom([800, 800, 1024, 1280, 1440]), [800, 1024, 1280]);
  assert.deepEqual(widthsFrom(['x']), [390, 1024, 1440]);
});

test('el texto para Claude: rutas, desbordes, lo bloqueado y los errores de la consola', () => {
  const text = report({
    target: { label: 'index.html' },
    full: false,
    blocked: ['fonts.googleapis.com'],
    shots: [
      { width: 390, file: 'C:\\c\\1-390.png', overflow: 112, errors: ['Uncaught TypeError: x is undefined'] },
      { width: 1440, file: 'C:\\c\\1-1440.png', overflow: 0, errors: [] },
    ],
  });
  assert.match(text, /«index\.html» a 390, 1440 px/);
  assert.match(text, /C:\\c\\1-390\.png/);
  assert.match(text, /a 390 px .*desborde horizontal de 112 px/);
  assert.match(text, /fonts\.googleapis\.com/);
  assert.match(text, /Uncaught TypeError/);
  assert.match(text, /vuelve a capturar/);
});

test('el MCP de la app: cada pestaña ve sus herramientas y no puede llamar a las de otra', async () => {
  const other = { name: 'otra', description: '', inputSchema: { type: 'object' } };
  const mcp = createMcp({
    name: 'x', version: '1',
    tools: (tabId) => (tabId === 'con' ? [other, CAPTURE_TOOL] : [other]),
    callTool: async (_tabId, name) => (name === CAPTURE_TOOL.name ? { content: [{ type: 'text', text: 'hecho' }, { type: 'image', data: 'QUJD', mimeType: 'image/png' }] } : 'texto'),
  });
  const list = async (tabId) => (await mcp(tabId, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json.result.tools.map((x) => x.name);
  assert.deepEqual(await list('con'), ['otra', 'capturar_pantalla']);
  assert.deepEqual(await list('sin'), ['otra']);
  const call = (tabId, name) => mcp(tabId, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: { objetivo: 'index.html' } } });
  const denied = (await call('sin', 'capturar_pantalla')).json;
  assert.equal(denied.error.code, -32602);
  const shot = (await call('con', 'capturar_pantalla')).json.result;
  assert.deepEqual(shot.content.map((c) => c.type), ['text', 'image']);
  assert.equal(shot.isError, false);
  assert.deepEqual((await call('sin', 'otra')).json.result.content, [{ type: 'text', text: 'texto' }]);
});

test('de CDN públicos conocidos se descargan estilos, fuentes, guiones e imágenes; nada más', () => {
  const get = (url, resourceType = 'stylesheet', method = 'GET') => allowCdn({ url, resourceType, method });
  assert.equal(get('https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css'), true);
  assert.equal(get('https://fonts.gstatic.com/s/inter/v13/x.woff2', 'font'), true);
  assert.equal(get('https://cdnjs.cloudflare.com/ajax/libs/jquery/3.7.1/jquery.min.js', 'script'), true);
  assert.equal(get('https://unpkg.com/icono.svg', 'image'), true);
  assert.equal(get('http://cdn.jsdelivr.net/x.css'), false); // solo https
  assert.equal(get('https://cdn.jsdelivr.net/x.css', 'stylesheet', 'POST'), false); // solo descargas
  assert.equal(get('https://cdn.jsdelivr.net/x', 'xhr'), false); // ni peticiones de datos
  assert.equal(get('https://cdn.jsdelivr.net/x', 'mainFrame'), false); // ni navegar
  assert.equal(get('https://cdn.jsdelivr.net.ejemplo.com/x.css'), false);
  assert.equal(get('https://evil.com/cdn.jsdelivr.net/x.css'), false);
  assert.equal(get('https://user:pw@cdn.jsdelivr.net/x.css'), false);
  assert.equal(get('https://cdn.jsdelivr.net:8443/x.css'), false);
  assert.equal(get('https://api.ejemplo.com/datos.css'), false);
  assert.equal(allowCdn(null), false);
  assert.equal(allowCdn({ url: 'no es una url', resourceType: 'script', method: 'GET' }), false);
  // La comprobación de las navegaciones (allowRequest) sigue sin dejar salir a internet.
  assert.equal(allowRequest('https://cdn.jsdelivr.net/x.css', [process.cwd()]), false);
  // Y el texto para Claude lo dice.
  const text = report({ target: { label: 'login.html' }, full: false, blocked: [], cdn: ['cdn.jsdelivr.net'], shots: [{ width: 390, file: 'a.png', overflow: 0, errors: [] }] });
  assert.match(text, /CDN públicos \(cdn\.jsdelivr\.net\)/);
});

test('la red de la captura: este equipo, los CDN conocidos y nada más', () => {
  const all = (route) => Object.fromEntries([...CDN_HOSTS].map((host) => [host, route]));
  const ask = (url, routes = all('DIRECT')) => {
    const box = vm.createContext({});
    vm.runInContext(proxyScript(routes), box);
    return box.FindProxyForURL(url, new URL(url).hostname);
  };
  const closed = 'PROXY 127.0.0.1:9';
  for (const url of ['http://localhost:5173/', 'http://127.0.0.1:8080/x', 'http://[::1]:3000/', 'http://app.localhost/', 'ws://localhost:1/']) assert.equal(ask(url), 'DIRECT', url);
  for (const host of CDN_HOSTS) assert.equal(ask(`https://${host}/`), 'DIRECT', host);
  for (const url of ['https://example.com/', 'http://cdn.jsdelivr.net/', 'https://cdn.jsdelivr.net.example.com/', 'https://localhost.example.com/', 'http://10.0.0.1/', 'https://xlocalhost/']) {
    assert.equal(ask(url), closed, url);
  }
  // Con un proxy de empresa, los CDN van por él, y su texto no puede cambiar las reglas.
  assert.equal(ask('https://unpkg.com/x.js', all('PROXY proxy.empresa:8080; DIRECT')), 'PROXY proxy.empresa:8080; DIRECT');
  assert.equal(ask('https://example.com/', all('"; } function x() { return "DIRECT')), closed);
  // Cada uno por el suyo; el que no se sabe, cerrado.
  const some = { 'unpkg.com': 'PROXY uno:1', 'esm.sh': 'PROXY dos:2' };
  assert.deepEqual(['unpkg.com', 'esm.sh', 'cdn.jsdelivr.net', 'constructor'].map((host) => ask(`https://${host}/`, some)), ['PROXY uno:1', 'PROXY dos:2', closed, closed]);
});

// Una sesión de mentira: guarda el proxy que se le pone y contesta con él.
function fakeSession({ applies = true } = {}) {
  const ses = { script: null };
  ses.setProxy = async (config) => { ses.config = config; if (applies) ses.script = Buffer.from(config.pacScript.split('base64,')[1], 'base64').toString(); };
  ses.resolveProxy = async (url) => {
    if (!ses.script) throw new Error('la ruta de los CDN no se pregunta aquí');
    const box = vm.createContext({});
    vm.runInContext(ses.script, box);
    return box.FindProxyForURL(url, new URL(url).hostname);
  };
  return ses;
}

test('cada CDN sale por donde diga el equipo; si no se sabe, no se carga (nunca «directo» por si acaso)', async () => {
  // El equipo (la sesión normal de la app), con un proxy de empresa distinto según el sitio.
  const system = (extra = {}) => ({
    resolveProxy: async (url) => {
      const { hostname } = new URL(url);
      if (hostname in extra) return extra[hostname]();
      return `PROXY ${hostname}:8080`;
    },
  });
  const ses = fakeSession();
  const known = await fence(ses, system({
    'esm.sh': () => { throw new Error('sin respuesta'); },
    'unpkg.com': () => new Promise(() => {}), // no contesta nunca
    'rsms.me': () => '',
    'code.jquery.com': () => 'DIRECT',
  }), 50);
  assert.equal(ses.config.mode, 'pac_script');
  const closed = 'PROXY 127.0.0.1:9';
  for (const [host, route] of Object.entries({
    'example.com': closed, 'cdn.jsdelivr.net': 'PROXY cdn.jsdelivr.net:8080', 'fonts.gstatic.com': 'PROXY fonts.gstatic.com:8080', 'code.jquery.com': 'DIRECT',
    'esm.sh': closed, 'unpkg.com': closed, 'rsms.me': closed,
  })) assert.equal(await ses.resolveProxy(`https://${host}/`), route, host);
  assert.equal(known.size, CDN_HOSTS.size - 3);
  // Y lo que pida a esos tres se bloquea, para poder avisar.
  const get = (host) => allowCdn({ url: `https://${host}/x.js`, resourceType: 'script', method: 'GET' }, known);
  assert.deepEqual(['cdn.jsdelivr.net', 'esm.sh', 'unpkg.com', 'rsms.me', 'example.com'].map(get), [true, false, false, false, false]);
});

test('si la red no queda cerrada, no se captura', async () => {
  await assert.rejects(fence(Object.assign(fakeSession({ applies: false }), { resolveProxy: async () => 'DIRECT' }), { resolveProxy: async () => 'DIRECT' }), /No se ha podido cerrar la red/);
});

test('los ajustes de red de Chromium van antes de que arranque', () => {
  const switches = [];
  hardenNetwork({ commandLine: { appendSwitch: (...args) => switches.push(args) } });
  // Ni consultas anticipadas al DNS ni marcos que arranquen antes de quitarles WebRTC.
  assert.deepEqual(switches, [['blink-settings', 'dnsPrefetchingEnabled=false'], ['disable-features', 'IsolateSandboxedIframes']]);
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.ok(main.indexOf('hardenNetwork(app)') > 0 && main.indexOf('hardenNetwork(app)') < main.indexOf('app.whenReady()'));
  assert.equal(main.split("'disable-features'").length, 1, 'el segundo «disable-features» sustituiría a este');
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'capture.js'), 'utf8');
  assert.match(code, /setWebRTCIPHandlingPolicy\('disable_non_proxied_udp'\)/);
});

test('WebRTC se quita antes de cargar la página, y los marcos de otro proceso esperan a tenerlo quitado', async () => {
  const sent = [];
  let notify = null;
  let hold = null; // las órdenes a «roto» no contestan
  const send = async (method, params, sessionId) => {
    sent.push(`${sessionId || 'página'} ${method}`);
    if (sessionId === 'roto' && method === 'Page.addScriptToEvaluateOnNewDocument') throw new Error('ya no existe');
    if (method === 'Target.setAutoAttach') assert.deepEqual([params.autoAttach, params.waitForDebuggerOnStart, params.flatten], [true, true, true]);
    if (method === 'Page.addScriptToEvaluateOnNewDocument') {
      const page = vm.createContext({ RTCPeerConnection: 1, webkitRTCPeerConnection: 1 });
      vm.runInContext(params.source, page);
      assert.equal(vm.runInContext('typeof RTCPeerConnection + typeof webkitRTCPeerConnection', page), 'undefinedundefined');
      if (sessionId === 'lento') await new Promise((resolve) => { hold = resolve; });
    }
  };
  await removeWebRtc(send, (fn) => { notify = fn; });
  assert.deepEqual(sent, ['página Page.enable', 'página Page.addScriptToEvaluateOnNewDocument', 'página Target.setAutoAttach', 'página Page.setPrerenderingAllowed']);
  sent.length = 0;
  notify('Otra.cosa', {});
  notify('Target.attachedToTarget', { sessionId: 'lento' });
  notify('Target.attachedToTarget', { sessionId: 'roto' });
  await new Promise((resolve) => { setTimeout(resolve, 10); });
  assert.ok(!sent.some((line) => /runIfWaitingForDebugger/.test(line)), 'ninguno sigue sin tenerlo puesto');
  hold();
  await new Promise((resolve) => { setTimeout(resolve, 10); });
  assert.deepEqual(sent.filter((line) => /lento/.test(line)).slice(-2), ['lento Target.setAutoAttach', 'lento Runtime.runIfWaitingForDebugger']);
  assert.ok(!sent.includes('roto Runtime.runIfWaitingForDebugger'));
  // Y si en la página no se puede poner, no se sigue.
  await assert.rejects(removeWebRtc(async () => { throw new Error('no'); }, () => {}));
});

test('lo bloqueado se explica: internet por un lado y los archivos por otro', () => {
  const base = { target: { label: 'a.html' }, full: false, shots: [{ width: 390, file: 'a.png', overflow: 0, errors: [] }] };
  assert.match(report({ ...base, blocked: ['api.ejemplo.com', 'file:'] }), /pedía a internet \(api\.ejemplo\.com\).*archivos de fuera del proyecto o que pueden llevar claves/);
  const files = report({ ...base, blocked: ['file:'] });
  assert.match(files, /archivos de fuera del proyecto/);
  assert.doesNotMatch(files, /internet/);
  // Lo que no se deja leer a un servidor de este equipo no es internet.
  assert.deepEqual(['http://localhost:5173/.env', 'https://api.ejemplo.com/x'].map(blockedAs), ['file:', 'api.ejemplo.com']);
});

test('en el registro, la dirección capturada va sin parámetros ni contraseñas', () => {
  assert.equal(shownLabel('http://localhost:5173/citas?token=abc123#x'), 'http://localhost:5173/citas');
  assert.equal(shownLabel('http://ana:clave@localhost:5173/'), 'http://localhost:5173/');
  assert.equal(shownLabel('docs\\demo.htm'), 'docs\\demo.htm');
});

test('la herramienta y la habilidad dicen que el CDN se carga y que se capture la página real', () => {
  assert.match(CAPTURE_TOOL.description, /CDN públicos conocidos .* se cargan/);
  assert.match(CAPTURE_TOOL.description, /no hagas copias estáticas/);
  assert.doesNotMatch(CAPTURE_TOOL.description, /\(fuentes, CDN\) no se carga/);
  const skill = fs.readFileSync(path.join(__dirname, '..', 'src', 'plugins', 'superpowers', 'skills', 'revision-visual', 'SKILL.md'), 'utf8');
  assert.match(skill, /la página real/);
  assert.match(skill, /sí se cargan/);
});
