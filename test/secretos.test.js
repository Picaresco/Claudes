// Aviso de claves y contraseñas escritas en los archivos (src/main/secrets.js).
// Las claves de prueba se montan al ejecutar, para que este archivo no contenga ninguna
// (si no, el propio aviso saltaría al editarlo).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { Secrets, scanText, maskSecrets, isEnvFile, splitDiff, reviewInput, decodeText } = require('../src/main/secrets');
const { findGit } = require('../src/main/git');
const { tempDir } = require('./helpers');

const rnd = (n, set = 'aB3dE5fG7hJ9kL2mN4pQ6rS8tV1wX0yZ') => Array.from({ length: n }, (_, i) => set[(i * 7 + 3) % set.length]).join('');
const KEYS = {
  anthropic: `${'sk-'}ant-api03-${rnd(40)}`,
  openai: `${'sk-'}proj-${rnd(40)}`,
  github: `${'ghp'}_${rnd(36)}`,
  aws: `${'AK'}IA${rnd(16, 'ABCDEFGHJK23456789')}`,
};
const PASSWORD = `${'Hosp'}ital2024!`;

test('reconoce los formatos habituales de claves y contraseñas', () => {
  const cases = [
    [`const k = "${KEYS.anthropic}";`, 'a.js', /Anthropic/],
    [`OPENAI_API_KEY=${KEYS.openai}`, '.env', /OpenAI/],
    [`token: ${KEYS.github}`, 'a.js', /GitHub/],
    [`aws_access_key_id = ${KEYS.aws}`, 'a.py', /AWS/],
    [`${'-----BEGIN '}RSA PRIVATE KEY-----\n${rnd(64)}\n${rnd(64, 'QwErTy12345')}`, 'id_rsa', /clave privada/],
    [`const password = "Pa$$w0rd${rnd(4)}";`, 'a.js', /escrita en el código/], // un $ de verdad no es una plantilla
    [`const url = "postgres://admin:${PASSWORD.slice(0, -1)}@10.0.0.5/db";`, 'a.js', /dirección de conexión/],
    [`const password = "${PASSWORD}";`, 'a.js', /escrita en el código/],
    [`{ "db_password": "${PASSWORD}" }`, 'a.json', /escrita en el código/],
    [`$env:API_KEY=${rnd(12)}`, 'a.ps1', /escrita en el código/],
    [`db:\n  password: ${rnd(10)}`, 'config.yml', /configuración/],
  ];
  for (const [text, file, kind] of cases) {
    const found = scanText(text, file);
    assert.equal(found.length, 1, text);
    assert.match(found[0].kind, kind);
    assert.equal(typeof found[0].fp, 'string');
    assert.ok(!JSON.stringify(found).includes(text.slice(-8)), 'nunca devuelve el valor');
  }
  assert.equal(scanText(`uno\ndos\nconst password = "${PASSWORD}";`, 'a.js')[0].line, 3);
  // Dos claves privadas distintas tienen huellas distintas (no la de la cabecera).
  const pem = (body) => `${'-----BEGIN '}PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`;
  assert.notEqual(scanText(pem(rnd(64)), 'k')[0].fp, scanText(pem(rnd(64, 'QwErTy12345')), 'k')[0].fp);
  assert.deepEqual(scanText(`${'-----BEGIN '}RSA PRIVATE KEY-----\nMIIE...`, 'k'), []); // un ejemplo sin clave
});

test('una clave privada se tapa entera, hasta su final', () => {
  const begin = (type = '') => `${'-----BEGIN '}${type}PRIVATE KEY${type.startsWith('PGP') ? ' BLOCK' : ''}-----`;
  const end = (type = '') => begin(type).replace('BEGIN', 'END');
  const line = rnd(64);
  const body = Array(60).fill(line);
  const cases = {
    'de 60 líneas': `${begin('RSA ')}\n${body.join('\n')}\n${end('RSA ')}`,
    'con saltos de Windows': `${begin()}\r\n${body.join('\r\n')}\r\n${end()}`,
    'cifrada, con cabeceras': `${begin('RSA ')}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-256-CBC,0A1B2C\n\n${body.join('\n')}\n${end('RSA ')}`,
    'dentro de un JSON': `{"private_key": "${begin()}\\n${body.join('\\n')}\\n${end()}\\n"}`,
    'de PGP': `${begin('PGP ')}\nVersion: GnuPG v2\n\n${body.join('\n')}\n=aB3d\n${end('PGP ')}`,
    'en los cambios de un archivo': `+${begin()}\n${body.map((l) => `+${l}`).join('\n')}\n+${end()}`,
    'quitada de un archivo': `-${begin()}\n${body.map((l) => `-${l}`).join('\n')}\n-${end()}`,
    'repartida en textos del código': `'${begin()}\\n' +\n${body.map((l) => `  '${l}\\n' +`).join('\n')}\n  '${end()}'`,
  };
  for (const [name, key] of Object.entries(cases)) {
    const out = maskSecrets(`Antes: normas.\n${key}\nDespués: más normas.\n${key}\nFin.`);
    assert.ok(!out.includes(line.slice(0, 20)), name);
    assert.match(out, /^Antes: normas\.[\s\S]*\nDespués: más normas\.[\s\S]*\nFin\.$/, name);
    assert.ok(out.includes('****'), name);
  }
  // Cortada (sin final): mientras parezca una clave.
  const cut = maskSecrets(`${begin()}\n${body.join('\n')}\n\n## Otra cosa, que sigue.`);
  assert.ok(!cut.includes(line.slice(0, 20)));
  assert.match(cut, /## Otra cosa, que sigue\.$/);
  const parts = {
    'cifrada': `${begin('RSA ')}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-256-CBC,0A1B2C\n\n${body.join('\n')}`,
    'de PGP': `${begin('PGP ')}\nVersion: GnuPG v2\nComment: una prueba\n\n${body.join('\n')}`,
    'con saltos de Windows': `${begin()}\r\n${body.join('\r\n')}`,
    'dentro de un JSON': `${begin()}\\n${body.join('\\n')}`,
    'añadida en los cambios': `+${begin('RSA ')}\n+Proc-Type: 4,ENCRYPTED\n+\n${body.map((l) => `+${l}`).join('\n')}`,
    'quitada en los cambios': `-${begin('RSA ')}\n-Proc-Type: 4,ENCRYPTED\n-\n${body.map((l) => `-${l}`).join('\n')}`,
    'en una sola línea': `${begin()} ${body.join(' ')} aB3d==`,
  };
  for (const [name, key] of Object.entries(parts)) {
    const out = maskSecrets(`Antes.\n${key}\n\n«Después», lo de siempre.`);
    assert.ok(!out.includes(line.slice(0, 20)), `cortada, ${name}`);
    assert.match(out, /^Antes\.[\s\S]*«Después», lo de siempre\.$/, `cortada, ${name}`);
  }
  assert.match(maskSecrets(`${begin()}\n${body.join('\n')}\nPor eso conviene cambiarla.`), /conviene cambiarla\.$/);
  // Si la primera está cortada y la segunda no, lo que hay entre las dos se queda.
  const two = maskSecrets(`${begin()}\n${body.join('\n')}\n\n«Entre medias».\n${begin()}\n${body.join('\n')}\n${end()}\nFin.`);
  assert.ok(!two.includes(line.slice(0, 20)));
  assert.match(two, /«Entre medias»\.[\s\S]*\nFin\.$/);
  // Hablar de ellas no es tenerlas.
  for (const text of [`Va entre «${begin()}» y «${end()}».`, `const start = '${begin()}';\nconst other = 2;`]) assert.equal(maskSecrets(text), text);
});

test('tapar claves privadas no deja la app colgada', () => {
  const begin = `${'-----BEGIN '}PRIVATE KEY-----`;
  const end = begin.replace('BEGIN', 'END');
  for (const text of [begin.repeat(60000), end.repeat(60000), `${begin}\n`.repeat(60000), `${begin}${'A'.repeat(50)}`.repeat(30000), `${begin}${end}`.repeat(30000), begin + 'A'.repeat(2e6), `${begin}${' a.'.repeat(5000)}`.repeat(100)]) {
    const start = Date.now();
    maskSecrets(text);
    assert.ok(Date.now() - start < 1500, `${Date.now() - start} ms`);
  }
});

test('una línea enorme no deja la app colgada', () => {
  for (const text of ['a'.repeat(2 * 1024 * 1024), 'a.b-c_'.repeat(300000), `password${'_'.repeat(1024 * 1024)}`, 'var a=1,b="x";'.repeat(140000)]) {
    const start = Date.now();
    scanText(text, 'a.js');
    assert.ok(Date.now() - start < 1500, `${Date.now() - start} ms`);
  }
});

test('no confunde ejemplos, variables ni código con claves', () => {
  for (const text of [
    'OPENAI_API_KEY=YOUR_API_KEY',
    'const password = process.env.DB_PASSWORD;',
    'DB_PASSWORD=${DB_PASSWORD}',
    'tokenType: "Bearer"',
    'password_label: "Introduce tu contraseña"',
    'class="sk-navigation-menu-item-active"',
    'token = response.json()',
    'api_key = settings.API_KEY',
    `const k = "${'sk-'}ant-xxxxxxxxxxxxxxxxxxxxxxxxxxxx";`,
    'TOKEN_TTL=3600',
    'apiKey: config.apiKey,',
    'const password = "ejemplo123";',
    'mongodb://user:<password>@host/db',
    'const password = "${DB_PASSWORD}";',
    'DB_PASSWORD=%DB_PASSWORD%',
    `db:\n  password: ${rnd(10)}`, // YAML, pero en un .js: no es configuración
  ]) {
    assert.deepEqual(scanText(text, 'a.js'), [], text);
  }
  // Un byte nulo ya no esconde la clave (antes el texto se daba por binario y no se miraba).
  assert.equal(scanText(`\0${KEYS.openai}`, 'a.bin').length, 1);
  assert.equal(isEnvFile('C:/p/.env'), true);
  assert.equal(isEnvFile('C:/p/.env.production'), true);
  assert.equal(isEnvFile('C:/p/.env.example'), false);
  assert.equal(isEnvFile('C:/p/env.js'), false);
});

function makeSecrets(t) {
  const saved = {};
  const logs = [];
  const secrets = new Secrets({ store: { get: (k, f) => (k in saved ? saved[k] : f), set: (k, v) => { saved[k] = v; } }, log: (text) => logs.push(text) });
  const cwd = tempDir(t);
  const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true }); fs.writeFileSync(path.join(cwd, file), text); };
  return { secrets, cwd, write, saved, logs };
}

test('avisa a Claude una vez por clave y archivo, sin repetir la clave', async (t) => {
  const { secrets, cwd, write, saved } = makeSecrets(t);
  write('src/config.js', `module.exports = {\n  key: "${KEYS.anthropic}",\n};\n`);
  const notice = await secrets.edited(cwd, 'src/config.js');
  assert.match(notice, /buenas prácticas/);
  assert.match(notice, /una clave de Anthropic \(línea 2\)/);
  assert.match(notice, /\.env que git no suba/);
  assert.match(notice, /aunque te la haya dado él/);
  assert.match(notice, /no escribas nunca la clave/);
  assert.ok(!notice.includes(KEYS.anthropic));
  assert.ok(!JSON.stringify(saved).includes(KEYS.anthropic)); // tampoco se guarda
  assert.equal(await secrets.edited(cwd, 'src/config.js'), null); // la misma clave: ya avisado
  // Una clave nueva en el mismo archivo sí se avisa.
  write('src/config.js', `module.exports = {\n  key: "${KEYS.anthropic}",\n  gh: "${KEYS.github}",\n};\n`);
  assert.match(await secrets.edited(cwd, path.join(cwd, 'src', 'config.js')), /un token de GitHub \(línea 3\)/);
  // Ruta relativa a la carpeta de trabajo de la sesión.
  write('src/otro.js', `const password = "${PASSWORD}";\n`);
  assert.match(await secrets.edited(cwd, 'otro.js', { base: path.join(cwd, 'src') }), /otro\.js/);
});

test('sin claves, en carpetas de dependencias o si tarda demasiado, no avisa', async (t) => {
  const { secrets, cwd, write, saved, logs } = makeSecrets(t);
  write('a.js', 'const x = 1;\n');
  assert.equal(await secrets.edited(cwd, 'a.js'), null);
  assert.equal(await secrets.edited(cwd, 'no-existe.js'), null);
  write('node_modules/lib/index.js', `const k = "${KEYS.openai}";\n`);
  assert.equal(await secrets.edited(cwd, 'node_modules/lib/index.js'), null);
  write('b.js', `const k = "${KEYS.openai}";\n`);
  assert.equal(await secrets.edited(cwd, 'b.js', { budget: -1 }), null);
  assert.equal(saved.secretWarnings, undefined); // nada anotado: la próxima edición lo intentará
  assert.match(logs.join('\n'), /ha tardado demasiado/);
  assert.match(await secrets.edited(cwd, 'b.js'), /OpenAI/);
});

// Un repositorio git (sin confirmar nada: basta para .gitignore).
function gitInit(dir) {
  execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'pipe' });
}

test('de un .env solo avisa si git lo subiría', { skip: !findGit() && 'sin git en este equipo' }, async (t) => {
  const { secrets, cwd, write } = makeSecrets(t);
  write('.env', `DB_PASSWORD=${PASSWORD.slice(0, -1)}\n`);
  assert.equal(await secrets.edited(cwd, '.env'), null); // fuera de un repositorio, no hay nada que subir
  gitInit(cwd);
  const notice = await secrets.edited(cwd, '.env');
  assert.match(notice, /git no lo deja fuera/);
  assert.match(notice, /\.gitignore/);
  assert.equal(await secrets.edited(cwd, '.env'), null); // una vez
  write('.gitignore', '.env\n');
  write('.env.local', `API_KEY=${KEYS.openai}\n`);
  write('.gitignore', '.env\n.env.local\n');
  assert.equal(await secrets.edited(cwd, '.env.local'), null); // git lo deja fuera: es su sitio
});

test('splitDiff separa un diff por archivos, sin las marcas de línea', () => {
  const diff = ['diff --git a/a.js b/a.js', 'index 1..2 100644', '--- a/a.js', '+++ b/a.js', '@@ -1 +1 @@', '-const x = 1;', '+const x = 2;', ' contexto',
    'diff --git a/.env b/.env', 'new file mode 100644', '--- /dev/null', '+++ b/.env', '@@ -0,0 +1 @@', '+DB_PASSWORD=Kx9mP2vLq'].join('\n');
  assert.deepEqual(splitDiff(diff), [['a.js', 'const x = 1;\nconst x = 2;\ncontexto'], ['.env', 'DB_PASSWORD=Kx9mP2vLq']]);
});

function gitCommitAll(dir) {
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Prueba', '-c', 'user.email=prueba@example.com', ...args], { cwd: dir, stdio: 'pipe' });
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
}

test('antes de enviar a Codex se comprueba exactamente lo que vería', { skip: !findGit() && 'sin git en este equipo' }, async (t) => {
  const { cwd, write } = makeSecrets(t);
  gitInit(cwd);
  write('.gitignore', '.env\n');
  write('src/app.js', 'const x = 1;\n');
  write('src/old.js', `const k = "${KEYS.github}";\n`);
  gitCommitAll(cwd);
  assert.deepEqual(await reviewInput(cwd), { ok: true, files: [], empty: true }); // sin cambios: nada que revisar
  write('.env', `API_KEY=${KEYS.openai}\n`); // git lo deja fuera: no se envía
  write('src/app.js', 'const x = 2;\n');
  assert.deepEqual(await reviewInput(path.join(cwd, 'src')), { ok: true, files: [], lines: 2, paths: ['src/app.js'] }); // también desde una subcarpeta (y cuánto cambia, para elegir cuánto razona Codex)
  write('notas/config.yml', `db:\n  password: ${rnd(10)}\n`); // nuevo, de alguien que no es Claude
  write('src/old.js', 'const k = process.env.GH;\n'); // la clave se quita, pero el diff la lleva (línea borrada)
  const r = await reviewInput(cwd);
  assert.equal(r.ok, true);
  assert.deepEqual(r.files.map((f) => f.split(path.sep).join('/')).sort(), ['notas/config.yml', 'src/old.js']);
  // Un archivo nuevo de texto enorme no se puede comprobar: no se envía.
  write('datos.txt', 'x'.repeat(3 * 1024 * 1024));
  assert.equal((await reviewInput(cwd)).ok, false);
  // Fuera de un repositorio, tampoco.
  assert.equal((await reviewInput(tempDir(t))).ok, false);
});

test('lee los .env de Windows (CRLF), con comentarios al final y en UTF-16', async (t) => {
  assert.equal(scanText(`DB_PASSWORD=${PASSWORD.slice(0, -1)}\r\nOTRA=1\r\n`, '.env').length, 1);
  assert.equal(scanText(`DB_PASSWORD=${PASSWORD.slice(0, -1)}   # la de producción\n`, '.env').length, 1);
  assert.equal(scanText(`db:\r\n  password: ${rnd(10)}  # la de siempre\r\n`, 'config.yml').length, 1);
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`$env:API_KEY=${rnd(12)}\r\n`, 'utf16le')]);
  assert.match(decodeText(utf16), /API_KEY/);
  assert.match(decodeText(Buffer.from(`API_KEY=${rnd(12)}`, 'utf16le')), /API_KEY/); // sin marca
  assert.equal(decodeText(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 13, 1, 2, 0, 0])), null); // binario
  const { secrets, cwd } = makeSecrets(t);
  fs.writeFileSync(path.join(cwd, 'conectar.ps1'), utf16); // lo que escribe PowerShell 5 con «>»
  assert.match(await secrets.edited(cwd, 'conectar.ps1'), /escrita en el código/);
});

test('con defer, el aviso no se da por dado hasta que se entrega', async (t) => {
  const { secrets, cwd, write, saved } = makeSecrets(t);
  write('a.js', `const k = "${KEYS.openai}";\n`);
  const first = await secrets.edited(cwd, 'a.js', { defer: true });
  assert.match(first.notice, /OpenAI/);
  assert.equal(saved.secretWarnings, undefined);
  assert.match((await secrets.edited(cwd, 'a.js', { defer: true })).notice, /OpenAI/); // no entregado: se repite
  first.commit();
  assert.equal(await secrets.edited(cwd, 'a.js', { defer: true }), null);
});

// Un repositorio con estos archivos ya confirmados.
function committedRepo(t, files) {
  const { cwd, write } = makeSecrets(t);
  gitInit(cwd);
  for (const [name, text] of Object.entries(files)) write(name, text);
  gitCommitAll(cwd);
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  return { cwd, write, git };
}
const names = (r) => r.files.map((f) => f.split(path.sep).join('/')).sort();

test('la comprobación previa no se deja engañar', { skip: !findGit() && 'sin git en este equipo' }, async (t) => {
  // Una clave preparada y luego quitada de la copia de trabajo sigue en lo preparado.
  const a = committedRepo(t, { 'a.js': 'const x = 1;\n' });
  a.write('a.js', `const k = "${KEYS.openai}";\n`);
  a.git('add', 'a.js');
  a.write('a.js', 'const x = 2;\n');
  assert.deepEqual(names(await reviewInput(a.cwd)), ['a.js']);
  // Una clave privada que se borra: el diff la lleva entera, cabecera incluida.
  const key = `${'-----BEGIN '}PRIVATE KEY-----\n${rnd(64)}\n${rnd(64, 'QwErTy12345')}\n-----END PRIVATE KEY-----\n`;
  const b = committedRepo(t, { id_rsa: key, 'a.js': 'const x = 1;\n' });
  fs.rmSync(path.join(b.cwd, 'id_rsa'));
  assert.deepEqual(names(await reviewInput(b.cwd)), ['id_rsa']);
  // Con un formato de diff distinto configurado en el repositorio, se entiende igual.
  const c = committedRepo(t, { 'a.js': 'const x = 1;\n' });
  c.git('config', 'diff.noprefix', 'true');
  c.write('a.js', `const k = "${KEYS.github}";\n`);
  assert.deepEqual(names(await reviewInput(c.cwd)), ['a.js']);
  // Un archivo nuevo en UTF-16 se lee.
  fs.writeFileSync(path.join(c.cwd, 'c.ps1'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`$env:API_KEY=${rnd(12)}\r\n`, 'utf16le')]));
  assert.deepEqual(names(await reviewInput(c.cwd)), ['a.js', 'c.ps1']);
  // Cancelada, no se da por comprobada.
  const controller = new AbortController();
  controller.abort();
  assert.deepEqual(await reviewInput(c.cwd, controller.signal), { ok: false, files: [], aborted: true });
});

test('una palabra como «secret» o «test» dentro de una contraseña de verdad no la esconde', () => {
  for (const value of [`Mi${'Secret'}2024!`, `test-Db-${rnd(6)}`, `Password${rnd(5)}#`]) {
    assert.equal(scanText(`const password = "${value}";`, 'a.js').length, 1, value);
  }
  for (const value of ['your-token-here', 'tu_contraseña', 'db_password', 'API_KEY', 'my_secret_here']) {
    assert.deepEqual(scanText(`const password = "${value}";`, 'a.js'), [], value);
  }
});

test('splitDiff guarda la línea de contexto de cada trozo y marca los binarios', () => {
  const diff = ['diff --git a/db.py b/db.py', '--- a/db.py', '+++ b/db.py', '@@ -10,3 +10,3 @@ def connect(password="Kx9mP2vLq#1"):', '-    x = 1', '+    x = 2',
    'diff --git a/c.ps1 b/c.ps1', 'index 1..2 100644', 'Binary files a/c.ps1 and b/c.ps1 differ'].join('\n');
  assert.deepEqual(splitDiff(diff), [['db.py', 'def connect(password="Kx9mP2vLq#1"):\n    x = 1\n    x = 2'], ['c.ps1', '', true]]);
});

test('la comprobación previa lee también lo que git ve como binario y el contexto de los trozos', { skip: !findGit() && 'sin git en este equipo' }, async (t) => {
  // Un script UTF-16 ya confirmado que cambia: git lo ve como binario.
  const utf16 = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  const a = committedRepo(t, { 'c.ps1': 'x' });
  fs.writeFileSync(path.join(a.cwd, 'c.ps1'), utf16('Write-Host hola\r\n'));
  a.git('add', 'c.ps1');
  a.git('-c', 'user.name=P', '-c', 'user.email=p@example.com', 'commit', '-q', '-m', 'utf16');
  fs.writeFileSync(path.join(a.cwd, 'c.ps1'), utf16(`$env:API_KEY=${rnd(12)}\r\n`));
  assert.deepEqual(names(await reviewInput(a.cwd)), ['c.ps1']);
  a.git('add', 'c.ps1'); // preparado: se lee del índice
  assert.deepEqual(names(await reviewInput(a.cwd)), ['c.ps1']);
  // Una contraseña que solo aparece en la cabecera del trozo (la función que contiene el cambio).
  const body = Array.from({ length: 12 }, (_, i) => `    paso${i} = ${i}`).join('\n');
  const b = committedRepo(t, { 'db.py': `def connect(host, password="${PASSWORD}"):\n${body}\n` });
  b.write('db.py', `def connect(host, password="${PASSWORD}"):\n${body.replace('paso10 = 10', 'paso10 = 11')}\n`);
  assert.deepEqual(names(await reviewInput(b.cwd)), ['db.py']);
});

test('ve las claves en sus formas corrientes, también las que no llevan «password» en el nombre', () => {
  const v = rnd(40);
  const pw = `Tr0ub4dor${rnd(4)}`;
  const seen = [
    ['token de GitLab', 'x.js', `const t = "${'glpat'}-${rnd(20)}";`],
    ['token de npm en .npmrc', '.npmrc', `//registry.npmjs.org/:_authToken=${'npm'}_${rnd(36)}`],
    ['token de Hugging Face', 'x.py', `login("${'hf'}_${rnd(34)}")`],
    ['JWT', 'x.js', `const jwt = "${'eyJ'}hbGciOiJIUzI1NiJ9.${rnd(40)}.${rnd(30)}";`],
    ['clave de SendGrid', 'x.js', `sg.setApiKey("${'SG'}.${rnd(22)}.${rnd(43)}")`],
    ['webhook de Slack', 'x.js', `const hook = "https://${'hooks.slack'}.com/services/T0${rnd(8)}/B0${rnd(8)}/${rnd(24)}";`],
    ['Bearer en el código', 'x.js', `headers: { Authorization: "${'Bearer'} ${v}" }`],
    ['TOKEN con comillas', 'config.py', `TELEGRAM_TOKEN = "7312345678:AAH${rnd(32)}"`],
    ['TOKEN sin comillas', '.env', `TELEGRAM_TOKEN=7312345678:AAH${rnd(32)}`],
    ['token: en un objeto', 'x.js', `const cfg = { token: "${v}" };`],
    ['DB_PASS', 'x.py', `DB_PASS = "${pw}"`],
    ['pass:', 'x.js', `connect({ user: "sa", pass: "${pw}" })`],
    ['clave: (en español)', 'x.js', `const clave = "${pw}";`],
    ['contraseña con espacios', 'x.js', `const password = "Rio Azul ${rnd(4, '2468')}!";`],
    ['cadena de conexión', 'appsettings.json', `"Default": "Server=db;Database=app;User Id=sa;${'Password'}=${pw};"`],
    ['clave de Azure Storage', 'x.js', `const cs = "DefaultEndpointsProtocol=https;AccountName=x;${'AccountKey'}=${rnd(86)}==;";`],
    ['contraseña en XML', 'web.config', `<add key="Password" value="${pw}" />`],
    ['contraseña en PowerShell', 'x.ps1', `$p = ${'ConvertTo-SecureString'} "${pw}" -AsPlainText -Force`],
    ['contraseña como argumento', 'x.sh', `mysql -u root -p${pw} app`],
    ['clave privada de PGP', 'k.asc', `${'-----BEGIN '}PGP PRIVATE KEY BLOCK-----\nVersion: GnuPG v2\n\n${rnd(64)}\n${rnd(64, 'QwErTy12345')}\n${'-----END '}PGP PRIVATE KEY BLOCK-----`],
    ['clave privada cifrada', 'id.pem', `${'-----BEGIN '}ENCRYPTED PRIVATE KEY-----\n${rnd(64)}\n${rnd(64, 'QwErTy12345')}`],
  ];
  for (const [what, file, text] of seen) {
    assert.equal(scanText(text, file).length, 1, what);
    assert.notEqual(maskSecrets(text), text, `${what}: también se tapa`);
  }
});

test('no toma por clave un selector, una ruta, un nombre de campo ni una etiqueta', () => {
  const none = [
    ['x.js', 'const passwordSelector = "#login-password-input";'],
    ['x.js', 'const passwordField = "user_password_2";'],
    ['x.js', 'const secretPath = "/etc/app/secrets.d";'],
    ['x.js', 'const passwordError = "Mínimo-8-caracteres";'],
    ['x.js', 't("errors.password", { secret: "login.forgot-password" })'],
    ['x.js', 'const privateKeyFingerprint = "SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8";'],
    ['x.ts', "type Auth = { api_key: 'required-string' };"],
    ['x.js', 'const client_secret_id = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";'],
    ['x.js', 'const tokenUrl = "https://login.ejemplo.org/oauth2/v2/token";'],
    ['x.js', 'const apiKeyHeader = "X-Api-Key-V2";'],
    ['es.json', '"passwordTooShort": "Al menos 8 caracteres"'],
    ['es.json', '"passwordHint": "Usa 8 letras o más"'],
    ['x.js', 'const max_tokens = "4096-por-respuesta";'],
    ['x.js', 'const tokenizer = "cl100k_base_v2";'],
    ['x.js', 'const pass_count = "3-de-5-pasadas";'],
    ['x.js', 'headers: { Authorization: "Bearer <tu-token-aqui-1234567890AB>" }'],
  ];
  for (const [file, text] of none) assert.deepEqual(scanText(text, file), [], text);
  // Lo que sigue siendo una posible clave, aunque esté en una prueba.
  assert.equal(scanText(`const password = "abc${rnd(5, '13579')}";`, 'a.test.js').length, 1);
});

test('el nombre de un archivo en una ruta no es el nombre de una clave', () => {
  assert.deepEqual(scanText("const files = { 'certs/clave.pem': 'inventado-2024' };", 'a.js'), []);
  assert.deepEqual(scanText('copy("C:\\datos\\password.txt", "destino-2024")', 'a.js'), []);
  assert.equal(scanText(`const files = { clave: 'inventado-${rnd(4, '2468')}' };`, 'a.js').length, 1);
});

test('una contraseña hecha de palabras se sigue viendo, y «mysql -p» al principio también', () => {
  const words = ['olmo', 'cobre', 'luna', 'nube'].join('-');
  for (const [file, text] of [['.env', `DB_PASSWORD=${words}`], ['c.yml', `password: ${words}`], ['a.js', `const password = "${words}";`], ['x.sh', `mysql -pRio${'Azul'}2026x base`]]) {
    assert.equal(scanText(text, file).length, 1, text);
    assert.notEqual(maskSecrets(text), text, text);
  }
  // Una etiqueta corta entre comillas, en el código, sigue sin ser una clave.
  assert.deepEqual(scanText("type Auth = { api_key: 'required-string' };", 'x.ts'), []);
});

test('en un .env o en la configuración, un valor entre comillas es un dato aunque parezca una etiqueta', () => {
  const words = ['olmo', 'cobre', 'luna'].join('-');
  for (const [file, text] of [['.env', `DB_PASSWORD="${words}"`], ['.env.local', `DB_PASSWORD='${words}'`], ['c.yml', `password: "${words}"`], ['app.toml', `password = "${words}"`]]) {
    assert.equal(scanText(text, file).length, 1, `${file}: ${text}`);
  }
  // Al tapar no se sabe de qué archivo viene: ante la duda, se tapa.
  assert.notEqual(maskSecrets(`DB_PASSWORD="${words}"`), `DB_PASSWORD="${words}"`);
  assert.deepEqual(scanText("type Auth = { api_key: 'required-string' };", 'x.ts'), []); // en el código sigue siendo una etiqueta
});

test('sin nombre de archivo (un texto suelto) también se mira, sin romperse', () => {
  const pw = `Tr0ub4dor${rnd(4)}`;
  for (const file of [null, undefined, '']) {
    assert.deepEqual(scanText('nada que ver aquí', file), []);
    assert.equal(scanText(`const password = "${pw}";`, file).length, 1);
  }
});

test('en un archivo de datos, ni los paréntesis ni las palabras sueltas descartan una contraseña', () => {
  const words = ['olmo', 'cobre', 'luna'].join('-');
  const odd = `Luna(Cobre)${rnd(4, '2468')}`;
  for (const [file, text] of [['appsettings.json', `{"password":"${words}"}`], ['.env', `DB_PASSWORD="${odd}"`], ['.env', `DB_PASSWORD=${odd}`], ['c.yml', `password: ${odd}`]]) {
    assert.equal(scanText(text, file).length, 1, `${file}: ${text}`);
  }
  assert.deepEqual(scanText('const password = getPassword();', 'a.js'), []); // en el código, una llamada sigue sin serlo
  assert.deepEqual(scanText('password = os.environ["CLAVE"]', 'a.py'), []);
});

test('lo que señaló la quinta revisión: nombres con cifra o pegados, y «password» con palabras', () => {
  const a = `Luna27!Faro${rnd(3)}`;
  const b = `Cobre39!Sol${rnd(3)}`;
  const json = `{"password1":"${a}","password2":"${b}"}`;
  assert.equal(scanText(json, 'auth.json').length, 2);
  assert.ok(!maskSecrets(json).includes(a) && !maskSecrets(json).includes(b));
  const env = `PRIVATEKEY=Zircon7Faro${rnd(4)}`;
  assert.equal(scanText(env, '.env').length, 1);
  assert.notEqual(maskSecrets(env), env);
  // Un campo que se llama «password» lleva una contraseña, aunque sean palabras con guiones.
  const words = ['cedro', 'cobre', 'luna'].join('-');
  for (const text of [`const password = "${words}";`, `const dbPass = '${words}';`, `clave: "${words}"`]) assert.equal(scanText(text, 'app.js').length, 1, text);
  // La regla de etiquetas queda para nombres de clave, no de contraseña.
  assert.deepEqual(scanText("type Auth = { api_key: 'required-string' };", 'x.ts'), []);
  assert.deepEqual(scanText('t("errors.password", { secret: "login.forgot-password" })', 'x.js'), []);
});

test('lo que señaló la sexta revisión: nada de lo que antes se veía deja de verse', () => {
  const v = `Faro7Lima${rnd(4)}`;
  for (const [file, text] of [['.env', `GITHUBTOKEN=${v}`], ['settings.json', `{"db/password":"${v}"}`], ['a.json', `{"webhook_secret_url":"https://hooks.interno/${rnd(8)}"}`],
    ['a.js', `const dbPasswordPrimary = '${['olmo', 'cobre', 'luna'].join('-')}';`]]) {
    assert.equal(scanText(text, file).length, 1, `${file}: ${text}`);
  }
  // Al tapar, el valor se tapa en todos los sitios de la línea (también en la asignación).
  const line = `password=${v} # ${v}`;
  assert.ok(!maskSecrets(line).includes(v), maskSecrets(line));
  // Y lo que no era una clave sigue sin serlo.
  assert.deepEqual(scanText("const files = { 'certs/clave.pem': 'inventado-2024' };", 'a.js'), []);
  assert.deepEqual(scanText('const tokenUrl = "https://login.ejemplo.org/oauth2/v2/token";', 'x.js'), []);
});

test('lo que señaló la séptima revisión: tapar entero, nombres largos y «password» dentro de una palabra', () => {
  const tail = `${'glpat'}-GitLab${rnd(16, '1234567890')}`;
  const line = `password = "Lirio7-Qv28!${tail}"`;
  assert.equal(maskSecrets(line), 'password = "****"'); // una clave dentro de otra: se tapa el valor entero
  const long = `${'a'.repeat(38)}password${'b'.repeat(36)}="Lirio7-Qv${rnd(4)}"`;
  assert.equal(scanText(long, 'a.js').length, 1);
  assert.equal(scanText('const mypasswordvalue = "bosque-cobre"', 'config.js').length, 1);
  // Dos claves seguidas siguen tapándose cada una.
  const two = `a = "${'ghp'}_${rnd(36)}" y b = "${'glpat'}-${rnd(20)}"`;
  assert.equal(maskSecrets(two), 'a = "****" y b = "****"');
});

test('lo que señaló la octava revisión: una clave encontrada se tapa también donde se repite suelta', () => {
  const value = `Brisa7!${rnd(4)}`;
  assert.equal(maskSecrets(`password="${value}"\n${value}`), 'password="****"\n****');
  assert.equal(maskSecrets(`Úsala así: ${value}\npassword="${value}"\ny otra vez ${value}.`), 'Úsala así: ****\npassword="****"\ny otra vez ****.');
  // Una corta o corriente no se tapa en el resto del texto (dejaría el documento lleno de asteriscos).
  assert.equal(maskSecrets('password="abc123x"\nEl usuario abc123x entra.'), 'password="****"\nEl usuario abc123x entra.');
});

test('un token con prefijo y el resto en minúsculas al azar no pasa por una etiqueta; uno de relleno, sí', () => {
  // (Montados aquí: así no queda nada con pinta de clave escrito en el archivo.)
  const body = ['qwhzkvmrtn', 'bxlpajsdye', 'cufgoiqwhz', 'kvmrtn'].join(''); // 36 minúsculas sin orden
  for (const prefix of ['ghp_', 'npm_', 'sk_', 'tok_']) {
    assert.equal(scanText(`const TOKEN = '${prefix}${body}';`, 'config.js').length, 1, prefix);
    assert.equal(scanText(`api_key: "${prefix}${body}"`, 'x.ts').length, 1, prefix);
  }
  // Lo de relleno sigue sin avisar: el abecedario seguido y una letra repetida.
  const abc = 'abcdefghijklmnopqrstuvwxyz';
  assert.deepEqual(scanText(`const TOKEN = 'ghp_${abc}${abc.slice(0, 10)}';`, 'config.js'), []);
  const same = 'a'.repeat(36);
  assert.deepEqual(scanText(`const TOKEN = 'ghp_${same}';`, 'config.js'), []);
  assert.deepEqual(scanText(`const TOKEN = 'ghp_${abc.toUpperCase()}0123456789';`, 'config.js'), []);
  // Y las etiquetas de palabras normales tampoco.
  assert.deepEqual(scanText("type Auth = { api_key: 'required-string' };", 'x.ts'), []);
  assert.deepEqual(scanText('const token_label = "session_expired_message";', 'x.js'), []);
  assert.deepEqual(scanText('const token = "internationalization_settings";', 'x.js'), []);
  // …ni los nombres técnicos largos de verdad (eventos, tablas): tienen sus vocales.
  for (const name of ['paymentrequestupdateevent_handler', 'webkitspeechrecognitionerror_event', 'paymentmethodchangeevent_handler']) {
    assert.deepEqual(scanText(`const token = '${name}';`, 'x.js'), [], name);
  }
  // Con un prefijo conocido avisa aunque el azar le haya dado vocales; con uno corto detrás, es un nombre.
  const vowelly = ['aoeiqzuxeo', 'aikvuemoqa', 'iexuowiaoe', 'zuqiaw'].join('');
  assert.equal(scanText(`const token = 'ghp_${vowelly}';`, 'x.js').length, 1);
  for (const name of ['npm_config', 'sk_test', 'hf_hub', 'gh_pages', 'pk_index', 'sk-learn']) assert.deepEqual(scanText(`const token = '${name}';`, 'x.js'), [], name);
  // Sin prefijo conocido, unas letras al azar también avisan (casi no llevan vocales).
  assert.equal(scanText(`const token = '${body}_cache';`, 'x.js').length, 1);
});

test('una contraseña corta con letras seguidas sigue avisando (es mala, pero puede ser de verdad)', () => {
  assert.equal(scanText('DB_PASSWORD=abcdefghij9', '.env').length, 1);
  const short = ['Abcdefghij', '2026'].join('');
  assert.equal(scanText(`const password = "${short}";`, 'x.js').length, 1);
  // Y las cifras seguidas no son relleno: el número de un bot puede llevarlas.
  assert.equal(scanText(`TELEGRAM_TOKEN = "70123456789:AAH${['Qw7xK2', 'mPz9Lr4', 'TbY8vN3', 'cJ6dF1sH5gU0'].join('')}"`, 'config.py').length, 1);
});
