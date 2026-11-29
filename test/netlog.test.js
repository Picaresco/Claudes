const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { NetLog, redact, isPublic, isPublicHost, externalTargets } = require('../src/main/netlog');
const { toolInputSummary } = require('../src/main/hooks');
const { tempDir } = require('./helpers');

test('redact tapa contraseñas, tokens y credenciales', () => {
  // Claves inventadas, montadas a trozos para que nadie las tome por reales.
  const anthropicKey = `sk-ant-${'abc123'.repeat(5)}`;
  const githubKey = `ghp_${'ab12'.repeat(9)}`;
  const cases = [
    ['curl https://ana:secreto@servidor.com/x', 'secreto'],
    ['curl -H "Authorization: Bearer abcdef1234567890" https://api.x.com', 'abcdef1234567890'],
    ['https://x.com/a?token=abc123&b=1', 'abc123'],
    ['mysql --password=hunter2 -u root', 'hunter2'],
    ['curl -u admin:clave123 https://x.com', 'clave123'],
    ['sshpass -p miclave ssh host', 'miclave'],
    [`export CLAVE_API=${anthropicKey}`, anthropicKey],
    [`gh api -H "X-Token: ${githubKey}" /user`, githubKey],
  ];
  for (const [text, secret] of cases) {
    const out = redact(text);
    assert.ok(!out.includes(secret), `sigue viéndose «${secret}» en: ${out}`);
    assert.ok(out.includes('****'), `no se ha tapado nada en: ${out}`);
  }
});

// Un valor inventado que no puede salir en ningún texto tapado.
const X = `Zq9${'kT4v'.repeat(3)}`;

test('redact tapa la clave se escriba como se escriba', () => {
  const jwt = [`eyJ${'hbGci1'.repeat(4)}`, `eyJ${'zdWIi2'.repeat(4)}`, `Sf${'lKxw3'.repeat(5)}`].join('.');
  const prefixed = [`sk-proj-${'aB3_'.repeat(8)}`, `sk_live_${'aB3d'.repeat(6)}`, `rk_live_${'aB3d'.repeat(6)}`, `sk_test_${'aB3d'.repeat(6)}`, `AIza${'aB3d'.repeat(8)}xyz`, jwt,
    `glpat-${'aB3d'.repeat(5)}`, `npm_${'aB3d'.repeat(9)}`, `hf_${'aB3d'.repeat(8)}`, `ASIA${'A3B4'.repeat(4)}`, `xapp-${'1-A3B4'.repeat(4)}`, `ya29.${'aB3d'.repeat(8)}`];
  for (const key of prefixed) {
    const out = redact(`echo ${key} | clip`);
    assert.ok(!out.includes(key.slice(8)), `sigue viéndose en: ${out}`);
    assert.match(out, /\*\*\*\*.*\| clip$/);
  }
  const cases = [
    // Nombres con algo delante o detrás
    `DB_PASSWORD=${X} npm start`, `PGPASSWORD=${X} psql -h localhost`, `export MYSQL_PWD='${X}'`, `set SMTP_PASS=${X}`, `$env:API_TOKEN="${X}"`, `$env:API_TOKEN = '${X}'`,
    `AWS_SECRET_ACCESS_KEY=${X} aws s3 ls`, `AccountName=a;AccountKey=${X};x=1`, `dbPassword: ${X}`, `--db-password ${X}`, `--clientSecret=${X}`, `Server=a;User Id=b;Password=${X};`,
    `--from-literal=contraseña=${X}`, `GITHUB_TOKEN=${X}`, `-Credential x -Passphrase ${X}`, `ENCRYPTION_KEY=${X}`,
    // JSON, también metido en una orden con las comillas escapadas
    `{"password":"${X}","user":"ana"}`, `{"apiKey" : "${X}"}`, `curl -d "{\\"password\\":\\"${X}\\"}" https://x.com`, `{"body":"{\\\\\\"token\\\\\\":\\\\\\"${X}\\\\\\"}"}`, `{"password":"con \\" comillas ${X}"}`,
    `{'access_token': '${X}'}`, `"secret" => "${X}"`,
    // Opciones de cada programa
    `mysql -u root -p${X} -h localhost bd`, `mysqldump -p"${X}" bd`, `plink -ssh -pw ${X} root@nas`, `pscp.exe -pw "${X}" a b:`, `docker login -u ana -p ${X} registro.local`,
    `podman login --password ${X}`, `redis-cli -h nas -a ${X} ping`, `sqlcmd -S srv -U sa -P ${X}`, `7z a -p${X} copia.7z`, `unzip -P ${X} a.zip`, `psexec \\\\pc -u adm -p ${X} cmd`,
    `smbclient //nas/x -U ana%${X}`, `net use Z: \\\\nas\\datos ${X} /user:ana`, `net use \\\\nas\\datos "${X}" /user:ana`, `cmdkey /add:nas /user:ana /pass:${X}`,
    // Direcciones
    `git clone https://${X}${X}@github.com/a/b.git`, `postgres://ana:${X}@nas/bd`, `https://x.com/?x-api-key=${X}`, `https://x.com/#access_token=${X}`,
    // Una clave privada entera
    `-----BEGIN ${'OPENSSH'} PRIVATE KEY-----\n${X}\n${X}\n-----END ${'OPENSSH'} PRIVATE KEY-----`, `-----BEGIN RSA PRIVATE KEY-----\n${X}${X}`,
    `schtasks /create /ru ana /rp ${X} /tn t`, `ConvertTo-SecureString -String "${X}" -AsPlainText`, `ConvertTo-SecureString '${X}' -Force`,
    `curl -H "Authorization: ApiKey ${X}" https://x.com`, `{"Authorization":"Bearer ${X}"}`, `-H "Proxy-Authorization: ${X}"`, `wscat -H "x: Bearer ${X}"`, `https://x.com/a?key=${X}&b=1`, `https://x.com/a?b=1&sig=${X}`,
    `curl -H "X-Api-Key: ${X}" https://x.com`, `curl --header 'Cookie: sesion=${X}'`, `Authorization: Basic ${X}`, `-H "PRIVATE-TOKEN: ${X}"`,
  ];
  for (const text of cases) {
    const out = redact(text);
    assert.ok(!out.includes(X), `sigue viéndose en: ${out}`);
    assert.ok(out.includes('****'), `no se ha tapado nada en: ${out}`);
  }
  // Lo de alrededor se sigue leyendo.
  assert.equal(redact(`mysql -u root -p${X} -h localhost bd`), 'mysql -u root -p**** -h localhost bd');
  assert.match(redact(`curl -d "{\\"password\\":\\"${X}\\",\\"user\\":\\"ana\\"}" https://x.com`), /user.*ana.*https:\/\/x\.com$/);
  assert.equal(redact(redact(`DB_PASSWORD=${X} npm start`)), 'DB_PASSWORD=**** npm start');
});

test('redact tapa la clave entera aunque lleve comillas en un JSON dentro de otro, o «;» en una dirección', () => {
  const [one, two] = [['PARTE', 'uno'], ['PARTE', 'dos']].map((x) => x.join('-'));
  const clean = (text) => { const out = redact(text); assert.ok(!out.includes(one) && !out.includes(two), out); return out; };
  let json = JSON.stringify({ password: `${one}"${two}`, usuario: 'ana' });
  for (let depth = 1; depth <= 4; depth += 1) {
    assert.match(clean(json), depth === 1 ? /"usuario":"ana"/ : /usuario/);
    json = JSON.stringify({ body: json });
  }
  for (const value of [`${one}\\`, `${one}\\"${two}`, `${one}'${two}`, `"${one}"${two}`]) clean(JSON.stringify({ body: JSON.stringify({ token: value }) }));
  clean(`{\\"password\\":\\"${one} ${two}`); // sin cerrar
  for (const [sep, end] of [[';', '&page=2'], ['|', '&x=1'], ['<', '"'], [',', ' -o x'], ['#', '']]) {
    for (const name of ['access_token', 'password', 'api_key', 'sig']) {
      const out = clean(`curl "https://x.example/api?${name}=${one}${sep}${two}${end}`);
      assert.ok(out.endsWith(`${name}=****${end}`), out);
    }
  }
  assert.equal(redact('https://x.example/?page=2;sort=asc&token_type=bearer#x'), 'https://x.example/?page=2;sort=asc&token_type=bearer#x');
});

test('redact no toca lo que no es secreto', () => {
  for (const text of ['git status', 'https://example.com/docs?page=2', 'curl --proxy-bypass=localhost x', 'bypass=true', 'max_tokens=4096', '{"max_tokens":4096,"tokenizer":"bpe"}',
    'tokenizer=gpt2', 'compass=norte', 'keyboard=es', 'primary_key=id', 'mkdir -p src/app', 'docker run -p 8080:80 nginx', 'ssh -p 2222 ana@nas', 'cp -a a b', 'mysql --port=3306 -h nas',
    'net use Z: \\\\nas\\datos /persistent:yes', 'https://git@github.com/a/b.git', 'C:\\proyecto\\src\\secretos.js', 'node --test test/secretos.test.js', '«monkey» en src', 'sort -k 2 a.txt']) {
    assert.equal(redact(text), text);
  }
});

test('redact no se atasca con textos largos o raros', () => {
  const started = Date.now();
  for (const text of ['a'.repeat(8000), 'a.'.repeat(4000), 'password'.repeat(1000), '"'.repeat(8000), '\\"'.repeat(4000), 'mysql '.repeat(1300), 'docker login '.repeat(600), `password="${'\\'.repeat(7000)}`, 'a='.repeat(4000), '-----BEGIN PRIVATE KEY-----'.repeat(290), 'net use '.repeat(1000), ' '.repeat(8000)]) redact(text);
  assert.ok(Date.now() - started < 1500, `${Date.now() - started} ms`);
});

test('isPublic e isPublicHost distinguen la red local de internet', () => {
  for (const ip of ['10.0.0.57', '192.168.1.1', '172.16.5.4', '127.0.0.1', '169.254.1.1', '100.64.0.1', '::1', 'fe80::1']) {
    assert.equal(isPublic(ip), false, ip);
  }
  for (const ip of ['8.8.8.8', '172.32.0.1', '2001:4860:4860::8888']) assert.equal(isPublic(ip), true, ip);
  for (const host of ['localhost', 'nas', 'equipo.local', 'srv.lan', '10.0.0.5']) assert.equal(isPublicHost(host), false, host);
  for (const host of ['github.com', 'api.anthropic.com', '1.1.1.1']) assert.equal(isPublicHost(host), true, host);
});

test('externalTargets: solo los comandos que salen a internet', () => {
  assert.equal(externalTargets('ls -la'), null);
  assert.equal(externalTargets('ssh admin@10.0.0.57 show version'), null); // red local
  assert.deepEqual(externalTargets('curl https://api.github.com/repos'), ['api.github.com']);
  assert.deepEqual(externalTargets('git push origin main'), ['internet']); // sale, sin destino a la vista
  assert.deepEqual(externalTargets('npm install express'), ['internet']);
});

function makeLog(t, extra = {}) {
  const dir = tempDir(t);
  const sent = [];
  const log = new NetLog({
    logsDir: () => dir,
    send: (channel, entry) => sent.push({ channel, entry }),
    tabName: (id) => (id === 't1' ? 'Proyecto' : null),
    cwdOf: (id) => (id === 't1' ? 'C:\\Proyectos\\web' : null),
    ...extra,
  });
  return { log, sent, dir };
}

test('NetLog apunta la herramienta con la carpeta del proyecto y agrupa las repeticiones', (t) => {
  const { log, sent, dir } = makeLog(t);
  const ev = { event: 'PostToolUse', toolName: 'Read', toolInput: { file: 'C:\\Proyectos\\web\\a.txt' }, size: 2048 };
  log.fromHook('t1', ev);
  log.fromHook('t1', ev);
  const list = log.entries();
  assert.equal(list.length, 1);
  assert.equal(list[0].count, 2);
  assert.equal(list[0].size, 4096);
  assert.equal(list[0].cwd, 'C:\\Proyectos\\web');
  assert.equal(list[0].tabName, 'Proyecto');
  assert.equal(list[0].external, false);
  assert.deepEqual(sent.map((s) => s.channel), ['netlog:entry', 'netlog:update']);
  assert.match(fs.readFileSync(log.todayFile(), 'utf8'), /Proyecto · Archivo leído · C:\\Proyectos\\web\\a\.txt → Anthropic/);
  assert.ok(fs.readdirSync(dir).length === 1);
});

test('la clave se tapa antes de recortar, y no sale ni en el destino ni en el archivo', (t) => {
  const { log } = makeLog(t);
  const url = `https://${X}${X}@github.com/a/b.git`;
  const long = `https://ana:${X}${'y'.repeat(60)}@ejemplo.com/`;
  // La clave queda justo donde se corta, a la vista y en lo que guarda el hook.
  for (const pad of [100, 180, 380, 560, 580, 980]) {
    const command = `echo ${'a'.repeat(pad)} ${long}`;
    log.fromHook('t1', { event: 'PostToolUse', toolName: 'Bash', toolInput: toolInputSummary('Bash', { command }) });
    log.fromHook('t1', { event: 'PostToolUse', toolName: 'WebFetch', toolInput: toolInputSummary('WebFetch', { url: `https://x.com/${'a'.repeat(pad)}?token=${X}`, prompt: `${'b'.repeat(pad)} ${long}` }) });
    log.fromHook('t1', { event: 'PostToolUse', toolName: 'WebSearch', toolInput: toolInputSummary('WebSearch', { query: `${'c'.repeat(pad)} ${long}` }) });
    log.fromHook('t1', { event: 'PostToolUse', toolName: 'Grep', toolInput: toolInputSummary('Grep', { pattern: `${'d'.repeat(pad)} ${long}` }) });
    log.fromHook('t1', { event: 'PostToolUse', toolName: 'mcp__nas__subir', toolInput: toolInputSummary('mcp__nas__subir', { nota: 'e'.repeat(pad), url: long, password: X }) });
  }
  log.fromHook('t1', { event: 'PostToolUse', toolName: 'Bash', toolInput: toolInputSummary('Bash', { command: `git clone ${url}` }) });
  const shown = JSON.stringify(log.entries());
  const written = fs.readFileSync(log.todayFile(), 'utf8');
  for (const [where, text] of [['la lista', shown], ['el archivo', written]]) assert.ok(!text.includes(X.slice(0, 6)), `se ve la clave en ${where}: ${text.slice(Math.max(0, text.indexOf(X.slice(0, 6)) - 80), text.indexOf(X.slice(0, 6)) + 30)}`);
  const clone = log.entries().find((e) => e.target.startsWith('git clone'));
  assert.equal(clone.dest, 'github.com y Anthropic');
  assert.equal(clone.external, true);
  // Y los textos no se alargan por leer más para taparlos bien.
  for (const entry of log.entries()) assert.ok(entry.target.length <= 600 && entry.detail.length <= 400);
  assert.ok(log.entries().filter((e) => e.kind === 'mcp').every((e) => e.detail.length <= 200));
});

test('los registros viejos se borran también con la app abierta', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.match(main, /setInterval\(\(\) => logger\.clean\(\), 6 \* 3600 \* 1000\)\.unref\(\)/);
});

test('NetLog no retiene en memoria las entradas que ya han salido de la lista', (t) => {
  const { log } = makeLog(t);
  log.writeFile = () => {}; // sin escribir 5 000 líneas en disco
  for (let i = 0; i < 5000; i += 1) log.record({ tabId: 't1', kind: 'web', target: `https://ejemplo${i}.com/`, dest: 'Internet', external: true });
  assert.equal(log.entries().length, 3000);
  assert.equal(log.groups.size, 3000); // antes se quedaban las 5 000
  // Una repetición reciente se sigue agrupando.
  log.record({ tabId: 't1', kind: 'web', target: 'https://ejemplo4999.com/', dest: 'Internet', external: true });
  assert.equal(log.entries().length, 3000);
  assert.equal(log.entries().at(-1).count, 2);
});

test('NetLog marca lo que sale a internet y tapa los secretos', (t) => {
  const { log } = makeLog(t);
  log.fromHook('t1', { event: 'PostToolUse', toolName: 'Bash', toolInput: { command: 'curl -u ana:clave https://api.github.com/x' } });
  log.fromHook('t1', { event: 'PostToolUse', toolName: 'WebFetch', toolInput: { url: 'https://example.com/a?token=abc' } });
  log.fromHook('t1', { event: 'PostToolUse', toolName: 'mcp__claude_ai_Gmail__buscar', toolInput: { summary: '{}' } });
  log.fromHook('t1', { event: 'PreToolUse', toolName: 'Read', toolInput: { file: 'x' } }); // no cuenta: aún no se ha ejecutado
  const [cmd, web, mcp] = log.entries();
  assert.equal(log.entries().length, 3);
  assert.equal(cmd.external, true);
  assert.ok(!cmd.target.includes('clave'));
  assert.equal(web.external, true);
  assert.ok(!web.target.includes('abc'));
  assert.equal(mcp.dest, 'claude.ai y Anthropic');
});

test('la respuesta de las herramientas propias se suma a su salida a Codex, sin otra entrada', (t) => {
  const { log } = makeLog(t);
  log.record({ tabId: 't1', kind: 'opinion', target: 'Segunda opinión (código)', dest: 'OpenAI (Codex)', external: true });
  log.fromHook('t1', { event: 'PostToolUse', toolName: 'mcp__claudhome-codex__segunda_opinion', toolInput: { summary: '{}' }, size: 5000 });
  const entries = log.entries();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].size, 5000);
});
