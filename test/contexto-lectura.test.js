// Cómo se lee cada elemento del contexto para su ficha (src/main/context-read.js y web-page.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('node:events');
const { createReader, excerpt, shrinkWith, windowsPdf } = require('../src/main/context-read');
const { createWeb, pageText } = require('../src/main/web-page');
const { tempDir, makeZip } = require('./helpers');

const write = (dir, name, data) => { const file = path.join(dir, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); return file; };
const word = (text) => makeZip({ 'word/document.xml': `<w:document><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:document>` });
const textOf = (read) => read.blocks.map((b) => b.text).join('');
const key = () => `sk-ant-api03-${'aB3dE5gH7jK9'.repeat(3)}`; // se monta al ejecutar: no es una clave

test('cada tipo de documento llega a Haiku a su manera', async (t) => {
  const dir = tempDir(t);
  const reader = createReader({ pdf: async () => ({ total: 12, pages: [] }) });
  const pdf = await reader.read({ path: write(dir, 'a.PDF', 'bytes del pdf') });
  assert.deepEqual(pdf.blocks, [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: Buffer.from('bytes del pdf').toString('base64') } }]);
  assert.equal(pdf.partial, false);
  const image = await reader.read({ path: write(dir, 'foto.jpeg', 'bytes') });
  assert.equal(image.blocks[0].type, 'image');
  assert.equal(image.blocks[0].source.media_type, 'image/jpeg');
  assert.equal(textOf(await reader.read({ path: write(dir, 'b.docx', word('Hola Word')) })), 'Hola Word');
  assert.equal(textOf(await reader.read({ path: write(dir, 'c.txt', Buffer.from('\ufeffcañón', 'utf16le')) })), 'cañón');
});

test('lo que no se puede leer dice por qué', async (t) => {
  const dir = tempDir(t);
  const reader = createReader({ pdf: async () => null, limits: { file: 1000, image: 500 } });
  const fail = async (name, data) => (await reader.read({ path: write(dir, name, data) })).fail;
  assert.match(await fail('a.zip', 'x'), /no sabe leer este tipo/);
  assert.match(await fail('raro.txt', Buffer.from([1, 0, 2, 3, 0, 0, 9, 9])), /no sabe leer este tipo/);
  assert.equal(await fail('vacio.md', '  \n'), 'está vacío');
  assert.equal(await fail('grande.txt', 'x'.repeat(1001)), 'es demasiado grande');
  assert.equal(await fail('grande.pdf', 'x'.repeat(1001)), 'es demasiado grande');
  assert.equal(await fail('grande.png', 'x'.repeat(501)), 'es demasiado grande');
  assert.match(await fail('roto.xlsx', 'no es un zip'), /no parece un libro de Excel/);
  await assert.rejects(reader.read({ path: path.join(dir, 'no-existe.txt') }), { code: 'ENOENT' });
});

test('una imagen grande se envía reducida', async (t) => {
  const reader = createReader({ shrink: (data) => (data.length > 100 ? { data: Buffer.from('mini'), media: 'image/jpeg' } : null), limits: { image: 50 } });
  const read = await reader.read({ path: write(tempDir(t), 'a.png', 'x'.repeat(200)) });
  assert.deepEqual(read.blocks[0].source, { type: 'base64', media_type: 'image/jpeg', data: Buffer.from('mini').toString('base64') });
});

test('las claves no se envían: ni sus archivos ni las que haya en un texto', async (t) => {
  const dir = tempDir(t);
  const reader = createReader({ pdf: async (_file, max) => ({ total: 200, pages: max ? [`clave ${key()}`] : [] }) });
  for (const name of ['.env', '.env.local', 'servidor.pem', 'id_ed25519', 'credentials.json', 'acceso.kdbx']) {
    assert.deepEqual(await reader.read({ path: write(dir, name, 'x') }), { fail: 'puede guardar claves' }, name);
  }
  for (const read of [await reader.read({ path: write(dir, 'notas.md', `clave ${key()}`) }), await reader.read({ path: write(dir, 'b.docx', word(`clave ${key()}`)) }), await reader.read({ path: write(dir, 'largo.pdf', 'x') })]) {
    assert.match(textOf(read), /clave \*\*\*\*/);
  }
  const folder = textOf(await reader.read({ path: dir }));
  assert.ok(!folder.includes(key()));
  assert.ok(!/Archivo «(servidor\.pem|credentials\.json|id_ed25519)»/.test(folder));
});

test('un enlace a un archivo de claves cuenta como ese archivo', async (t) => {
  const dir = tempDir(t);
  const file = write(dir, 'notas.txt', 'contenido');
  t.mock.method(fs.promises, 'realpath', async () => path.join(dir, 'id_rsa'));
  assert.deepEqual(await createReader({}).read({ path: file }), { fail: 'puede guardar claves' });
  // Si no se puede saber adónde lleva (pasa en algunas unidades), un enlace no se lee; un archivo normal, sí.
  fs.promises.realpath.mock.mockImplementation(async () => { throw Object.assign(new Error('no'), { code: 'EISDIR' }); });
  assert.equal(textOf(await createReader({}).read({ path: file })), 'contenido');
  t.mock.method(fs.promises, 'lstat', async () => ({ isSymbolicLink: () => true }));
  assert.deepEqual(await createReader({}).read({ path: file }), { fail: 'no se sabe a qué archivo lleva' });
});

test('de un PDF muy largo se envía el texto de sus páginas, y se sabe si falta algo', async (t) => {
  const file = write(tempDir(t), 'a.pdf', 'x');
  const asked = [];
  const pdfOf = (total) => async (_file, max) => { asked.push(max); return { total, pages: Array.from({ length: Math.min(max, total) }, (_, i) => `texto ${i + 1}`) }; };
  const all = await createReader({ pdf: pdfOf(101) }).read({ path: file });
  assert.match(textOf(all), /^\[Página 1\]\ntexto 1\n\n\[Página 2\]/);
  assert.match(textOf(all), /\[Página 101\]\ntexto 101$/);
  assert.equal(all.partial, false);
  assert.deepEqual(asked, [0, 300]); // primero solo las cuenta
  assert.equal((await createReader({ pdf: pdfOf(301) }).read({ path: file })).partial, true);
  const blank = createReader({ pdf: async (_f, max) => ({ total: 150, pages: max ? ['', ' '] : [] }) });
  assert.match((await blank.read({ path: file })).fail, /no ha podido leer su texto/);
});

test('de un texto larguísimo llegan el principio y trozos del resto, también del final', () => {
  const text = `PRINCIPIO ${'a'.repeat(50000)} MITAD ${'b'.repeat(50000)} FINAL`;
  const cut = excerpt(text, 10000);
  assert.equal(cut.partial, true);
  assert.ok(cut.text.length <= 10000 + 8 * 5);
  assert.match(cut.text, /^PRINCIPIO /);
  assert.match(cut.text, / FINAL$/);
  assert.ok(cut.text.includes('aaa') && cut.text.includes('bbb'));
  assert.deepEqual(excerpt('corto', 5), { text: 'corto', partial: false });
});

test('de una carpeta llegan sus nombres y el principio de los archivos principales', async (t) => {
  const dir = tempDir(t);
  write(dir, 'z.txt', 'texto de z');
  write(dir, 'README.md', 'lo primero');
  write(dir, path.join('sub', 'informe.docx'), word('dentro de sub'));
  write(dir, 'foto.png', 'x');
  write(dir, 'manual.pdf', 'x');
  write(dir, path.join('node_modules', 'x', 'a.md'), 'no');
  write(dir, path.join('.git', 'config'), 'no');
  write(dir, 'app.asar', 'no');
  const reader = createReader({ pdf: async (_f, max) => ({ total: 9, pages: Array(max).fill('página del manual') }) });
  const read = await reader.read({ path: dir });
  assert.deepEqual(read.names, ['README.md', 'manual.pdf', 'z.txt', path.join('sub', 'informe.docx')]);
  assert.equal(read.partial, true); // la foto no se abre y del manual faltan páginas
  const text = textOf(read);
  assert.match(text, /^Es una carpeta con 5 archivos\. Son estos:\n/);
  assert.match(text, /foto\.png/);
  assert.match(text, /Archivo «README\.md»:\nlo primero/);
  assert.match(text, /dentro de sub/);
  assert.doesNotMatch(text, /node_modules|config|asar/);
  assert.match((await reader.read({ path: tempDir(t) })).fail, /no tiene archivos/);
});

test('una carpeta enorme se lee hasta un límite, y una que no responde se deja para más tarde', async (t) => {
  const dir = tempDir(t);
  for (let i = 0; i < 12; i += 1) write(dir, `${String(i).padStart(2, '0')}.txt`, `texto ${i}`);
  const read = await createReader({ limits: { files: 10, names: 4, open: 3 } }).read({ path: dir });
  assert.equal(read.names.length, 3);
  assert.match(textOf(read), /^Es una carpeta con más de 10 archivos\. Estos son los 4 primeros:\n00\.txt\n01\.txt\n02\.txt\n03\.txt\n\n/);
  assert.equal(read.partial, true);
  const slow = createReader({ limits: { folderTime: -1 } });
  assert.deepEqual(await slow.read({ path: dir }), { fail: 'la carpeta tarda demasiado en responder', again: true });
  await assert.rejects(slow.version({ path: dir }), { slow: true });
});

test('no se sale de la carpeta por un enlace', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = tempDir(t);
  const outside = tempDir(t);
  write(outside, 'secreto.txt', 'de fuera');
  write(dir, 'a.txt', 'de dentro');
  fs.symlinkSync(outside, path.join(dir, 'enlace'), 'junction');
  assert.doesNotMatch(textOf(await createReader({}).read({ path: dir })), /secreto|de fuera/);
});

test('se nota cualquier cambio en un documento o en una carpeta', async (t) => {
  const dir = tempDir(t);
  const reader = createReader({});
  const file = write(dir, 'a.txt', 'uno');
  const date = new Date('2026-01-10T10:00:00Z');
  fs.utimesSync(file, date, date);
  const first = await reader.version({ path: file });
  assert.equal(await reader.version({ path: file }), first);
  await new Promise((resolve) => { setTimeout(resolve, 30); }); // Windows no apunta los cambios más seguidos con distinta hora
  fs.writeFileSync(file, 'dos'); // mismo tamaño y misma fecha
  fs.utimesSync(file, date, date);
  assert.notEqual(await reader.version({ path: file }), first);
  const folder = await reader.version({ path: dir });
  assert.equal(await reader.version({ path: dir }), folder);
  write(dir, path.join('sub', 'b.txt'), 'x');
  assert.notEqual(await reader.version({ path: dir }), folder);
  assert.equal(await reader.version({ url: 'https://ejemplo.org/' }), null);
});

// ── Páginas web ──

// Una red de mentira: cada dirección da { to } (redirección), { status, type, body } o { fail }.
// ips: a qué direcciones lleva el DNS cada nombre (si no se dice, a una de internet); null: no hay DNS.
function fakeNet(pages, seen = [], ips = {}) {
  return {
    async resolveHost(host) {
      if (!ips) throw new Error('net::ERR_NAME_NOT_RESOLVED');
      if (ips[host] === null) throw new Error('net::ERR_NAME_NOT_RESOLVED');
      return { endpoints: (ips[host] || ['93.184.216.34']).map((address) => ({ address })) };
    },
    request(options) {
      const request = new EventEmitter();
      const go = (url) => setImmediate(() => {
        seen.push(url);
        const page = pages[url] || { status: 404, type: 'text/html', body: 'no' };
        if (request.aborted) return;
        if (page.fail) request.emit('error', new Error(page.fail));
        else if (page.to) { request.next = page.to; request.emit('redirect', 302, 'GET', page.to); } else {
          const response = new EventEmitter();
          response.statusCode = page.status || 200;
          response.headers = { 'content-type': [page.type || 'text/html; charset=utf-8'] };
          request.emit('response', response);
          for (const chunk of [].concat(page.body)) if (!request.aborted) response.emit('data', Buffer.from(chunk));
          if (!request.aborted) response.emit('end');
        }
      });
      request.options = options;
      request.followRedirect = () => go(request.next);
      request.abort = () => { request.aborted = true; };
      request.end = () => go(options.url);
      seen.options = options;
      return request;
    },
  };
}
const long = 'Un texto con contenido de verdad. '.repeat(10);

test('de una página llega lo que se lee, con su título y sin código', async () => {
  const seen = [];
  const web = createWeb({ net: fakeNet({
    'https://ejemplo.org/a': { to: 'https://www.ejemplo.org/b' },
    'https://www.ejemplo.org/b': { body: `<html><head><title>Guía</title><style>.x{}</style></head><body><!-- nota --><script>alert("no")</script><h1>Colores</h1><p>Azul &amp; verde</p><p>${long}</p></body></html>` },
  }, seen) });
  const page = await web.read('https://ejemplo.org/a');
  assert.match(page.text, /^Guía\n\nColores\nAzul & verde\nUn texto con contenido/);
  assert.doesNotMatch(page.text, /alert|nota|\.x/);
  assert.deepEqual(seen.filter(String), ['https://ejemplo.org/a', 'https://www.ejemplo.org/b']);
  assert.equal(seen.options.credentials, 'omit'); // sin cookies, y sin guardar las que dé
  assert.equal(seen.options.useSessionCookies, false);
  assert.equal(pageText('<p>a</p><p>b<br>c</p>'), 'a\nb\nc');
});

test('una web de internet no puede llevar a este equipo ni a la red', async () => {
  for (const to of ['http://127.0.0.1:8080/', 'http://localhost/', 'http://10.0.0.1/', 'http://[::1]/', 'http://[::ffff:a00:1]/', 'http://[fe80::1]/', 'http://0.0.0.0/', 'http://198.18.0.1/', 'http://100.64.0.1/', 'http://192.168.1.1/', 'file:///C:/x.txt']) {
    const seen = [];
    const web = createWeb({ net: fakeNet({ 'https://ejemplo.org/': { to }, [to]: { body: long } }, seen) });
    assert.deepEqual(await web.read('https://ejemplo.org/'), { error: 'no se ha podido abrir la página', again: true }, to);
    assert.deepEqual(seen.filter(String), ['https://ejemplo.org/'], to);
  }
  // Una dirección de la red que ha añadido el propio usuario sí se puede leer.
  const own = createWeb({ net: fakeNet({ 'http://10.0.0.5/': { to: 'http://10.0.0.5/wiki' }, 'http://10.0.0.5/wiki': { body: long } }) });
  assert.match((await own.read('http://10.0.0.5/')).text, /contenido de verdad/);
});

test('tampoco si es el DNS el que lleva a la red', async () => {
  const pages = { 'https://ejemplo.org/': { to: 'https://salto.example.net/' }, 'https://salto.example.net/': { body: long }, 'https://intranet.ejemplo.org/': { to: 'https://wiki.ejemplo.org/' }, 'https://wiki.ejemplo.org/': { body: long } };
  const seen = [];
  const read = (url, ips) => createWeb({ net: fakeNet(pages, seen, ips) }).read(url);
  for (const ip of ['10.0.0.8', '127.0.0.1', '169.254.1.1', '::1', 'fd00::1', '::ffff:10.0.0.8', '::ffff:a00:8']) {
    seen.length = 0;
    assert.deepEqual(await read('https://ejemplo.org/', { 'salto.example.net': ['93.184.216.34', ip] }), { error: 'no se ha podido abrir la página', again: true }, ip);
    assert.deepEqual(seen.filter(String), ['https://ejemplo.org/'], ip);
  }
  assert.match((await read('https://ejemplo.org/', {})).text, /contenido de verdad/);
  // Si este equipo sabe resolver nombres pero ese no, no se sabe adónde lleva: no se sigue.
  assert.deepEqual(await read('https://ejemplo.org/', { 'salto.example.net': null }), { error: 'no se ha podido abrir la página', again: true });
  // Una dirección IPv6 de internet cuenta como de internet.
  pages['http://[2606:4700::1111]/'] = { to: 'http://192.168.1.1/' };
  pages['http://192.168.1.1/'] = { body: long };
  assert.deepEqual(await read('http://[2606:4700::1111]/', {}), { error: 'no se ha podido abrir la página', again: true });
  pages['http://[2606:4700::2222]/'] = { to: 'http://[2606:4700::3333]/' };
  pages['http://[2606:4700::3333]/'] = { body: long };
  assert.match((await read('http://[2606:4700::2222]/', null)).text, /contenido de verdad/);
  // Una de la red que ha añadido el propio usuario, aunque su nombre parezca de internet, sí.
  assert.match((await read('https://intranet.ejemplo.org/', { 'intranet.ejemplo.org': ['10.0.0.5'], 'wiki.ejemplo.org': ['10.0.0.6'] })).text, /contenido de verdad/);
  // Pero tampoco esa puede llevar a un archivo de este equipo.
  const own = createWeb({ net: fakeNet({ 'http://10.0.0.5/': { to: 'file:///C:/x.txt' }, 'file:///C:/x.txt': { body: long } }) });
  assert.deepEqual(await own.read('http://10.0.0.5/'), { error: 'no se ha podido abrir la página', again: true });
  // Si este equipo no sabe resolver nombres (lo hace un proxy), cuenta el nombre.
  pages['https://otra.org/'] = { to: 'http://10.0.0.1/' };
  pages['http://10.0.0.1/'] = { body: long };
  assert.deepEqual(await read('https://otra.org/', null), { error: 'no se ha podido abrir la página', again: true });
  assert.match((await read('https://ejemplo.org/', null)).text, /contenido de verdad/);
});

test('no se da vueltas sin fin entre páginas', async () => {
  const seen = [];
  const web = createWeb({ net: fakeNet({ 'https://a.org/': { to: 'https://b.org/' }, 'https://b.org/': { to: 'https://a.org/' } }, seen) });
  assert.deepEqual(await web.linkInfo('https://a.org/'), { ok: false, error: 'Demasiadas redirecciones.' });
  assert.equal(seen.filter(String).length, 9);
});

test('una página que pide iniciar sesión, falla o llega vacía lo dice', async () => {
  const web = createWeb({ net: fakeNet({
    'https://a.org/': { to: 'https://a.org/login' }, 'https://a.org/login': { body: long },
    'https://b.org/': { status: 403, body: long }, 'https://c.org/': { status: 500, body: long },
    'https://d.org/': { body: '<div id="app"></div>' }, 'https://e.org/': { type: 'application/zip', body: 'x' }, 'https://f.org/': { fail: 'sin red' },
  }) });
  assert.deepEqual(await web.read('https://a.org/'), { error: 'la página pide iniciar sesión' });
  assert.deepEqual(await web.read('https://b.org/'), { error: 'la página pide iniciar sesión' });
  assert.deepEqual(await web.read('https://c.org/'), { error: 'la página responde con un error (500)', again: true });
  assert.match((await web.read('https://d.org/')).error, /casi no tiene texto/);
  assert.match((await web.read('https://e.org/')).error, /no es una página de texto/);
  assert.deepEqual(await web.read('https://f.org/'), { error: 'no se ha podido abrir la página', again: true });
});

test('una página gigante se corta, un PDF enlazado se lee y se respeta su juego de caracteres', async () => {
  const web = createWeb({ net: fakeNet({
    'https://a.org/': { type: 'text/plain', body: [Buffer.alloc(15e6, 'a'), Buffer.alloc(15e6, 'b')] },
    'https://b.org/': { type: 'application/pdf', body: 'bytes' },
    'https://c.org/': { type: 'application/pdf', body: [Buffer.alloc(15e6), Buffer.alloc(15e6)] },
    'https://d.org/': { type: 'text/html; charset=iso-8859-1', body: Buffer.from(`<p>España ${long}</p>`, 'latin1') },
  }) });
  const big = await web.read('https://a.org/');
  assert.equal(big.text.length, 20 * 1024 * 1024);
  assert.equal(big.cut, true);
  assert.equal((await web.read('https://b.org/')).pdf.toString(), 'bytes');
  assert.match((await web.read('https://c.org/')).error, /demasiado grande/);
  assert.match((await web.read('https://d.org/')).text, /^España /);
});

test('las claves de una página tampoco se envían', async () => {
  const reader = createReader({ web: createWeb({ net: fakeNet({ 'https://a.org/': { body: `<p>${long} La clave es ${key()}.</p>` } }) }) });
  const text = textOf(await reader.read({ url: 'https://a.org/' }));
  assert.match(text, /La clave es \*\*\*\*\./);
  assert.ok(!text.includes(key()));
});

test('la ficha de un enlace cambia solo si cambia lo que dice', async () => {
  const pages = { 'https://a.org/': { body: `<p>${long}</p>` }, 'https://b.org/': { status: 401, body: 'x' } };
  const reader = createReader({ web: createWeb({ net: fakeNet(pages) }) });
  const first = await reader.read({ url: 'https://a.org/' });
  pages['https://a.org/'] = { body: `<script>otro()</script><p>${long}</p>` };
  assert.equal((await reader.read({ url: 'https://a.org/' })).version, first.version);
  pages['https://a.org/'] = { body: `<p>${long} Y algo más.</p>` };
  assert.notEqual((await reader.read({ url: 'https://a.org/' })).version, first.version);
  assert.deepEqual(await reader.read({ url: 'https://b.org/' }), { fail: 'la página pide iniciar sesión', again: false });
});

test('Windows cuenta las páginas y lee el texto; si no puede, se sabe', async () => {
  const calls = [];
  const run = (answer, err = null) => windowsPdf((file, args, options, done) => { calls.push({ file, args, options }); done(err, answer); });
  assert.deepEqual(await run('{"total":2,"pages":["uno","dos"]}')('C:\\a.pdf', 5), { total: 2, pages: ['uno', 'dos'] });
  assert.equal(calls[0].options.env.CLAUDES_PDF, 'C:\\a.pdf');
  assert.equal(calls[0].options.env.CLAUDES_PDF_PAGES, '5');
  assert.match(Buffer.from(calls[0].args.at(-1), 'base64').toString('utf16le'), /Windows\.Media\.Ocr/);
  assert.deepEqual(await run('{"total":1,"pages":"una"}')('a', 1), { total: 1, pages: ['una'] }); // PowerShell, con una sola
  assert.equal(await run('', new Error('protegido'))('a', 1), null);
  assert.equal(await run('basura')('a', 1), null);
  // Con el PowerShell de Windows, y sin dejar ocupada la carpeta de la app.
  assert.match(calls[0].file, /System32.WindowsPowerShell.v1\.0.powershell\.exe$/);
  assert.equal(calls[0].options.cwd, process.env.SystemRoot || 'C:\\Windows');
});

test('un PDF largo lo leen varios procesos a la vez, y sus páginas salen en orden', async () => {
  const calls = [];
  // Cada uno lee las suyas: de la primera que le toca, de tantas en tantas.
  const reading = (total, fails = -1) => windowsPdf((_exe, _args, { env }, done) => {
    const [max, start, step] = ['PAGES', 'START', 'STEP'].map((name) => Number(env[`CLAUDES_PDF_${name}`]));
    calls.push({ max, start, step });
    const pages = [];
    for (let i = start; i < Math.min(max, total); i += step) pages.push(`página ${i + 1}`);
    setImmediate(() => (start === fails ? done(new Error('no')) : done(null, JSON.stringify({ total, pages: pages.length === 1 ? pages[0] : pages }))));
  }, 4);
  const expected = (n) => Array.from({ length: n }, (_, i) => `página ${i + 1}`);
  for (const [total, max, read] of [[120, 300, 120], [350, 300, 300], [3, 300, 3], [1, 300, 1], [0, 300, 0], [42, 41, 41]]) {
    calls.length = 0;
    assert.deepEqual(await reading(total)('a.pdf', max), { total, pages: expected(read) }, `${total} páginas, ${max} como mucho`);
    assert.deepEqual(calls, [0, 1, 2, 3].map((start) => ({ max, start, step: 4 })));
  }
  // Las primeras páginas (o solo contarlas), con uno.
  for (const max of [0, 5, 40]) {
    calls.length = 0;
    await reading(120)('a.pdf', max);
    assert.deepEqual(calls, [{ max, start: 0, step: 1 }]);
  }
  assert.equal(await reading(120, 2)('a.pdf', 300), null); // si falla uno, faltan páginas
});

test('al cerrar la app se corta lo que Windows esté leyendo', async () => {
  const killed = [];
  const ends = [];
  const pdf = windowsPdf((_exe, args, options, done) => { ends.push(done); return { kill: () => killed.push(options.env.CLAUDES_PDF) }; });
  const first = pdf('a.pdf', 1);
  pdf('b.pdf', 1);
  ends[0](null, '{"total":1,"pages":[]}');
  await first;
  pdf.stop();
  assert.deepEqual(killed, ['b.pdf']);
});

test('una imagen grande se reduce sin deformarla, y conserva la transparencia si cabe', () => {
  const electron = (width, height, pngSize = 10) => {
    const resized = [];
    const image = { getSize: () => ({ width, height }), resize: (size) => { resized.push(size); return { toPNG: () => Buffer.alloc(pngSize), toJPEG: () => Buffer.from('jpeg') }; } };
    return { resized, shrink: shrinkWith({ createFromBuffer: () => image }) };
  };
  const png = Buffer.from('\x89PNG resto', 'latin1');
  const jpeg = Buffer.from('\xff\xd8\xff resto', 'latin1');
  assert.equal(electron(2000, 1500).shrink(jpeg), null); // ya es pequeña
  assert.equal(electron(0, 0).shrink(jpeg), null); // Electron no sabe abrirla
  const wide = electron(6000, 4000);
  assert.deepEqual(wide.shrink(jpeg), { data: Buffer.from('jpeg'), media: 'image/jpeg' });
  assert.deepEqual(wide.resized, [{ width: 2000, quality: 'good' }]);
  const tall = electron(3000, 4000);
  assert.deepEqual(tall.shrink(png), { data: Buffer.alloc(10), media: 'image/png' });
  assert.deepEqual(tall.resized, [{ height: 2000, quality: 'good' }]);
  assert.equal(electron(3000, 4000, 4e6).shrink(png).media, 'image/jpeg');
});
