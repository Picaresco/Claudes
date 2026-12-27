const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createContext, readRule, RULES, HOOK_ROOM } = require('../src/main/context');
const { keyOf } = require('../src/main/context-cards');
const { officeText } = require('../src/main/office-text');
const { parseTitle } = require('../src/main/web-page');
const { tempDir, makeZip, waitFor } = require('./helpers');

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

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

test('un Word se pasa a texto con sus párrafos, tabuladores y tablas', () => {
  const xml = '<w:document><w:body>'
    + '<w:p><w:r><w:t>Primer párrafo</w:t></w:r></w:p>'
    + '<w:p><w:r><w:t>Uno</w:t><w:tab/><w:t>dos &amp; tres</w:t></w:r></w:p>'
    + '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
    + '</w:body></w:document>';
  const file = makeZip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': xml });
  assert.equal(officeText(file, 'doc.docx'), 'Primer párrafo\nUno\tdos & tres\nA | B');
});

// Un store de mentira, como el de la app (store.js).
function fakeStore() {
  const data = {};
  return { data, get: (key, fallback) => (key in data ? data[key] : fallback), set: (key, value) => { data[key] = value; } };
}

// Las fichas, de mentira: c.known es lo que se sabe de cada una y c.gate, lo que hay que esperar.
function fakeCards() {
  const c = { known: new Map(), wanted: new Map(), asked: [], gate: Promise.resolve() };
  return Object.assign(c, {
    set: (item, value) => c.known.set(keyOf(item), value),
    want: (tabId, items) => c.wanted.set(tabId, items),
    drop: (tabId) => c.wanted.delete(tabId),
    settle: (tabId, only = () => true) => { c.asked.push((c.wanted.get(tabId) || []).filter(only)); return c.gate; },
    users: (key) => [...c.wanted].filter(([, items]) => items.some((item) => keyOf(item) === key)).map(([tabId]) => tabId),
    peek: (item) => c.known.get(keyOf(item)) || { pending: true },
    unreachable: (item) => Boolean(c.down && item.path && item.path.startsWith(c.down)),
  });
}

const card = (what, topics = ['un tema (página 1)']) => ({ card: { what, topics }, partial: false, old: false });

function makeContext(t, options = {}) {
  const userData = tempDir(t);
  const logs = [];
  const ctx = createContext({ app: { getPath: () => userData }, log: (text) => logs.push(text), ...options });
  const tabDir = path.join(userData, 'contexto', 't1');
  // Lo que se le cuenta a Claude con su siguiente mensaje (o null) y que siga trabajando después.
  const told = (extra = {}) => { const out = ctx.pendingUpdate('t1', { session: 's1', ...extra }); return out && out.hookSpecificOutput.additionalContext; };
  const works = (extra = {}) => ctx.noticed('t1', { event: 'PreToolUse', sessionId: 's1', toolName: 'Grep', ...extra });
  return { ctx, userData, logs, tabDir, told, works };
}

// Una carpeta con los archivos de texto que se digan → { nombre: elemento del contexto }.
function docs(t, ...names) {
  const dir = tempDir(t);
  return Object.fromEntries(names.map((name) => {
    fs.writeFileSync(path.join(dir, name), name);
    return [name.replace(/\..*$/, ''), { path: path.join(dir, name) }];
  }));
}

test('prepare escribe el resumen y da los permisos de lectura', async (t) => {
  const { ctx } = makeContext(t);
  const dir = tempDir(t);
  const file = path.join(dir, 'notas.txt');
  fs.writeFileSync(file, 'hola');
  fs.mkdirSync(path.join(dir, 'carpeta'));
  fs.writeFileSync(path.join(dir, 'carpeta', 'a.md'), 'a');
  const context = {
    note: 'Usa siempre euros.',
    items: [
      { path: file },
      { path: path.join(dir, 'carpeta') },
      { path: path.join(dir, 'no-existe.pdf') },
      { path: path.join(dir, 'apagado.txt'), enabled: false },
      { url: 'https://example.com/guia', title: 'Guía <b>{"orden"}</b>\nde uso' },
    ],
  };
  const out = await ctx.prepare('t1', 'Proyecto', context, 'Lleva el plan al día.');
  const text = fs.readFileSync(out.promptFile, 'utf8');
  assert.match(text, /^Lleva el plan al día\.\n\n# Contexto del proyecto «Proyecto»/);
  assert.match(text, /Usa siempre euros\./);
  assert.ok(text.includes(RULES));
  assert.ok(text.includes(`${file} — texto\n`));
  assert.match(text, /carpeta con 1 archivo/);
  assert.ok(!text.includes('no-existe.pdf'));
  // El título de una web no es de fiar: en una línea y sin nada que parezca una etiqueta.
  assert.match(text, /https:\/\/example\.com\/guia — «Guía b "orden" \/b de uso»/);
  assert.ok(out.allow.includes('WebFetch(domain:example.com)'));
  // Sus dos documentos y su propia carpeta (textos de Office y cambios grandes).
  assert.equal(out.allow.filter((r) => r.startsWith('Read(')).length, process.platform === 'win32' ? 3 : 0);
});

test('un cambio se cuenta con cada mensaje hasta que Claude sigue trabajando con él', async (t) => {
  const { ctx, told, works } = makeContext(t);
  const empty = await ctx.prepare('t1', 'Proyecto', { note: '', items: [] }, '', { session: 's1' });
  assert.equal(empty.promptFile, null);
  assert.equal(told(), null); // nada ha cambiado
  await ctx.update('t1', 'Proyecto', { note: 'Nueva nota', items: [] });
  const first = ctx.pendingUpdate('t1', { session: 's1' });
  assert.match(first.hookSpecificOutput.additionalContext, /Nueva nota/);
  assert.equal(first.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  // Parado con Esc, o lo que llega no es de Claude trabajando con ese mensaje: se repite.
  for (const event of [{ event: 'UserPromptSubmit' }, { event: 'Notification' }, { event: 'SubagentStop' }, { fromAgent: true }, { sessionId: 'otra' }]) {
    works(event);
    assert.match(told() || '', /Nueva nota/, JSON.stringify(event));
  }
  // La respuesta no llegó a Claude Code (dejó de esperar): se repite, aunque siga trabajando.
  const controller = new AbortController();
  told({ signal: controller.signal });
  controller.abort();
  works();
  assert.match(told(), /Nueva nota/);
  works({ event: 'Stop' });
  assert.equal(told(), null); // ahora sí
  await ctx.update('t1', 'Proyecto', { note: '', items: [] });
  assert.match(told(), /ha quitado el contexto/);
  assert.equal(ctx.pendingUpdate('otra', { session: 's1' }), null); // pestaña desconocida
});

test('solo se cuenta lo que cambia, y lo que se quita', async (t) => {
  const { ctx, told, works } = makeContext(t);
  const { a, b, c } = docs(t, 'a.txt', 'b.txt', 'c.txt');
  await ctx.prepare('t1', 'Proyecto', { note: 'La nota', items: [a, b] }, '', { session: 's1' });
  await ctx.update('t1', 'Proyecto', { note: 'La nota', items: [b, c] });
  const text = told();
  assert.ok(text.includes(`## Añadido o cambiado (sustituye a lo que supieras de cada uno)\n- ${c.path} — texto`));
  assert.ok(text.endsWith(`## Quitado (ya no lo tengas en cuenta)\n- ${a.path}`));
  assert.ok(!text.includes(b.path) && !text.includes('La nota') && !text.includes(RULES)); // eso ya lo sabe
  works();
  await ctx.update('t1', 'Proyecto', { note: '', items: [b, c] });
  assert.match(told(), /ha quitado su nota/);
  // Si arrancó sin documentos, con el primero se le dice también cómo usarlos.
  const other = makeContext(t);
  await other.ctx.prepare('t1', 'Proyecto', { note: '', items: [] }, '', { session: 's1' });
  await other.ctx.update('t1', 'Proyecto', { note: '', items: [a] });
  assert.ok(other.told().includes(RULES));
});

test('si algo cambia entre que se cuenta y que Claude sigue, se cuenta también', async (t) => {
  const { ctx, told, works } = makeContext(t);
  const { a } = docs(t, 'a.txt');
  await ctx.prepare('t1', 'Proyecto', { note: '', items: [] }, '', { session: 's1' });
  await ctx.update('t1', 'Proyecto', { note: 'x', items: [a] });
  assert.ok(told().includes(a.path));
  await ctx.update('t1', 'Proyecto', { note: 'x', items: [] }); // se quita antes de que Claude siga
  works();
  assert.match(told(), /## Quitado[\s\S]*a\.txt/);
  works();
  assert.equal(told(), null);
});

test('parado con Esc a mitad de la respuesta, puede haberlo visto: si después se quita, se le dice', async (t) => {
  const { a, b } = docs(t, 'a.txt', 'b.txt');
  for (const items of [[], [a]]) {
    const { ctx, told, works } = makeContext(t);
    await ctx.prepare('t1', 'Proyecto', { note: '', items }, '', { session: 's1' });
    await ctx.update('t1', 'Proyecto', { note: 'nota', items: [...items, b] });
    assert.ok(told().includes(b.path));
    await ctx.update('t1', 'Proyecto', { note: '', items }); // igual que al arrancar
    assert.match(told() || '', items.length ? /solo vale lo que dicen tus instrucciones\. Lo que el usuario te haya pedido directamente en la conversación sigue valiendo\. No/ : /ha quitado el contexto/);
    works();
    assert.equal(told(), null);
  }
  // Si la respuesta no llegó a salir, no la ha visto.
  const { ctx, told } = makeContext(t);
  await ctx.prepare('t1', 'Proyecto', { note: '', items: [a] }, '', { session: 's1' });
  await ctx.update('t1', 'Proyecto', { note: '', items: [a, b] });
  const controller = new AbortController();
  told({ signal: controller.signal });
  controller.abort();
  await ctx.update('t1', 'Proyecto', { note: '', items: [a] });
  assert.equal(told(), null);
});

test('los cambios que no caben en un aviso van en archivos, y solo valen si Claude los lee enteros', async (t) => {
  const cards = fakeCards();
  const { ctx, told, works, tabDir } = makeContext(t, { cards });
  const items = Object.values(docs(t, ...Array.from({ length: 30 }, (_, i) => `doc${i}.txt`)));
  for (const item of items) cards.set(item, card('Un documento largo', Array.from({ length: 10 }, (_, i) => `${'tema largo '.repeat(8)}(página ${i})`)));
  await ctx.prepare('t1', 'Proyecto', { note: '', items: [] }, '', { session: 's1' });
  const out = await ctx.update('t1', 'Proyecto', { note: '', items });
  const text = told();
  assert.ok(text.length < 1000, `${text.length} caracteres`);
  const filesIn = (from) => [...from.matchAll(/^- (.+)$/gm)].map((m) => m[1]);
  const files = filesIn(text);
  assert.ok(files.length >= 2 && files.every((f) => path.dirname(f) === tabDir), files.join('\n'));
  if (process.platform === 'win32') assert.ok(out.allow.includes(readRule(tabDir, true))); // puede leerlos
  const pieces = files.map((f) => fs.readFileSync(f, 'utf8'));
  // Read devuelve solo el principio de un archivo de más de unos 50 000 caracteres, sin avisar (medido).
  for (const piece of pieces) assert.ok(piece.length <= 20100, `${piece.length} caracteres`);
  assert.ok(pieces.join('').length > HOOK_ROOM);
  // Cada elemento, con su ficha, está entero en alguno.
  for (const item of items) assert.ok(pieces.some((piece) => piece.includes(`- ${item.path} — texto\n  Ficha: {"que_es":"Un documento largo"`)), item.path);
  const read = (input, extra = {}) => works({ event: 'PostToolUse', toolName: 'Read', toolInput: { file: files[0], offset: null, limit: null, ...input }, ...extra });
  works(); // sigue, pero sin leerlos
  works({ event: 'Stop' });
  read({ file: items[0].path }); // otro archivo
  const again = told(); // se repite (y dice que es lo único que vale), siempre con los mismos archivos
  assert.match(again, /Antes de responder/);
  const now = filesIn(again);
  for (const [why, input, extra] of [
    ['no lee nada'], ['todos, desde la línea 5', { offset: 5 }], ['el principio de todos', { limit: 20 }],
    ['aún no los ha leído', {}, { event: 'PreToolUse' }], ['no ha podido', {}, { event: 'PostToolUseFailure' }],
    ['Read ha devuelto solo el principio', {}, { readCut: true }], ['los ha leído un agente', {}, { fromAgent: true }], ['los ha abierto con otra herramienta', {}, { toolName: 'Grep' }],
  ]) {
    if (input) for (const f of now) read({ file: f, ...input }, extra);
    works({ event: 'Stop' });
    assert.equal(told(), again, why);
  }
  assert.deepEqual(fs.readdirSync(tabDir).filter((name) => name.startsWith('cambios')).sort(), [...new Set([...files, ...now])].map((f) => path.basename(f)).sort());
  for (const f of now.slice(1)) read({ file: f.toUpperCase() }); // Windows no distingue mayúsculas
  read({ file: now[1] }); // dos veces el mismo no cuenta como dos
  assert.ok(ctx.pendingUpdate('t1', { session: 's1' })); // le falta uno
  for (const f of now) read({ file: f });
  works({ event: 'Stop' });
  assert.equal(told(), null);
  assert.deepEqual(files.map((f) => fs.readFileSync(f, 'utf8')), pieces); // ninguno ha cambiado
  // Al volver a arrancar ya va todo en las instrucciones, y el archivo sobra.
  const next = await ctx.prepare('t1', 'Proyecto', { note: '', items }, '', { session: 's1' });
  assert.deepEqual(fs.readdirSync(tabDir), [path.basename(next.promptFile)]);
});

test('al resumirse la conversación, se vuelve a contar lo que cambió desde el arranque', async (t) => {
  const { ctx, told, works } = makeContext(t);
  const { a, b } = docs(t, 'a.txt', 'b.txt');
  await ctx.prepare('t1', 'Proyecto', { note: '', items: [a] }, '', { session: 's1' });
  ctx.restarted('t1', { source: 'compact', session: 's1' });
  assert.equal(told({ event: 'SessionStart' }), null); // no ha cambiado nada: lo sabe por sus instrucciones
  await ctx.update('t1', 'Proyecto', { note: '', items: [a, b] });
  assert.ok(told().includes(b.path));
  works();
  assert.equal(told(), null);
  ctx.restarted('t1', { source: 'compact', session: 's1' });
  const again = ctx.pendingUpdate('t1', { event: 'SessionStart', session: 's1' });
  assert.equal(again.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(again.hookSpecificOutput.additionalContext, /solo vale lo que dicen tus instrucciones, con estos cambios[\s\S]*b\.txt/);
  works();
  assert.equal(told(), null);
  // Si lo añadido se quita, el resumen puede decir que sigue ahí aunque sea igual que al arrancar.
  await ctx.update('t1', 'Proyecto', { note: '', items: [a] });
  assert.match(told(), /## Quitado[\s\S]*b\.txt/);
  works();
  ctx.restarted('t1', { source: 'compact', session: 's1' });
  assert.match(told(), /solo vale lo que dicen tus instrucciones\. Lo que el usuario te haya pedido directamente en la conversación sigue valiendo\. No hace falta/);
  works();
  assert.equal(told(), null);
});

test('tras /clear solo se cuenta lo que cambió; en otra conversación, también que lo suyo ya no vale', async (t) => {
  const { ctx, told, works } = makeContext(t);
  const { a, b } = docs(t, 'a.txt', 'b.txt');
  await ctx.prepare('t1', 'Proyecto', { note: '', items: [a] }, '', { session: 's1' });
  await ctx.update('t1', 'Proyecto', { note: '', items: [a, b] });
  told();
  works();
  ctx.restarted('t1', { source: 'clear', session: 's2' });
  const cleared = told({ session: 's2' });
  assert.match(cleared, /han cambiado con la sesión abierta[\s\S]*b\.txt/);
  assert.doesNotMatch(cleared, /solo vale/);
  works(); // un aviso rezagado de la conversación de antes no cuenta
  assert.ok(told({ session: 's2' }));
  works({ sessionId: 's2' });
  assert.equal(told({ session: 's2' }), null);
  // Con /resume no avisa nadie: se nota porque el mensaje llega de otra conversación.
  assert.match(told({ session: 's3' }), /solo vale lo que dicen tus instrucciones, con estos cambios[\s\S]*b\.txt/);
});

test('al retomar una conversación, se le dice que su contexto de antes no vale solo si es otro', async (t) => {
  const store = fakeStore();
  const { a, b } = docs(t, 'a.txt', 'b.txt');
  // Cada arranque es una ejecución de la app: solo queda lo del store.
  const start = async (items, { resumed = true, session = 's1' } = {}) => {
    const run = makeContext(t, { store });
    const { promptFile } = await run.ctx.prepare('t1', 'Proyecto', { note: '', items }, '', { session, resumed });
    return { ...run, promptFile };
  };
  const first = await start([a], { resumed: false });
  assert.equal(first.told(), null); // una conversación nueva no tiene nada de antes
  assert.deepEqual(store.data, {}); // Claude aún no ha trabajado en ella
  first.works();
  assert.deepEqual(Object.keys(store.data.contextSeen), ['s1']);
  const same = await start([a]);
  assert.equal(same.told(), null);
  // Se añade «b» con la sesión abierta y después se reinicia sin él.
  await same.ctx.update('t1', 'Proyecto', { note: '', items: [a, b] });
  same.told();
  same.works();
  const less = await start([a]);
  assert.match(less.told(), /solo vale lo que dicen tus instrucciones\. Lo que el usuario te haya pedido directamente en la conversación sigue valiendo\. No hace falta/);
  const cut = await start([a]); // se le cuenta, pero no le llega
  const controller = new AbortController();
  assert.ok(cut.told({ signal: controller.signal }));
  controller.abort();
  cut.works();
  cut.works();
  const unread = await start([a]); // se cerró sin que lo supiera
  assert.ok(unread.told());
  unread.works();
  assert.equal((await start([a])).told(), null);
  // Sin nada en el contexto: solo se le dice a la conversación que lo tuvo.
  const none = await start([]);
  assert.equal(none.promptFile, null);
  assert.match(none.told(), /ha quitado el contexto/);
  none.works();
  assert.equal((await start([])).told(), null);
  const never = await start([], { session: 's9' });
  assert.equal(never.told({ session: 's9' }), null);
  never.works({ sessionId: 's9' });
  assert.deepEqual(Object.keys(store.data.contextSeen), ['s1']); // ni se apunta
  // De una conversación de antes de apuntarlo no se sabe: con algo en el contexto, se le dice.
  assert.match((await start([a], { session: 's8' })).told({ session: 's8' }), /solo vale lo que dicen tus instrucciones\./);
});

test('si se cerró sin saber si le llegó lo último, al retomarla se le dice qué vale', async (t) => {
  const store = fakeStore();
  const { a, b } = docs(t, 'a.txt', 'b.txt');
  const start = async () => {
    const run = makeContext(t, { store });
    await run.ctx.prepare('t1', 'Proyecto', { note: '', items: [a] }, '', { session: 's1', resumed: true });
    return run;
  };
  const first = await start();
  first.told();
  first.works(); // sabe que tiene «a»
  await first.ctx.update('t1', 'Proyecto', { note: '', items: [a, b] });
  assert.ok(first.told().includes(b.path)); // Esc a mitad, se quita «b» y se cierra
  await first.ctx.update('t1', 'Proyecto', { note: '', items: [a] });
  const again = await start();
  assert.match(again.told() || '', /solo vale lo que dicen tus instrucciones\. Lo que el usuario te haya pedido directamente en la conversación sigue valiendo\. No/);
  again.works();
  assert.equal((await start()).told(), null);
  // Al resumirse se le vuelve a decir y, si sigue trabajando, queda apuntado que lo sabe.
  again.ctx.restarted('t1', { source: 'compact', session: 's1' });
  assert.ok(again.told());
  again.works();
  assert.equal((await start()).told(), null);
});

test('una dirección larguísima tampoco deja un archivo de cambios que Read recorte', async (t) => {
  const { ctx, told, tabDir } = makeContext(t);
  await ctx.prepare('t1', 'Proyecto', { note: '', items: [] }, '', { session: 's1' });
  const url = `https://example.com/?${'x'.repeat(45000)}`;
  await ctx.update('t1', 'Proyecto', { note: '', items: [{ url }] });
  assert.match(told(), /Antes de responder/);
  const files = fs.readdirSync(tabDir).filter((name) => name.startsWith('cambios')).map((name) => fs.readFileSync(path.join(tabDir, name), 'utf8'));
  assert.ok(files.length >= 3 && files.every((text) => text.length <= 20100), files.map((text) => text.length).join(', '));
});

test('de las conversaciones solo se recuerdan las últimas 300', async (t) => {
  const store = fakeStore();
  store.set('contextSeen', Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`vieja${i}`, 'x'])));
  const { ctx, works } = makeContext(t, { store });
  await ctx.prepare('t1', 'Proyecto', { note: 'x', items: [] }, '', { session: 's1' });
  works();
  const seen = Object.keys(store.data.contextSeen);
  assert.equal(seen.length, 300);
  assert.deepEqual([seen[0], seen.at(-1)], ['vieja1', 's1']);
});

test('las instrucciones de un arranque no cambian después, y con el mismo contexto salen iguales', async (t) => {
  const { ctx } = makeContext(t);
  const { a, b } = docs(t, 'a.txt', 'b.txt');
  const first = await ctx.prepare('t1', 'Proyecto', { note: 'x', items: [a] }, 'Siempre');
  const text = fs.readFileSync(first.promptFile, 'utf8');
  await ctx.update('t1', 'Proyecto', { note: 'x', items: [a, b] });
  assert.equal(fs.readFileSync(first.promptFile, 'utf8'), text);
  await ctx.forget('t1');
  assert.equal(fs.existsSync(first.promptFile), false);
  const again = await ctx.prepare('t1', 'Proyecto', { note: 'x', items: [a] }, 'Siempre');
  assert.equal(fs.readFileSync(again.promptFile, 'utf8'), text);
  const other = await ctx.prepare('t1', 'Proyecto', { note: 'x', items: [a, b] }, 'Siempre');
  assert.notEqual(other.promptFile, again.promptFile);
  assert.deepEqual(fs.readdirSync(path.dirname(other.promptFile)), [path.basename(other.promptFile)]);
});

// ── Fichas ───────────────────────────────────────────────────────────

test('Claude recibe la ficha de cada elemento desde el arranque, o por qué no la hay', async (t) => {
  const cards = fakeCards();
  const { ctx } = makeContext(t, { cards });
  const { a, b, c, d, e } = docs(t, 'a.txt', 'b.pdf', 'c.png', 'd.txt', 'e.txt');
  const gone = { path: path.join(path.dirname(a.path), 'desconectado.pdf') };
  const never = { path: path.join(path.dirname(a.path), 'nunca.pdf') };
  const web = { url: 'https://example.com/guia', title: 'Guía' };
  cards.set(a, card('Horarios del hotel', ['desayuno (apartado 2)', 'piscina (apartado 4)']));
  cards.set(b, { ...card('Un contrato'), partial: true });
  cards.set(c, { ...card('Un plano'), old: true });
  cards.set(d, { fail: 'no se ha podido leer' });
  cards.set(gone, card('Las tarifas'));
  cards.set(web, card('Una guía de viajes'));
  const { text, allow } = await ctx.prepare('t1', 'Proyecto', { note: '', items: [a, b, c, d, e, gone, never, web, { ...a, enabled: false, path: `${a.path}x` }] });
  const about = (item) => text.slice(text.indexOf(`- ${item.url || item.path} —`)).split('\n').slice(0, 2).join('\n');
  assert.equal(about(a), `- ${a.path} — texto\n  Ficha: {"que_es":"Horarios del hotel","temas":["desayuno (apartado 2)","piscina (apartado 4)"]}`);
  assert.match(about(b), /\n {2}Ficha \(incompleta: puede tener más cosas\): \{"que_es":"Un contrato"/);
  assert.match(about(c), /\n {2}Ficha \(antigua: ha cambiado después\): \{"que_es":"Un plano"/);
  assert.match(about(d), /\n {2}Sin ficha: no se ha podido leer\.$/);
  assert.match(about(e), /\n {2}Sin ficha todavía\.$/);
  assert.match(about(web), /«Guía»\n {2}Ficha: \{"que_es":"Una guía de viajes"/);
  // Sin conexión con su carpeta: sabe qué es y podrá leerlo cuando vuelva. Lo que nunca ha existido, no sale.
  assert.match(about(gone), /ahora no se puede abrir \(.+\)\n {2}Ficha: \{"que_es":"Las tarifas"/);
  if (process.platform === 'win32') assert.ok(allow.includes(readRule(gone.path, false)) && allow.includes(readRule(gone.path, true)));
  assert.ok(!text.includes('nunca.pdf'));
  assert.deepEqual(cards.wanted.get('t1'), [a, b, c, d, e, gone, never, web]); // lo apagado no se prepara
});

test('con muchos documentos, las fichas se recortan para caber, y se dice que están incompletas', async (t) => {
  const cards = fakeCards();
  const { ctx } = makeContext(t, { cards });
  const items = Object.values(docs(t, ...Array.from({ length: 100 }, (_, i) => `doc${i}.txt`)));
  const topics = Array.from({ length: 12 }, (_, i) => `${i} ${'tema '.repeat(24)}`.slice(0, 130));
  for (const item of items) cards.set(item, card('x'.repeat(220), topics));
  const sizes = async (n) => (await ctx.build('t1', 'Proyecto', { note: '', items: items.slice(0, n) })).text
    .split('\n').filter((line) => line.startsWith('  Ficha')).map((line) => ({ cut: line.includes('incompleta'), ...JSON.parse(line.slice(line.indexOf('{'))) }));
  const few = await sizes(10);
  assert.ok(few.every((one) => !one.cut && one.temas.length === 12));
  const some = await sizes(30);
  assert.ok(some.every((one) => one.cut && one.temas.length >= 6 && one.temas[0] === topics[0]));
  assert.deepEqual(await sizes(31), [...some, some[0]]); // uno más no cambia las de los demás
  const many = await sizes(100);
  assert.equal(many.length, 100);
  assert.ok(many.every((one) => one.cut && one.que_es.length === 220 && one.temas.length >= 1));
  const { text } = await ctx.build('t1', 'Proyecto', { note: '', items });
  assert.ok(text.length < 75000, `${text.length} caracteres`);
});

test('una sesión espera a sus fichas, pero no más de la cuenta ni si se va a cerrar', async (t) => {
  const cards = fakeCards();
  const shown = [];
  const { ctx, logs, tabDir } = makeContext(t, { cards, wait: 1200, showAfter: 900, onWait: (...args) => shown.push(args) });
  const { a, b } = docs(t, 'a.txt', 'b.txt');
  let go;
  const hold = () => { cards.gate = new Promise((resolve) => { go = resolve; }); };
  // Espera a tenerlas, y arranca con lo último que se haya pedido.
  hold();
  let ready = false;
  const first = ctx.prepare('t1', 'Proyecto', { note: '', items: [a] }).then((out) => { ready = true; return out; });
  await pause(20);
  assert.equal(ready, false);
  await ctx.update('t1', 'Otro nombre', { note: '', items: [a, b] }); // no espera a nadie
  cards.set(a, card('La de A'));
  go();
  const text = fs.readFileSync((await first).promptFile, 'utf8');
  assert.match(text, /«Otro nombre»[\s\S]*La de A[\s\S]*b\.txt/);
  assert.equal(ctx.pendingUpdate('t1'), null); // ya lo sabe
  assert.ok(!logs.some((line) => line.includes('sin esperar más')));
  assert.deepEqual(shown, []); // una espera corta no se dice
  // Si tardan, se dice, y arranca sin ellas.
  hold();
  await ctx.prepare('t1', 'Proyecto', { note: '', items: [a] });
  assert.ok(logs.some((line) => line.includes('sin esperar más')));
  assert.deepEqual(shown, [['t1', true], ['t1', false]]);
  // Si se va a cerrar, no hace esperar: ni a mitad ni si aún no había empezado.
  const slow = makeContext(t, { cards, wait: 60000 });
  const late = slow.ctx.prepare('t1', 'Proyecto', { note: '', items: [a] });
  slow.ctx.hurry('t1');
  await late;
  slow.ctx.hurry('t1');
  await slow.ctx.prepare('t1', 'Proyecto', { note: '', items: [a] });
  // Y después de cerrarla vuelve a esperar.
  await slow.ctx.forget('t1');
  ready = false;
  const next = slow.ctx.prepare('t1', 'Proyecto', { note: '', items: [a] }).then((out) => { ready = true; return out; });
  await pause(30);
  assert.equal(ready, false);
  // Cerrada del todo mientras espera: no deja nada, ni en el disco ni apuntado.
  await slow.ctx.forget('t1');
  assert.deepEqual(await next, { promptFile: null, allow: [], text: '' });
  assert.equal(slow.ctx.pendingUpdate('t1'), null);
  assert.equal(fs.existsSync(slow.tabDir), false);
  assert.equal(fs.existsSync(tabDir), true); // la otra sigue con lo suyo
  assert.equal(cards.wanted.has('t1'), false);
  go();
});

test('una ficha que llega con la sesión abierta, o justo mientras arranca, se le cuenta a Claude', async (t) => {
  const cards = fakeCards();
  const { ctx, told, works } = makeContext(t, { cards });
  const { a, b } = docs(t, 'a.txt', 'b.txt');
  // Mientras se escriben las instrucciones de «a» (ya sin ficha) llega la ficha.
  const { writeFile } = fs.promises;
  const mock = t.mock.method(fs.promises, 'writeFile', async (...args) => {
    cards.set(a, card('La de A'));
    ctx.cardChanged(keyOf(a));
    return writeFile.apply(fs.promises, args);
  });
  const { promptFile } = await ctx.prepare('t1', 'Proyecto', { note: '', items: [a, b] }, '', { session: 's1' });
  mock.mock.restore();
  assert.match(fs.readFileSync(promptFile, 'utf8'), /a\.txt — texto\n {2}Sin ficha todavía\./);
  await waitFor(() => told());
  assert.match(told(), /## Añadido o cambiado[^\n]*\n- [^\n]*a\.txt — texto\n {2}Ficha: \{"que_es":"La de A"/);
  assert.ok(!told().includes('b.txt'));
  works();
  assert.equal(told(), null);
  cards.set(b, card('La de B'));
  ctx.cardChanged(keyOf(b));
  await waitFor(() => told());
  assert.match(told(), /La de B/);
  ctx.cardChanged('archivo de otra pestaña'); // no es suya
  await ctx.forget('t1');
  ctx.cardChanged(keyOf(a));
  await pause(300);
  assert.equal(told(), null);
});

test('con los mensajes se mira si han cambiado los documentos: una vez por minuto, sin las carpetas y sin solaparse', async (t) => {
  const cards = fakeCards();
  let time = 1e12;
  const { ctx } = makeContext(t, { cards, now: () => time });
  const { a } = docs(t, 'a.txt');
  const folder = { path: tempDir(t) };
  const web = { url: 'https://example.com/' };
  await ctx.prepare('t1', 'Proyecto', { note: '', items: [a, folder, web] });
  cards.asked = [];
  let go;
  cards.gate = new Promise((resolve) => { go = resolve; });
  ctx.refresh('t1');
  ctx.refresh('t1');
  assert.deepEqual(cards.asked, [[a, web]]);
  time += 61000;
  ctx.refresh('t1'); // la anterior no ha acabado
  assert.equal(cards.asked.length, 1);
  go();
  await pause(5);
  ctx.refresh('t1');
  assert.equal(cards.asked.length, 2);
  time += 59000;
  ctx.refresh('t1');
  ctx.refresh('desconocida');
  assert.equal(cards.asked.length, 2);
});

test('una carpeta de red que no contesta no deja la sesión esperando', async (t) => {
  const cards = fakeCards();
  const { ctx } = makeContext(t, { cards, lookTimeout: 40 });
  const { a, b, c } = docs(t, 'a.txt', 'b.txt', 'c.txt');
  cards.set(b, card('La de B'));
  const asked = [];
  let go = () => {};
  const { stat } = fs.promises;
  t.mock.method(fs.promises, 'stat', async (file, ...rest) => {
    asked.push(file);
    if (file === b.path || file === c.path) await new Promise((resolve) => { const before = go; go = () => { before(); resolve(); }; });
    return stat.call(fs.promises, file, ...rest);
  });
  const { text } = await ctx.prepare('t1', 'Proyecto', { note: '', items: [a, b, c] });
  assert.ok(text.includes(`- ${a.path} — texto\n`));
  // De lo que no contesta no se sabe si existe: sale siempre, tenga ficha o no.
  assert.match(text, /b\.txt — ahora no se puede abrir [^\n]+\n {2}Ficha: \{"que_es":"La de B"/);
  assert.match(text, /c\.txt — ahora no se puede abrir [^\n]+\n {2}Sin ficha todavía/);
  // Si ya se sabe que esa unidad no contesta, ni se le pregunta (cada pregunta ocupa un hilo).
  asked.length = 0;
  cards.down = path.dirname(a.path);
  const again = await ctx.build('t1', 'Proyecto', { note: '', items: [a, b, c] });
  assert.deepEqual(asked.filter((f) => f.startsWith(cards.down)), []);
  assert.match(again.text, /a\.txt — ahora no se puede abrir/);
  go();
});

test('el botón solo mira si cada elemento está y qué es: ni cuenta carpetas ni espera a la red', async (t) => {
  const cards = fakeCards();
  const { ctx } = makeContext(t, { cards, lookTimeout: 40 });
  const [a, b, b2, dir, gone] = ['W:\\a.txt', '\\\\nas\\datos\\b.pdf', '\\\\nas\\otra\\c.pdf', 'W:\\carpeta', 'W:\\no-existe.pdf'].map((file) => ({ path: file }));
  // Sin disco de verdad: las respuestas no dependen de lo rápido que vaya el equipo.
  let go = () => {};
  const asked = [];
  t.mock.method(fs.promises, 'stat', async (file) => {
    asked.push(file);
    if (file === b.path) await new Promise((resolve) => { go = resolve; });
    if (file === gone.path) throw Object.assign(new Error('no existe'), { code: 'ENOENT' });
    return { size: 1, isDirectory: () => file === dir.path };
  });
  const read = t.mock.method(fs.promises, 'readdir', async () => [{ name: 'dentro.txt', isDirectory: () => false }]);
  const infos = await ctx.look([a, b, b2, dir, gone, { url: 'https://example.com/guia' }]);
  assert.deepEqual(infos.map((info) => [info.kind, info.exists, Boolean(info.slow)]), [
    ['texto', true, false], ['archivo', false, true], ['archivo', false, true], ['carpeta', true, false], ['archivo', false, false], ['web', true, false],
  ]);
  assert.equal(read.mock.callCount(), 0);
  assert.equal((await ctx.describe([dir]))[0].files, 1); // el panel sí cuenta lo que hay en las carpetas
  // Mientras el NAS no conteste, solo hay una pregunta suya sin responder (cada una ocupa un hilo).
  assert.deepEqual((await ctx.look([b, b2, a])).map((info) => Boolean(info.slow)), [true, true, false]);
  assert.deepEqual(asked.filter((file) => file.startsWith('\\\\nas')), [b.path]);
  go();
  // A una unidad que se sabe que no contesta, ni se le pregunta.
  asked.length = 0;
  cards.down = 'W:\\';
  assert.equal((await ctx.look([a]))[0].slow, true);
  assert.deepEqual(asked, []);
  assert.deepEqual(await ctx.look('otra cosa'), []);
});

test('los archivos que suelen guardar claves, solo si el usuario lo pide', async (t) => {
  assert.match(RULES, /claves \(\.env, [^)]+\): ábrelos solo si el usuario te lo pide/);
  const cards = fakeCards();
  const env = { path: path.join(tempDir(t), '.env') };
  fs.writeFileSync(env.path, 'x');
  cards.set(env, { fail: 'puede guardar claves' });
  const { text } = await makeContext(t, { cards }).ctx.prepare('t1', 'Proyecto', { note: '', items: [env] });
  assert.match(text, /\n {2}Sin ficha: puede guardar claves\./);
});

// ── Documentos de Office y orden ─────────────────────────────────────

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
  const dir = tempDir(t);
  const [a, b] = ['cliente-A', 'cliente-B'].map((name) => path.join(dir, name, 'informe.docx'));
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

test('los Excel y PowerPoint también se pasan a texto; uno dañado sale sin él', async (t) => {
  const { ctx, logs } = makeContext(t);
  const dir = tempDir(t);
  const [xlsx, pptx, bad] = ['gastos.xlsx', 'charla.pptx', 'roto.xlsx'].map((name) => path.join(dir, name));
  fs.writeFileSync(xlsx, makeZip({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Gastos" sheetId="1" r:id="r1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="7"><c r="D7"><v>1234</v></c></row></sheetData></worksheet>',
  }));
  fs.writeFileSync(pptx, makeZip({
    'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/></Relationships>',
    'ppt/slides/slide1.xml': '<p:sld><a:p><a:r><a:t>Bienvenida</a:t></a:r></a:p></p:sld>',
  }));
  fs.writeFileSync(bad, 'esto no es un Excel');
  const { text } = await ctx.prepare('t1', 'Proyecto', { note: '', items: [xlsx, pptx, bad].map((p) => ({ path: p })) });
  const textOf = (what) => fs.readFileSync(new RegExp(`— ${what}; su texto está en (.+)$`, 'm').exec(text)[1], 'utf8');
  assert.match(textOf('libro de Excel'), /«Gastos»\nD7: 1234/);
  assert.match(textOf('presentación de PowerPoint'), /Diapositiva 1\nBienvenida/);
  assert.ok(text.includes(`- ${bad} — libro de Excel\n`));
  assert.ok(logs.some((line) => line.includes('roto.xlsx')));
});

test('un Word que no se acaba de leer (en una carpeta de red) no deja la sesión esperando', async (t) => {
  const { ctx, tabDir } = makeContext(t, { textTimeout: 40 });
  const file = path.join(tempDir(t), 'lento.docx');
  fs.writeFileSync(file, word('Por fin'));
  const { readFile } = fs.promises;
  let go;
  const mock = t.mock.method(fs.promises, 'readFile', async (target, ...rest) => {
    if (target === file) await new Promise((resolve) => { go = resolve; });
    return readFile.call(fs.promises, target, ...rest);
  });
  const { text } = await ctx.prepare('t1', 'Proyecto', { note: '', items: [{ path: file }] });
  assert.ok(text.includes(`- ${file} — documento de Word\n`));
  go();
  mock.mock.restore();
  // La lectura que se quedó a medias termina por detrás; con ella hecha, la próxima vez sale a la primera.
  const texts = () => (fs.existsSync(tabDir) ? fs.readdirSync(tabDir).filter((name) => name.startsWith('lento.docx')) : []);
  await waitFor(() => texts().some((name) => fs.readFileSync(path.join(tabDir, name), 'utf8').includes('Por fin')));
  const after = await ctx.update('t1', 'Proyecto', { note: '', items: [{ path: file }] });
  assert.match(fs.readFileSync(/su texto está en (.+)$/m.exec(after.text)[1], 'utf8'), /Por fin/);
});

test('lo que se pide para una pestaña se hace en orden: manda lo último, aunque lo anterior tarde más', async (t) => {
  const { ctx } = makeContext(t);
  const dir = tempDir(t);
  const [a, b] = ['uno.docx', 'dos.docx'].map((name) => path.join(dir, name));
  fs.writeFileSync(a, word('Texto uno'));
  fs.writeFileSync(b, word('Texto dos'));
  const slow = path.join(dir, 'lento.txt'); // un documento que tarda en contestar (una carpeta de red)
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
  ctx.update('t1', 'Proyecto', { note: 'la de antes', items: [{ path: a }, { path: slow }] });
  const second = ctx.update('t1', 'Proyecto', { note: 'la de ahora', items: [{ path: b }] });
  const third = ctx.update('t1', 'Proyecto', { note: 'lenta', items: [{ path: slow }] });
  const last = ctx.update('t1', 'Proyecto', { note: 'la última', items: [{ path: b }] });
  assert.ok((await ctx.prepare('t2', 'Otro', { note: 'x', items: [] })).promptFile); // otra pestaña no espera
  await pause(20);
  waits = false;
  if (go) go();
  await Promise.all([second, third]);
  const { text, allow } = await last;
  assert.ok(allow.length > 0);
  assert.match(text, /la última[\s\S]*dos\.docx/);
  assert.doesNotMatch(text, /la de antes|uno\.docx|lento/);
  const told = ctx.pendingUpdate('t1').hookSpecificOutput.additionalContext;
  assert.match(told, /la última[\s\S]*dos\.docx[\s\S]*## Quitado[\s\S]*uno\.docx/);
  // Está el texto de «dos», que Claude va a leer, y ya no el de «uno».
  assert.match(fs.readFileSync(/dos\.docx — documento de Word; su texto está en (.+)$/m.exec(told)[1], 'utf8'), /Texto dos/);
  assert.deepEqual(fs.readdirSync(path.dirname(promptFile)).filter((name) => /^(uno|dos)/.test(name)).map((name) => name.slice(0, 3)), ['dos']);
  // Una pestaña que se cierra mientras se prepara no deja nada apuntado ni en el disco.
  waits = true;
  go = null;
  const late = ctx.prepare('t3', 'Tres', { note: 'y', items: [{ path: slow }] });
  await waitFor(() => go);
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
    await pause(15);
    assert.ok(fs.existsSync(again.promptFile), `intento ${i}: han desaparecido las instrucciones`);
    assert.match(fs.readFileSync(again.promptFile, 'utf8'), new RegExp(`nota nueva ${i}`));
  }
});

// Instrucciones para todos los proyectos (rueda › Instrucciones para Claude).
test('las instrucciones para todos los proyectos van después de las del proyecto, que mandan si chocan', async (t) => {
  let general = 'Explica cada paso con palabras sencillas.';
  const { ctx, tabDir } = makeContext(t, { generalText: () => general });
  // Sin nada del proyecto: solo las generales, sin la cabecera del proyecto.
  const alone = await ctx.prepare('t1', 'Facturación', { note: '', items: [] });
  const text = fs.readFileSync(alone.promptFile, 'utf8');
  assert.match(text, /^# Instrucciones del usuario para todos sus proyectos\n[^\n]*mandan las del proyecto\.\n\nExplica cada paso/);
  assert.doesNotMatch(text, /Contexto del proyecto/);
  assert.ok(alone.promptFile.startsWith(tabDir));
  // Con las del proyecto: primero las suyas (con el aviso de que mandan) y después las generales, que
  // dicen dónde están las del proyecto.
  const both = await ctx.build('t2', 'Facturación', { note: 'Usa euros.', items: [] });
  assert.ok(both.text.startsWith('# Contexto del proyecto «Facturación»'));
  assert.match(both.text, /## Instrucciones del usuario para este proyecto\nSi chocan con sus instrucciones para todos los proyectos, mandan estas\.\n\nUsa euros\.\n\n# Instrucciones del usuario para todos sus proyectos\n[^\n]*las de este proyecto \(más arriba\), mandan las del proyecto\.\n\nExplica cada paso/);
  general = '';
  const onlyProject = await ctx.build('t4', 'Facturación', { note: 'Usa euros.', items: [] });
  assert.match(onlyProject.text, /## Instrucciones del usuario para este proyecto\nUsa euros\./); // sin generales, sin el aviso
  // Vacías: ni rastro.
  general = '';
  const none = await ctx.build('t3', 'Otro', { note: '', items: [] });
  assert.equal(none.text, '');
});

test('si cambian con la sesión abierta, Claude se entera con el siguiente mensaje de cada pestaña', async (t) => {
  let general = 'Regla uno.';
  const { ctx, told, works } = makeContext(t, { generalText: () => general });
  await ctx.prepare('t1', 'Proyecto', { note: 'Nota del proyecto.', items: [] }, '', { session: 's1' });
  assert.equal(told(), null);
  general = 'Regla dos.';
  const changed = told();
  assert.match(changed, /## Instrucciones del usuario para todos sus proyectos \(sustituyen a las anteriores\)[\s\S]*mandan las del proyecto[\s\S]*Regla dos\./);
  assert.doesNotMatch(changed, /Nota del proyecto/); // lo del proyecto no ha cambiado
  works();
  assert.equal(told(), null);
  // Si las quita: se le dice que ya no valen; lo del proyecto sigue.
  general = '';
  assert.match(told(), /ha quitado sus instrucciones para todos los proyectos/);
  works();
  // Sin nada de nada: todo fuera.
  await ctx.update('t1', 'Proyecto', { note: '', items: [] });
  assert.match(told(), /ha quitado el contexto del proyecto y sus instrucciones/);
});

test('sin generales al empezar, al añadirlas se repiten las del proyecto con el aviso de que mandan', async (t) => {
  let general = '';
  const { ctx, told } = makeContext(t, { generalText: () => general });
  await ctx.prepare('t1', 'Proyecto', { note: 'Nota del proyecto.', items: [] }, '', { session: 's1' });
  general = 'Regla uno.';
  const text = told();
  assert.match(text, /## Instrucciones del usuario para este proyecto \(siguen igual\)\nSi chocan con sus instrucciones para todos los proyectos, mandan estas\.\n\nNota del proyecto\.\n\n## Instrucciones del usuario para todos sus proyectos \(sustituyen a las anteriores\)\n[^\n]*\(más arriba\)[\s\S]*Regla uno\./);
  assert.doesNotMatch(text, /pide permiso/); // ningún documento ha cambiado
});

test('al retomar una conversación, las generales cuentan solo si le llegaron por la conversación', async (t) => {
  const store = fakeStore();
  let general = 'Regla uno.';
  const start = async (resumed = true) => {
    const run = makeContext(t, { store, generalText: () => general });
    await run.ctx.prepare('t1', 'Proyecto', { note: 'Nota.', items: [] }, '', { session: 's1', resumed });
    return run;
  };
  const first = await start(false);
  first.works(); // Claude ha trabajado con las de entonces (en las instrucciones del arranque)
  const mark = store.data.contextSeen.s1;
  assert.ok(!mark.includes('|g:')); // la misma huella que antes de la 0.44
  // Otras generales al retomarla: van en las instrucciones nuevas del arranque, no hay nada que decir.
  general = 'Regla dos.';
  assert.equal((await start()).told(), null);
  // Una conversación sin huella y sin contexto del proyecto: tampoco.
  const bare = makeContext(t, { store: fakeStore(), generalText: () => general });
  await bare.ctx.prepare('t1', 'Proyecto', { note: '', items: [] }, '', { session: 's9', resumed: true });
  assert.equal(bare.told({ session: 's9' }), null);
  // Si le llegaron con la sesión abierta, quedan en la conversación: al retomarla con otras, se le dice.
  const live = await start();
  general = 'Regla tres.';
  assert.match(live.told(), /Regla tres\./);
  live.works();
  assert.ok(store.data.contextSeen.s1.includes('|g:'));
  assert.equal((await start()).told(), null); // con las mismas, nada
  general = 'Regla cuatro.';
  assert.match((await start()).told(), /solo vale lo que dicen tus instrucciones/);
});

test('lo dicho en la conversación se recuerda aunque al retomarla coincida con lo del arranque', async (t) => {
  const store = fakeStore();
  let general = 'Regla uno.';
  const start = async (resumed = true) => {
    const run = makeContext(t, { store, generalText: () => general });
    await run.ctx.prepare('t1', 'Proyecto', { note: 'Nota.', items: [] }, '', { session: 's1', resumed });
    return run;
  };
  const first = await start(false);
  general = 'Regla dos.';
  assert.match(first.told(), /Regla dos/);
  first.works();
  // Se retoma con las mismas: nada que decir, pero siguen escritas en la conversación.
  const again = await start();
  assert.equal(again.told(), null);
  again.works();
  assert.ok(store.data.contextSeen.s1.includes('|g:'));
  // Las quita con la pestaña cerrada: al retomarla, se le dice qué vale.
  general = '';
  const cleared = await start();
  assert.match(cleared.told(), /solo vale lo que dicen tus instrucciones/);
  cleared.works();
  // Tras ese aviso, lo dicho antes en la conversación ya no cuenta: con otras, nada que decir.
  assert.ok(!store.data.contextSeen.s1.includes('|g:'));
  general = 'Regla tres.';
  assert.equal((await start()).told(), null);
});

test('tras /clear, lo dicho en la conversación de antes no cuenta', async (t) => {
  const store = fakeStore();
  let general = 'Regla uno.';
  const { ctx, told, works } = makeContext(t, { store, generalText: () => general });
  await ctx.prepare('t1', 'Proyecto', { note: 'Nota.', items: [] }, '', { session: 's1' });
  general = 'Regla dos.';
  told();
  works();
  assert.ok(store.data.contextSeen.s1.includes('|g:'));
  ctx.restarted('t1', { source: 'clear', session: 's2' });
  const after = told({ session: 's2' });
  assert.match(after, /Regla dos/); // en la conversación nueva aún no están: se le cuentan
  works({ sessionId: 's2' });
  assert.ok(store.data.contextSeen.s2.includes('|g:'));
});
