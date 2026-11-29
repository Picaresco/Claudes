const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createContext, docxToText, readRule, parseTitle } = require('../src/main/context');
const { tempDir, makeZip } = require('./helpers');

test('readRule escribe las rutas de Windows como las compara Claude Code', () => {
  assert.equal(readRule('C:\\Docs\\x.pdf', false), 'Read(//c/Docs/x.pdf)');
  assert.equal(readRule('D:\\Proyectos\\web\\', true), 'Read(//d/Proyectos/web/**)');
  assert.equal(readRule('C:\\Docs\\informe[1].pdf', false), null); // con comodines no se puede expresar
  assert.equal(readRule('\\\\servidor\\compartida\\x.pdf', false), null); // sin letra de unidad
});

test('parseTitle saca el título de la página', () => {
  assert.equal(parseTitle('<html><head><title> Hola &amp; adiós </title></head></html>'), 'Hola & adiós');
  assert.equal(parseTitle('<meta property="og:title" content="Título OG"><title>Otro</title>'), 'Título OG');
  assert.equal(parseTitle('<title>Caf&#233; &#x1F512;</title>'), 'Café 🔒');
  assert.equal(parseTitle('<p>sin título</p>'), null);
});

test('docxToText pasa un Word a texto', (t) => {
  const dir = tempDir(t);
  const xml = '<w:document><w:body>'
    + '<w:p><w:r><w:t>Primer párrafo</w:t></w:r></w:p>'
    + '<w:p><w:r><w:t>Uno</w:t><w:tab/><w:t>dos &amp; tres</w:t></w:r></w:p>'
    + '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
    + '</w:body></w:document>';
  const file = path.join(dir, 'doc.docx');
  fs.writeFileSync(file, makeZip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': xml }));
  assert.equal(docxToText(file), 'Primer párrafo\nUno\tdos & tres\nA | B');
  fs.writeFileSync(path.join(dir, 'no.docx'), makeZip({ 'otro.txt': 'x' }));
  assert.throws(() => docxToText(path.join(dir, 'no.docx')), /no parece un documento de Word/);
});

function makeContext(t) {
  const userData = tempDir(t);
  const logs = [];
  const ctx = createContext({ app: { getPath: () => userData }, net: null, log: (text) => logs.push(text) });
  return { ctx, userData, logs };
}

test('prepare escribe el resumen y da los permisos de lectura', async (t) => {
  const { ctx } = makeContext(t);
  const docs = tempDir(t);
  const file = path.join(docs, 'notas.txt');
  fs.writeFileSync(file, 'hola');
  fs.mkdirSync(path.join(docs, 'carpeta'));
  fs.writeFileSync(path.join(docs, 'carpeta', 'a.md'), 'a');
  const context = {
    note: 'Usa siempre euros.',
    items: [
      { path: file },
      { path: path.join(docs, 'carpeta') },
      { path: path.join(docs, 'no-existe.pdf') },
      { path: path.join(docs, 'apagado.txt'), enabled: false },
      { url: 'https://example.com/guia', title: 'Guía' },
    ],
  };
  const out = await ctx.prepare('t1', 'Proyecto', context);
  assert.ok(out.promptFile && fs.existsSync(out.promptFile));
  const text = fs.readFileSync(out.promptFile, 'utf8');
  assert.match(text, /# Contexto del proyecto «Proyecto»/);
  assert.match(text, /Usa siempre euros\./);
  assert.ok(text.includes(`${file} — texto`));
  assert.match(text, /carpeta con 1 archivo/);
  assert.ok(!text.includes('no-existe.pdf'));
  assert.match(text, /https:\/\/example\.com\/guia — «Guía»/);
  assert.ok(out.allow.includes('WebFetch(domain:example.com)'));
  assert.equal(out.allow.filter((r) => r.startsWith('Read(')).length, process.platform === 'win32' ? 2 : 0);
});

test('sin contexto no hay archivo; un cambio se entrega una sola vez', async (t) => {
  const { ctx } = makeContext(t);
  const empty = await ctx.prepare('t1', 'Proyecto', { note: '', items: [] });
  assert.equal(empty.promptFile, null);
  assert.equal(ctx.pendingUpdate('t1'), null); // nada ha cambiado
  await ctx.update('t1', 'Proyecto', { note: 'Nueva nota', items: [] });
  const first = ctx.pendingUpdate('t1');
  assert.match(first.hookSpecificOutput.additionalContext, /Nueva nota/);
  assert.equal(first.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.equal(ctx.pendingUpdate('t1'), null); // ya entregado
  await ctx.update('t1', 'Proyecto', { note: '', items: [] });
  assert.match(ctx.pendingUpdate('t1').hookSpecificOutput.additionalContext, /ha quitado el contexto/);
  assert.equal(ctx.pendingUpdate('otra'), null); // pestaña desconocida
});

// Un Word con un solo párrafo.
const word = (text) => makeZip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': `<w:document><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>` });
// Lo que Claude leería de cada Word del contexto: { ruta del Word: texto }.
async function wordTexts(ctx, files) {
  const { promptFile } = await ctx.prepare('t1', 'Proyecto', { note: '', items: files.map((p) => ({ path: p })) });
  const prompt = fs.readFileSync(promptFile, 'utf8');
  return Object.fromEntries([...prompt.matchAll(/^- (.+\.docx) — documento de Word; su texto está en (.+)$/gm)].map((m) => [m[1], fs.readFileSync(m[2], 'utf8')]));
}

test('dos Word con el mismo nombre en carpetas distintas no se mezclan', async (t) => {
  const { ctx } = makeContext(t);
  const docs = tempDir(t);
  const [a, b] = ['cliente-A', 'cliente-B'].map((name) => path.join(docs, name, 'informe.docx'));
  for (const [file, text] of [[a, 'Texto del cliente A'], [b, 'Texto del cliente B']]) {
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, word(text));
  }
  const texts = await wordTexts(ctx, [a, b]);
  assert.match(texts[a], /Texto del cliente A/);
  assert.match(texts[b], /Texto del cliente B/);
  assert.doesNotMatch(texts[b], /cliente A/);
  assert.match(texts[b], /cliente-B/); // y dice de qué Word sale
});

test('lo que se pide para una pestaña se hace en orden: manda lo último, aunque lo anterior tarde más', async (t) => {
  const { ctx } = makeContext(t);
  const docs = tempDir(t);
  const [a, b] = ['uno.docx', 'dos.docx'].map((name) => path.join(docs, name));
  fs.writeFileSync(a, word('Texto uno'));
  fs.writeFileSync(b, word('Texto dos'));
  const slow = path.join(docs, 'lento.txt'); // un documento que tarda en contestar (una carpeta de red)
  fs.writeFileSync(slow, 'x');
  let go;
  let waits = true;
  const { stat } = fs.promises;
  t.mock.method(fs.promises, 'stat', async (file, ...rest) => {
    if (file === slow && waits) await new Promise((resolve) => { go = resolve; });
    return stat.call(fs.promises, file, ...rest);
  });
  const { promptFile } = await ctx.prepare('t1', 'Proyecto', { note: '', items: [{ path: a }] });
  // Se añaden «uno» y el lento, y enseguida se cambian por «dos».
  const first = ctx.update('t1', 'Proyecto', { note: 'la de antes', items: [{ path: a }, { path: slow }] });
  const second = ctx.update('t1', 'Proyecto', { note: 'la de ahora', items: [{ path: b }] });
  assert.ok((await ctx.prepare('t2', 'Otro', { note: 'x', items: [] })).promptFile); // otra pestaña no espera
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  go();
  waits = false;
  await first;
  const last = await second;
  assert.ok(last.allow.length > 0);
  const prompt = fs.readFileSync(promptFile, 'utf8');
  assert.match(prompt, /la de ahora[\s\S]*dos\.docx/);
  assert.doesNotMatch(prompt, /la de antes|uno\.docx|lento/);
  assert.match(ctx.pendingUpdate('t1').hookSpecificOutput.additionalContext, /la de ahora/);
  // Está el texto de «dos», que Claude va a leer, y ya no el de «uno».
  assert.match(fs.readFileSync(/dos\.docx — documento de Word; su texto está en (.+)$/m.exec(prompt)[1], 'utf8'), /Texto dos/);
  assert.deepEqual(fs.readdirSync(path.dirname(promptFile)).filter((name) => /^(uno|dos)/.test(name)).map((name) => name.slice(0, 3)), ['dos']);
  // Una pestaña que se cierra mientras se prepara no deja nada apuntado ni en el disco.
  waits = true;
  const late = ctx.prepare('t3', 'Tres', { note: 'y', items: [{ path: slow }] });
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  const forgotten = ctx.forget('t3');
  go();
  const gone = await late;
  await forgotten;
  assert.equal(fs.existsSync(gone.promptFile), false);
  assert.equal(ctx.pendingUpdate('t3'), null);
});

test('si un Word se sustituye por otro, se lee el nuevo aunque tenga la misma fecha y tamaño o sea más antiguo', async (t) => {
  const { ctx } = makeContext(t);
  const file = path.join(tempDir(t), 'informe.docx');
  const date = new Date('2026-01-10T10:00:00Z');
  fs.writeFileSync(file, word('version UNO'));
  fs.utimesSync(file, date, date);
  assert.match((await wordTexts(ctx, [file]))[file], /version UNO/);
  fs.writeFileSync(file, word('version DOS')); // mismo tamaño y, al restaurarlo, la misma fecha
  fs.utimesSync(file, date, date);
  assert.match((await wordTexts(ctx, [file]))[file], /version DOS/);
  const older = new Date('2020-01-01T10:00:00Z');
  fs.writeFileSync(file, word('version antigua'));
  fs.utimesSync(file, older, older);
  assert.match((await wordTexts(ctx, [file]))[file], /version antigua/);
});

test('reabrir una pestaña justo después de cerrarla no se queda sin sus instrucciones', async (t) => {
  const { ctx } = makeContext(t);
  for (let i = 0; i < 15; i += 1) {
    await ctx.prepare('t1', 'Proyecto', { note: `nota ${i}`, items: [] });
    ctx.forget('t1'); // borra en segundo plano…
    const again = await ctx.prepare('t1', 'Proyecto', { note: `nota nueva ${i}`, items: [] }); // …y se reabre ya
    await new Promise((resolve) => { setTimeout(resolve, 15); });
    assert.ok(fs.existsSync(again.promptFile), `intento ${i}: han desaparecido las instrucciones`);
    assert.match(fs.readFileSync(again.promptFile, 'utf8'), new RegExp(`nota nueva ${i}`));
  }
});
