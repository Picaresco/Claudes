// Los modelos que hay ahora (src/main/models.js): en cada arranque se pregunta a Claude Code y a Codex
// cuáles ofrecen, se elige con cuál trabaja ClaudHome y se avisa de lo que cambia.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { claudeFamilies, codexCatalog, pickCodex, fitEffort, exchange, probeClaude, probeCodex, createModels, CLAUDE_FIXED, CODEX_FIXED, CODEX_EFFORT } = require('../src/main/models');

// Lo que contesta Claude Code a «initialize» (la forma, de la 2.1.337; los modelos, los de la 2.1.354, recortado a lo que se lee).
const CLAUDE = [
  { value: 'default', resolvedModel: 'claude-opus-5-6', displayName: 'Default (recommended)', description: 'Opus 5.6 · Best for everyday, complex tasks' },
  { value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus 5.6' },
  { value: 'fable', resolvedModel: 'claude-fable-5-2', displayName: 'Fable 5.2' },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5-6', displayName: 'Sonnet 5.6' },
  { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku 5.5' },
  { value: 'claude-fable-5-1', resolvedModel: 'claude-fable-5-1', displayName: 'Fable 5.1' },
  { value: 'claude-opus-4-8', resolvedModel: 'claude-opus-4-8', displayName: 'Opus 4.8' },
];
// Lo que contesta `codex app-server` a model/list (Codex 0.172.0, recortado).
const CODEX = [
  { id: 'gpt-6.2-sol', model: 'gpt-6.2-sol', displayName: 'GPT-6.2-Sol', hidden: false, isDefault: true, upgrade: null },
  { id: 'gpt-6.2-astra', model: 'gpt-6.2-astra', displayName: 'GPT-6.2-Astra', hidden: false, isDefault: false, upgrade: null },
  { id: 'gpt-6.1-terra', model: 'gpt-6.1-terra', displayName: 'GPT-6.1 Terra', hidden: false, isDefault: false, upgrade: null },
  { id: 'gpt-6-astra', model: 'gpt-6-astra', displayName: 'GPT-6-Astra', hidden: false, isDefault: false, upgrade: null },
  { id: 'gpt-5.6-sol', model: 'gpt-5.6-sol', displayName: 'GPT-5.6-Sol', hidden: true, isDefault: false, upgrade: 'gpt-6.2-sol' },
];
const withModel = (list, ...more) => [...list, ...more.map((m) => ({ model: m.id, displayName: m.name || m.id, hidden: Boolean(m.hidden), isDefault: Boolean(m.isDefault), upgrade: m.upgrade || null }))];

test('de Claude Code se cogen las familias (opus, sonnet…), sin «default» ni los modelos antiguos', () => {
  assert.deepEqual(claudeFamilies(CLAUDE), [
    { alias: 'opus', id: 'claude-opus-5-6', name: 'Opus 5.6' },
    { alias: 'fable', id: 'claude-fable-5-2', name: 'Fable 5.2' },
    { alias: 'sonnet', id: 'claude-sonnet-5-6', name: 'Sonnet 5.6' },
    { alias: 'haiku', id: 'claude-haiku-5-5', name: 'Haiku 5.5' },
  ]);
  // Lo que ya está leído vuelve a pasar igual (así se comprueba también lo guardado).
  assert.deepEqual(claudeFamilies(claudeFamilies(CLAUDE)), claudeFamilies(CLAUDE));
});

test('una respuesta de Claude Code rota, vacía o con mala intención no se usa', () => {
  for (const bad of [null, undefined, 'opus', {}, [], [null, 3, 'x'], [{ value: 'claude-opus-5-6', resolvedModel: 'claude-opus-5-6' }]]) assert.equal(claudeFamilies(bad), null);
  const list = claudeFamilies([
    { value: 'opus', resolvedModel: 'claude-opus-6 --dangerously-skip-permissions', displayName: 'Opus 6' }, // no es un id
    { value: 'sonnet', resolvedModel: '-p', displayName: 'Sonnet' }, // parecería una opción
    { value: 'haiku', resolvedModel: 'claude-haiku-6', displayName: `Haiku\u0000 6\n${'x'.repeat(200)}` },
    { value: 'OPUS"', resolvedModel: 'claude-opus-6', displayName: 'x' }, // la familia tampoco vale
    { value: 'haiku', resolvedModel: 'claude-haiku-7', displayName: 'repetida' },
    { value: 'fable', resolvedModel: 'claude-fable-6' }, // sin nombre: su id
  ]);
  assert.deepEqual(list.map((m) => [m.alias, m.id]), [['haiku', 'claude-haiku-6'], ['fable', 'claude-fable-6']]);
  assert.equal(list[0].name.length, 40);
  assert.doesNotMatch(list[0].name, /[\u0000-\u001f]/);
  assert.equal(list[1].name, 'claude-fable-6');
  // Nunca más de una docena, por mucho que mande.
  const many = Array.from({ length: 300 }, (_x, n) => ({ value: `fam${n}`, resolvedModel: `claude-fam-${n}`, displayName: `F${n}` }));
  assert.equal(claudeFamilies(many).length, 12);
});

test('de Codex se lee igual lo que da su servidor y lo que da «debug models»', () => {
  const server = codexCatalog(CODEX);
  assert.deepEqual(server[0], { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', hidden: false, isDefault: true, upgrade: null });
  assert.deepEqual(server[4], { id: 'gpt-5.6-sol', name: 'GPT-5.6-Sol', hidden: true, isDefault: false, upgrade: 'gpt-6.2-sol' });
  const debug = codexCatalog([
    { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list', upgrade: null },
    { slug: 'gpt-5.6-sol', display_name: 'GPT-5.6-Sol', visibility: 'hide', upgrade: { model: 'gpt-6.2-sol' } },
  ]);
  assert.deepEqual(debug, [
    { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', hidden: false, isDefault: false, upgrade: null },
    { id: 'gpt-5.6-sol', name: 'GPT-5.6-Sol', hidden: true, isDefault: false, upgrade: 'gpt-6.2-sol' },
  ]);
  assert.deepEqual(codexCatalog(server), server);
  // Un nombre que rompería `-c model="…"` no entra; sin nada que valga, nada.
  assert.deepEqual(codexCatalog([{ model: 'gpt-7"\nsandbox_mode="danger-full-access' }, { model: 'gpt-7-astra' }]).map((m) => m.id), ['gpt-7-astra']);
  for (const bad of [null, {}, [], [{ model: '' }], [{ model: '--x' }]]) assert.equal(codexCatalog(bad), null);
});

test('Codex: sin modelos nuevos se sigue con el de siempre; con uno más nuevo de la misma familia, con ese', () => {
  const now = codexCatalog(CODEX);
  assert.equal(pickCodex(now, 'gpt-6.2-astra'), 'gpt-6.2-astra');
  assert.equal(pickCodex(now, 'gpt-6.2-sol'), 'gpt-6.2-sol');
  const next = codexCatalog(withModel(CODEX, { id: 'gpt-6.3-astra' }, { id: 'gpt-6.10-sol' }, { id: 'gpt-6.9-sol' }));
  assert.equal(pickCodex(next, 'gpt-6.2-astra'), 'gpt-6.3-astra');
  assert.equal(pickCodex(next, 'gpt-6.2-sol'), 'gpt-6.10-sol'); // 6.10 va después de 6.9
  assert.equal(pickCodex(codexCatalog(withModel(CODEX, { id: 'gpt-7-astra' })), 'gpt-6.2-astra'), 'gpt-7-astra');
  // Uno más nuevo que aún no se ofrece (oculto) no se usa; el de otra familia, tampoco.
  assert.equal(pickCodex(codexCatalog(withModel(CODEX, { id: 'gpt-7-astra', hidden: true }, { id: 'gpt-7-terra' })), 'gpt-6.2-astra'), 'gpt-6.2-astra');
});

test('Codex: si el de siempre ya no está, el que OpenAI recomienda en su lugar o lo mejor que quede', () => {
  // Retirado y con sustituto recomendado, aunque cambie de nombre.
  const renamed = codexCatalog([
    { model: 'gpt-6.2-astra', hidden: true, upgrade: 'gpt-7-nova' },
    { model: 'gpt-7-nova', isDefault: false }, { model: 'gpt-7.1-nova' }, { model: 'gpt-7-sol', isDefault: true },
  ]);
  assert.equal(pickCodex(renamed, 'gpt-6.2-astra'), 'gpt-7.1-nova'); // el recomendado y, de su familia, el último
  // Una cuenta que solo tiene uno más antiguo de la familia.
  assert.equal(pickCodex(codexCatalog([{ model: 'gpt-6-astra' }, { model: 'gpt-6.2-sol', isDefault: true }]), 'gpt-6.2-astra'), 'gpt-6-astra');
  // Sin nadie de la familia: el predeterminado de Codex; sin predeterminado, el primero que ofrezca.
  assert.equal(pickCodex(codexCatalog([{ model: 'gpt-8-luna' }, { model: 'gpt-8-terra', isDefault: true }]), 'gpt-6.2-astra'), 'gpt-8-terra');
  assert.equal(pickCodex(codexCatalog([{ model: 'gpt-8-luna', hidden: true }, { model: 'otro-modelo' }]), 'gpt-6.2-astra'), 'otro-modelo');
  // Sin catálogo o con todo oculto, el de siempre. Una recomendación que da vueltas no cuelga nada.
  assert.equal(pickCodex(null, 'gpt-6.2-astra'), 'gpt-6.2-astra');
  assert.equal(pickCodex(codexCatalog([{ model: 'gpt-9-x', hidden: true }]), 'gpt-6.2-astra'), 'gpt-6.2-astra');
  assert.equal(pickCodex(codexCatalog([{ model: 'gpt-1-a', upgrade: 'gpt-1-b' }, { model: 'gpt-1-b', upgrade: 'gpt-1-a' }]), 'gpt-1-a'), 'gpt-1-b');
});

// ── Lo que se guarda y lo que se avisa ──────────────────────────────
function setup({ saved, claude = CLAUDE, codex = CODEX } = {}) {
  const data = saved === undefined ? {} : { models: saved };
  const s = { data, claude, codex, profile: 'principal', login: null, remapped: false, sent: [], logs: [], asked: { claude: 0, codex: 0 }, clock: Date.UTC(2026, 11, 7) };
  s.store = { get: (k, d) => (k in data ? JSON.parse(JSON.stringify(data[k])) : d), set: (k, v) => { data[k] = JSON.parse(JSON.stringify(v)); } };
  s.make = () => createModels({
    store: s.store, profile: () => s.profile, now: () => s.clock, codexLogin: () => s.login, remapped: () => s.remapped,
    askClaude: async () => { s.asked.claude += 1; if (s.claude instanceof Error) throw s.claude; return typeof s.claude === 'function' ? s.claude() : s.claude; },
    askCodex: async () => { s.asked.codex += 1; if (s.codex instanceof Error) throw s.codex; return s.codex; },
    send: (channel, payload) => s.sent.push([channel, payload]), log: (x) => s.logs.push(x),
  });
  s.models = s.make();
  return s;
}

test('sin haber preguntado nunca, ClaudHome trabaja con los modelos de siempre', () => {
  const s = setup();
  assert.equal(s.models.codexModel('review'), 'gpt-6.2-astra');
  assert.equal(s.models.codexModel('map'), 'gpt-6.2-sol');
  assert.deepEqual(s.models.claude().map((m) => m.alias), ['opus', 'sonnet', 'haiku', 'fable']);
  assert.deepEqual(s.models.snapshot().news, []);
  assert.equal(s.models.snapshot().claudeKnown, false); // la lista es la de siempre, no la que da Claude Code
  assert.equal(s.asked.claude + s.asked.codex, 0); // crear el módulo no lanza nada
});

test('al arrancar se pregunta a los dos; si todo sigue igual, no se avisa de nada', async () => {
  const s = setup();
  const snap = await s.models.refresh();
  assert.deepEqual(s.asked, { claude: 1, codex: 1 });
  assert.deepEqual(snap.news, []);
  assert.equal(snap.claudeKnown, true);
  assert.deepEqual(snap.claude.map((m) => m.alias), ['opus', 'sonnet', 'haiku', 'fable']); // en el orden de siempre
  assert.deepEqual(snap.codex, { review: { id: 'gpt-6.2-astra', name: 'GPT-6.2-Astra' }, map: { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol' }, security: { id: 'gpt-6.2-astra', name: 'GPT-6.2-Astra' } }); // y el de seguridad (escudo)
  assert.equal(s.data.models.codex.list.length, 5); // queda guardado para el arranque siguiente
  assert.match(s.logs.join('\n'), /modelos: .*Opus 5\.6.*gpt-6\.2-astra/);
});

test('un modelo nuevo de cada casa: se usa, se guarda y se avisa una sola vez', async () => {
  const s = setup();
  await s.models.refresh();
  s.claude = [...CLAUDE.filter((m) => m.value !== 'opus'), { value: 'opus', resolvedModel: 'claude-opus-6', displayName: 'Opus 6' }, { value: 'nova', resolvedModel: 'claude-nova-1', displayName: 'Nova 1' }];
  s.codex = withModel(CODEX, { id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' });
  s.sent.length = 0;
  const snap = await s.models.refresh();
  assert.equal(s.models.codexModel('review'), 'gpt-6.3-astra');
  assert.equal(s.models.codexSecurity(), 'gpt-6.2-astra'); // lo de seguridad sigue con 6.2 mientras Codex lo ofrezca
  assert.equal(s.models.codexModel('map'), 'gpt-6.2-sol');
  assert.deepEqual(snap.claude.map((m) => `${m.alias}=${m.id}`), ['opus=claude-opus-6', 'sonnet=claude-sonnet-5-6', 'haiku=claude-haiku-5-5', 'fable=claude-fable-5-2', 'nova=claude-nova-1']);
  assert.deepEqual(snap.news, ['Opus 6 (antes Opus 5.6)', 'Nova 1 (nuevo)', 'GPT-6.3-Astra en Codex, para revisar y asesorar (antes GPT-6.2-Astra)']);
  assert.deepEqual(s.sent.map(([channel]) => channel), ['models:update']);
  assert.deepEqual(s.sent[0][1].news, snap.news);
  // Otro arranque con lo mismo: lo que no se ha visto sigue pendiente, pero no se repite.
  const again = setup({ saved: s.data.models, claude: s.claude, codex: s.codex });
  assert.equal(again.models.codexModel('review'), 'gpt-6.3-astra'); // antes de preguntar, lo guardado
  assert.deepEqual((await again.models.refresh()).news, snap.news);
  again.models.seen();
  assert.deepEqual(again.models.snapshot().news, []);
  assert.deepEqual(again.data.models.news, []);
  assert.deepEqual((await again.models.refresh()).news, []);
});

test('si una de las dos no contesta, se queda con lo que ya sabía de ella', async () => {
  const s = setup();
  s.codex = withModel(CODEX, { id: 'gpt-6.3-sol', name: 'GPT-6.3-Sol' });
  await s.models.refresh();
  assert.equal(s.models.codexModel('map'), 'gpt-6.3-sol');
  s.codex = new Error('sin red');
  s.claude = null;
  const snap = await s.models.refresh();
  assert.equal(s.models.codexModel('map'), 'gpt-6.3-sol');
  assert.equal(snap.claude.length, 4);
  assert.match(s.logs.join('\n'), /Codex no ha dicho/);
  assert.match(s.logs.join('\n'), /Claude Code no ha dicho/);
  // Una respuesta que no vale tampoco borra nada.
  s.codex = [{ model: '"' }];
  await s.models.refresh();
  assert.equal(s.models.codexModel('map'), 'gpt-6.3-sol');
});

test('cada cuenta de Claude tiene su lista, y una respuesta que llega tarde no se le apunta a otra', async () => {
  const s = setup();
  await s.models.refresh();
  s.profile = 'trabajo';
  assert.deepEqual(s.models.claude().map((m) => m.alias), ['opus', 'sonnet', 'haiku', 'fable']); // aún sin preguntar: los de siempre
  let release;
  s.claude = () => new Promise((resolve) => { release = () => resolve([{ value: 'sonnet', resolvedModel: 'claude-sonnet-5-6', displayName: 'Sonnet 5.6' }]); });
  const pending = s.models.refresh({ codex: false });
  await new Promise((resolve) => { setImmediate(resolve); });
  s.profile = 'principal'; // se cambia de cuenta mientras contestaba
  release();
  const snap = await pending;
  assert.deepEqual(s.asked, { claude: 2, codex: 1 }); // a Codex no se le vuelve a preguntar por un cambio de cuenta
  assert.equal(snap.claude.length, 4); // la principal sigue con los suyos
  assert.deepEqual(snap.news, []); // y no se avisa de lo de la otra
  s.profile = 'trabajo';
  assert.deepEqual(s.models.claude().map((m) => m.alias), ['sonnet']);
});

test('lo guardado se comprueba al leerlo: si está roto o manipulado, no se usa', () => {
  for (const saved of ['x', 7, [], { claude: 'no', codex: { list: [{ model: '"; rm' }] }, news: 'x' }, { claude: [{ profile: '../x', at: 1, list: CLAUDE }], codex: null, news: [3, {}] }]) {
    const s = setup({ saved });
    assert.equal(s.models.codexModel('review'), 'gpt-6.2-astra');
    assert.deepEqual(s.models.claude().map((m) => m.id), CLAUDE_FIXED.map((m) => m.id));
    assert.deepEqual(s.models.snapshot().news, []);
  }
  const s = setup({ saved: { claude: [{ profile: 'principal', at: 5, list: [{ alias: 'opus', id: 'claude-opus-6', name: 'Opus 6' }, { alias: 'x', id: 'no vale' }] }], codex: { at: 5, list: [{ id: 'gpt-7-astra', name: 'GPT-7-Astra' }, { id: 'malo"' }] }, news: ['uno', 'x'.repeat(500)] } });
  assert.deepEqual(s.models.claude().map((m) => m.id), ['claude-opus-6']);
  assert.equal(s.models.codexModel('review'), 'gpt-7-astra');
  assert.equal(s.models.snapshot().news[1].length, 160);
});

test('dos comprobaciones seguidas van una detrás de otra, y un fallo propio no deja nada colgado', async () => {
  const s = setup();
  const [a, b] = await Promise.all([s.models.refresh(), s.models.refresh()]);
  assert.deepEqual(s.asked, { claude: 2, codex: 2 });
  assert.deepEqual(a.codex, b.codex);
  s.store.set = () => { throw new Error('disco lleno'); };
  s.codex = withModel(CODEX, { id: 'gpt-6.3-astra' });
  await s.models.refresh(); // no lanza
  assert.equal(s.models.codexModel('review'), 'gpt-6.3-astra'); // y en esta sesión ya se usa
  assert.match(s.logs.join('\n'), /disco lleno/);
});

// ── Las preguntas de verdad, contra programas de mentira ────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-modelos-'));
test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* en uso */ } });
function program(name, body) {
  const file = path.join(tmp, `${name}.js`);
  fs.writeFileSync(file, `const rl = require('readline').createInterface({ input: process.stdin });\nconst say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');\n${body}\n`);
  return file;
}
const node = (file, args = []) => ({ file: process.execPath, args: [file, ...args] });

test('la pregunta a Claude Code: solo vale la respuesta a lo que se ha preguntado', async () => {
  const good = program('claude-ok', `rl.on('line', (l) => { const m = JSON.parse(l);
    say({ type: 'system', subtype: 'init' });
    say({ type: 'control_response', response: { subtype: 'success', request_id: 'otra', response: { models: [{ value: 'mal' }] } } });
    process.stdout.write('ruido que no es JSON\\n');
    say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { models: ${JSON.stringify(CLAUDE)}, account: { email: 'x@y.z' } } } });
  });`);
  const asked = [];
  const run = (o) => { asked.push(o); return exchange({ ...o, ...node(good) }); };
  const list = await probeClaude({ exe: 'claude', env: process.env, cwd: path.join(tmp, 'vacia'), run });
  assert.deepEqual(claudeFamilies(list).map((m) => m.alias), ['opus', 'fable', 'sonnet', 'haiku']);
  // Sin nada del usuario: ni sus ajustes, ni sus servidores, ni herramientas, ni guarda la sesión.
  const args = asked[0].args.join(' ');
  for (const flag of ['-p', '--input-format stream-json', '--strict-mcp-config', '--no-session-persistence', '--setting-sources', '--tools']) assert.ok(args.includes(flag), flag);
  assert.ok(fs.existsSync(path.join(tmp, 'vacia'))); // se lanza desde una carpeta propia
  const refused = program('claude-no', `rl.on('line', (l) => { say({ type: 'control_response', response: { subtype: 'error', request_id: JSON.parse(l).request_id, error: 'no' } }); });`);
  assert.equal(await probeClaude({ exe: 'claude', env: process.env, cwd: tmp, run: (o) => exchange({ ...o, ...node(refused) }) }), null);
  assert.equal(await probeClaude({ exe: null, env: process.env, cwd: tmp }), null); // sin Claude Code, ni se intenta
});

test('un programa que no contesta, que se cierra o que no para de escribir no deja la app esperando', async () => {
  const base = { env: process.env, cwd: tmp, start: (write) => write({ hola: 1 }), onLine: (m) => (m.fin ? m : undefined) };
  const mute = program('mudo', 'setInterval(() => {}, 1000);');
  const t0 = Date.now();
  assert.equal(await exchange({ ...base, ...node(mute), timeout: 400 }), null);
  assert.ok(Date.now() - t0 < 5000);
  const dies = program('se-cierra', 'process.exit(3);');
  assert.equal(await exchange({ ...base, ...node(dies), timeout: 5000 }), null);
  const flood = program('inunda', "const big = 'x'.repeat(64 * 1024); setInterval(() => say({ big }), 1);");
  assert.equal(await exchange({ ...base, ...node(flood), timeout: 8000, maxBytes: 300 * 1024 }), null);
  assert.equal(await exchange({ ...base, file: path.join(tmp, 'no-existe.exe'), args: [], timeout: 2000 }), null);
  const fine = program('bien', "rl.on('line', () => say({ fin: true, n: 2 }));");
  assert.deepEqual(await exchange({ ...base, ...node(fine), timeout: 5000 }), { fin: true, n: 2 });
});

test('la pregunta a Codex: su servidor, página a página; si falla, «debug models»', async () => {
  const server = program('codex-ok', `rl.on('line', (l) => { const m = JSON.parse(l);
    if (m.method === 'initialize') { say({ id: m.id, result: { userAgent: 'x' } }); say({ method: 'remoteControl/status/changed', params: {} }); }
    if (m.method === 'model/list') {
      const all = ${JSON.stringify(CODEX)};
      const from = Number(m.params.cursor || 0);
      say({ id: m.id, result: { data: all.slice(from, from + 2), nextCursor: from + 2 < all.length ? String(from + 2) : null } });
    }
  });`);
  const launcher = (file) => ({ command: process.execPath, prefix: [file], shell: false });
  const seen = [];
  const list = await probeCodex({ exe: server, launcher, env: process.env, cwd: tmp, run: (o) => { seen.push(o.args.join(' ')); return exchange(o); } });
  assert.deepEqual(codexCatalog(list).map((m) => m.id), CODEX.map((m) => m.model));
  assert.match(seen[0], /app-server -c model_provider="openai"$/); // el mismo proveedor que las consultas de verdad
  // El servidor falla: se pregunta de la otra forma.
  const old = program('codex-viejo', `if (process.argv.includes('debug')) { process.stdout.write(JSON.stringify({ models: [{ slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list' }] })); process.exit(0); }
    rl.on('line', (l) => { const m = JSON.parse(l); say({ id: m.id, error: { code: -32601, message: 'no' } }); });`);
  assert.deepEqual(codexCatalog(await probeCodex({ exe: old, launcher, env: process.env, cwd: tmp })).map((m) => m.id), ['gpt-6.2-sol']);
  const broken = program('codex-roto', "if (process.argv.includes('debug')) { process.stdout.write('no es JSON'); process.exit(0); } process.exit(1);");
  assert.equal(await probeCodex({ exe: broken, launcher, env: process.env, cwd: tmp }), null);
  assert.equal(await probeCodex({ exe: null, launcher, env: process.env, cwd: tmp }), null);
});

test('la pregunta a Codex pasa por el cerrojo: espera si se está actualizando y lo que lanza queda contado', async () => {
  const { createGate } = require('../src/main/codex-gate');
  const launcher = (file) => ({ command: process.execPath, prefix: [file], shell: false });
  const old = program('codex-viejo-cerrojo', `if (process.argv.includes('debug')) { process.stdout.write(JSON.stringify({ models: [{ slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list' }] })); process.exit(0); }
    rl.on('line', (l) => { const m = JSON.parse(l); say({ id: m.id, error: { code: -32601, message: 'no' } }); });`);
  const gate = createGate();
  const tracked = [];
  const counting = { ...gate, track: (child) => { tracked.push(child.pid); return gate.track(child); } };
  // Con un cambio de versión en marcha, no se lanza nada hasta que acaba.
  let release;
  const changing = gate.exclusive(() => new Promise((resolve) => { release = resolve; }));
  const asking = probeCodex({ exe: old, launcher, env: process.env, cwd: tmp, gate: counting });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(tracked, []);
  release();
  await changing;
  assert.deepEqual(codexCatalog(await asking).map((m) => m.id), ['gpt-6.2-sol']);
  assert.equal(tracked.length, 2); // las dos preguntas (a su servidor y «debug models»), contadas
  for (let i = 0; i < 100 && gate.busy(); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(gate.busy(), 0); // y descontadas al cerrarse
});

test('los modelos de siempre son los mismos en todos los sitios donde están escritos', async () => {
  assert.equal(CODEX_FIXED.review, require('../src/main/review').MODEL);
  assert.equal(CODEX_FIXED.map, require('../src/main/workflow').CODEX_MODEL);
  const { MODELS } = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'constants.js')).href);
  assert.deepEqual(MODELS.map(({ alias, id, name }) => ({ alias, id, name })), CLAUDE_FIXED);
});

// ── En la ventana: la tarjeta de la pestaña ─────────────────────────
const families = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'families.js')).href);

test('la tarjeta enseña las familias de ahora, y una pestaña con el modelo de ahora pasa a seguir a su familia', async () => {
  const f = await families();
  assert.deepEqual(f.modelList().map((m) => m.alias), ['opus', 'sonnet', 'haiku', 'fable']); // las de siempre
  assert.equal(f.modelName('claude-opus-5-6'), 'Opus 5.6'); // la de reserva: Opus 5.6 desde el 2026-12-22
  assert.equal(f.modelKey('claude-opus-5-6'), 'opus');
  // Llega lo que dice Claude Code: Opus 6 y una familia nueva.
  f.setModelList([{ alias: 'opus', id: 'claude-opus-6', name: 'Opus 6' }, { alias: 'sonnet', id: 'claude-sonnet-5-6', name: 'Sonnet 5.6' }, { alias: 'nova', id: 'claude-nova-1', name: 'Nova 1' }]);
  assert.deepEqual(f.modelList().map((m) => m.name), ['Opus 6', 'Sonnet 5.6', 'Nova 1']);
  assert.match(f.modelList()[0].desc, /más capaz/); // la explicación, en español, por familia
  assert.equal(f.modelList()[2].desc, 'Otro modelo disponible en tu plan');
  assert.equal(f.modelName('opus'), 'Opus 6');
  assert.equal(f.modelKey('claude-opus-6'), 'opus'); // lo que dice la sesión (su id) se reconoce como la familia
  assert.equal(f.modelKey('claude-opus-5-6'), 'claude-opus-5-6'); // el anterior ya es «uno antiguo»
  assert.equal(f.modelName('claude-opus-5-6'), 'claude-opus-5-6');
  assert.equal(f.modelKey(null), null);
  const tabs = [{ model: 'claude-opus-6' }, { model: 'claude-sonnet-5-6' }, { model: 'claude-opus-5-6' }, { model: null }, { model: 'nova' }];
  assert.equal(f.followFamilies(tabs), 2);
  assert.deepEqual(tabs.map((tab) => tab.model), ['opus', 'sonnet', 'claude-opus-5-6', null, 'nova']); // el antiguo, elegido a propósito, no se toca
  assert.equal(f.followFamilies(tabs), 0);
  // Una lista vacía o rota no borra la que hay.
  for (const bad of [null, [], [{ alias: 'x' }], 'opus']) f.setModelList(bad);
  assert.equal(f.modelList().length, 3);
});

// ── Lo que encontró Codex al revisar ────────────────────────────────
test('Codex: la recomendación se sigue también a través de un modelo que ya no se ofrece', () => {
  const list = codexCatalog([
    { model: 'gpt-6.2-astra', hidden: true, upgrade: 'gpt-7-nova' },
    { model: 'gpt-7-nova', hidden: true, upgrade: 'gpt-8-vega' }, // el intermedio también se ha retirado
    { model: 'gpt-8-vega' }, { model: 'gpt-8-sol', isDefault: true },
  ]);
  assert.equal(pickCodex(list, 'gpt-6.2-astra'), 'gpt-8-vega'); // y no el predeterminado
  // La cadena acaba en uno oculto, pero de su familia hay otro a la vista.
  const tail = codexCatalog([{ model: 'gpt-6.2-astra', hidden: true, upgrade: 'gpt-7-nova' }, { model: 'gpt-7-nova', hidden: true }, { model: 'gpt-7.2-nova' }, { model: 'gpt-8-sol', isDefault: true }]);
  assert.equal(pickCodex(tail, 'gpt-6.2-astra'), 'gpt-7.2-nova');
  // La cadena pasa por uno que se ofrece y acaba en uno oculto sin familia a la vista: el que se ofrece.
  const mid = codexCatalog([{ model: 'gpt-6.2-astra', upgrade: 'gpt-7-nova' }, { model: 'gpt-7-nova', hidden: true }, { model: 'gpt-8-sol', isDefault: true }]);
  assert.equal(pickCodex(mid, 'gpt-6.2-astra'), 'gpt-6.2-astra');
});

test('Codex: el esfuerzo que se pide es uno que el modelo elegido admite', () => {
  const list = codexCatalog([
    { model: 'gpt-7-astra', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }] },
    { slug: 'gpt-7-luna', supported_reasoning_levels: [{ effort: 'high' }, { effort: 'max' }, { effort: 'con espacios' }, 7] },
    { model: 'gpt-7-sol' },
  ]);
  assert.deepEqual(list.map((m) => m.efforts || null), [['low', 'medium', 'high'], ['high', 'max'], null]);
  assert.deepEqual(codexCatalog(list), list); // y se conserva al guardarlo y leerlo
  assert.equal(fitEffort(list, 'gpt-7-astra', 'medium'), 'medium');
  assert.equal(fitEffort(list, 'gpt-7-astra', 'xhigh'), 'high'); // el más cercano por debajo
  assert.equal(fitEffort(list, 'gpt-7-luna', 'low'), 'high'); // sin nada por debajo, el más bajo que tenga
  assert.equal(fitEffort(list, 'gpt-7-luna', 'xhigh'), 'high');
  assert.equal(fitEffort(list, 'gpt-7-sol', 'xhigh'), 'xhigh'); // no dice cuáles admite: el que se quería
  assert.equal(fitEffort(list, 'otro', 'xhigh'), 'xhigh');
  assert.equal(fitEffort(null, 'gpt-7-astra', 'xhigh'), 'xhigh');
  const s = setup({ codex: [{ model: 'gpt-6.2-astra', supportedReasoningEfforts: ['low', 'high'] }] });
  assert.equal(s.models.codexEffort('gpt-6.2-astra', 'xhigh'), 'xhigh'); // antes de preguntar no se sabe
  return s.models.refresh().then(() => { assert.equal(s.models.codexEffort('gpt-6.2-astra', 'xhigh'), 'high'); });
});

test('al cambiar de cuenta de Claude, la ventana pasa a lo de esa cuenta aunque Claude Code no conteste', async () => {
  const s = setup();
  await s.models.refresh();
  s.profile = 'trabajo';
  s.claude = [{ value: 'sonnet', resolvedModel: 'claude-sonnet-5-6', displayName: 'Sonnet 5.6' }];
  await s.models.refresh({ codex: false });
  s.profile = 'principal';
  await s.models.refresh({ codex: false });
  // De vuelta a «trabajo», y esta vez Claude Code no contesta.
  s.profile = 'trabajo';
  s.claude = null;
  s.sent.length = 0;
  assert.deepEqual(s.models.publish().claude.map((m) => m.alias), ['sonnet']); // al momento, lo que ya se sabía de ella
  await s.models.refresh({ codex: false });
  assert.deepEqual(s.sent.map(([channel, snap]) => [channel, snap.claude.length]), [['models:update', 1], ['models:update', 1]]);
});

test('el catálogo de Codex de otra cuenta de ChatGPT no se usa: se vuelve a preguntar', async () => {
  const s = setup({ codex: withModel(CODEX, { id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }) });
  s.login = 111;
  await s.models.refresh();
  assert.equal(s.models.codexModel('review'), 'gpt-6.3-astra');
  assert.equal(s.data.models.codex.login, 111);
  // Se entra en Codex con otra cuenta, que no tiene ese modelo.
  s.login = 222;
  s.codex = CODEX;
  const asked = s.asked.codex;
  assert.equal(s.models.codexModel('review'), 'gpt-6.2-astra'); // de momento, el de siempre
  assert.equal(s.models.codexModel('review'), 'gpt-6.2-astra');
  await new Promise((resolve) => { setTimeout(resolve, 30); });
  assert.equal(s.asked.codex, asked + 1); // una sola pregunta, aunque se haya consultado dos veces
  assert.equal(s.asked.claude, 1); // y solo a Codex
  assert.equal(s.data.models.codex.login, 222);
  assert.equal(s.models.codexModel('review'), 'gpt-6.2-astra');
  // Si la pregunta falla, lo de la otra cuenta sigue sin usarse (también tras reiniciar).
  s.login = 333;
  s.codex = new Error('sin red');
  s.models.codexModel('review');
  await new Promise((resolve) => { setTimeout(resolve, 30); });
  s.data.models.codex.list.push({ id: 'gpt-9-astra', name: 'GPT-9-Astra' });
  const again = setup({ saved: s.data.models });
  again.login = 333;
  assert.equal(again.models.codexModel('review'), 'gpt-6.2-astra');
  again.login = 222;
  assert.equal(again.models.codexModel('review'), 'gpt-9-astra'); // el de su propia cuenta, sí
});

test('si el usuario ha cambiado a qué modelo lleva cada familia, las pestañas no se pasan a la familia', async () => {
  const s = setup();
  await s.models.refresh();
  assert.equal(s.models.snapshot().claudeKnown, true);
  s.remapped = true; // p. ej. ANTHROPIC_DEFAULT_OPUS_MODEL en sus ajustes: la pregunta se hace sin ellos
  assert.equal(s.models.snapshot().claudeKnown, false);
  s.remapped = () => { throw new Error('ajustes ilegibles'); };
  const careful = createModels({ store: s.store, askClaude: async () => CLAUDE, askCodex: async () => CODEX, remapped: () => { throw new Error('ajustes ilegibles'); } });
  assert.equal(careful.snapshot().claudeKnown, false); // ante la duda, no se toca nada
});

test('con un catálogo de modelos propio en Codex no se pregunta, y un respaldo colgado se corta', async () => {
  const launcher = (file) => ({ command: process.execPath, prefix: [file], shell: false });
  let ran = 0;
  assert.equal(await probeCodex({ exe: 'codex', launcher, env: process.env, cwd: tmp, custom: () => true, run: async () => { ran += 1; return [{ model: 'x' }]; } }), null);
  assert.equal(ran, 0);
  const hangs = program('codex-colgado', "if (process.argv.includes('debug')) { process.stdout.write('{'); setInterval(() => {}, 1000); } else process.exit(1);");
  const t0 = Date.now();
  assert.equal(await probeCodex({ exe: hangs, launcher, env: process.env, cwd: tmp, timeout: 500 }), null);
  assert.ok(Date.now() - t0 < 5000);
});

test('con la tarjeta abierta, un cambio de la lista de modelos avisa a quien la pinta', async () => {
  const f = await families();
  let calls = 0;
  f.onModelList(() => { calls += 1; });
  const list = [{ alias: 'opus', id: 'claude-opus-7', name: 'Opus 7' }, { alias: 'haiku', id: 'claude-haiku-7', name: 'Haiku 7' }];
  f.setModelList(list);
  assert.equal(calls, 1);
  f.setModelList(list.map((m) => ({ ...m }))); // lo mismo otra vez: nada que repintar
  f.setModelList(null);
  assert.equal(calls, 1);
  f.setModelList([list[0]]);
  assert.equal(calls, 2);
});

test('debajo de «Codex» va su modelo, en corto: el activo o el que está usando', async () => {
  const f = await families();
  const picks = { review: { id: 'gpt-6.2-astra', name: 'GPT-6.2-Astra' }, map: { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol' } };
  assert.equal(f.codexLine(null), null); // aún no se sabe: no se enseña nada
  assert.equal(f.codexLine({}), null);
  assert.deepEqual(f.codexLine(picks), { text: '6.2-Astra', full: 'GPT-6.2-Astra', off: false }); // en reposo, el del asesor
  assert.equal(f.codexLine(picks, [{ kind: 'advise' }]).text, '6.2-Astra');
  assert.equal(f.codexLine(picks, [{ kind: 'map' }]).text, '6.2-Sol'); // dibujando el mapa, el suyo
  // Lo de seguridad (la revisión del código y la segunda opinión de seguridad) va con su propio modelo.
  const withSecurity = { ...picks, review: { id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }, security: { id: 'gpt-6.2-astra', name: 'GPT-6.2-Astra' } };
  assert.equal(f.codexLine(withSecurity).text, '6.3-Astra'); // en reposo, el del asesor
  assert.equal(f.codexLine(withSecurity, [{ kind: 'advise', icon: 'security' }]).text, '6.2-Astra');
  assert.equal(f.codexLine(withSecurity, [{ kind: 'advise', icon: 'review' }]).text, '6.2-Astra');
  assert.equal(f.codexLine(withSecurity, [{ kind: 'advise', icon: 'opinion' }]).text, '6.3-Astra');
  assert.equal(f.codexLine(picks, [{ kind: 'map' }, { kind: 'advise' }]).text, '6.2-Astra'); // las dos cosas: lo que espera Claude
  assert.deepEqual(f.codexLine(picks, [{ kind: 'draw' }]), { text: '6.2-Astra', full: 'GPT-6.2-Astra', off: true }); // una imagen: ese modelo no es cosa de ClaudHome
  assert.equal(f.codexLine(picks, [{ kind: 'draw' }, { kind: 'map' }]).off, false);
  assert.equal(f.shortModel('GPT-6.1 Terra'), '6.1 Terra');
  assert.equal(f.shortModel('gpt-7-nova'), '7-nova');
  assert.equal(f.shortModel('Codex Auto Review'), 'Codex Auto Review'); // sin «GPT-» delante, tal cual
  assert.equal(f.codexLine({ review: { id: 'gpt-7-astra' }, map: null }, [{ kind: 'map' }]).text, '7-astra'); // sin nombre, el id; sin el del mapa, el del asesor
});

test('cuando Codex se actualiza solo, se dice con palabras sencillas (y solo con versiones de verdad)', async () => {
  const f = await families();
  assert.equal(f.codexNoticeText({ kind: 'updated', from: '0.172.0', to: '0.177.1' }), 'Codex se ha actualizado solo a la versión 0.177.1 (antes tenías la 0.172.0).');
  assert.match(f.codexNoticeText({ kind: 'broken', from: '0.172.0', to: '0.177.1' }), /No se ha podido actualizar Codex a la versión 0\.177\.1 y ha quedado sin instalar\. .*npm install -g @openai\/codex/);
  for (const bad of [null, undefined, {}, 'x', { kind: 'updated', from: '0.172.0' }, { kind: 'updated', from: '<img src=x>', to: '0.177.1' }, { kind: 'otra', from: '0.172.0', to: '0.177.1' }]) assert.equal(f.codexNoticeText(bad), '');
  assert.equal(f.codexVersion({ version: '0.177.1' }), '0.177.1');
  for (const bad of [null, {}, { version: null }, { version: '0.178.0-alpha.3 <b>' }, { version: 7 }]) assert.equal(f.codexVersion(bad), '');
});

test('el aviso de los modelos nuevos no tapa al de «Codex se ha actualizado», que llega justo antes', async () => {
  const f = await families();
  const updated = 'Codex se ha actualizado solo a la versión 0.177.1 (antes tenías la 0.172.0).';
  assert.equal(f.modelsNoticeText(['GPT-6.3-Astra en Codex, para revisar y asesorar (antes GPT-6.2-Astra)'], 1000), 'Modelos actualizados: GPT-6.3-Astra en Codex, para revisar y asesorar (antes GPT-6.2-Astra). ClaudHome ya trabaja con ellos.');
  f.noteCodexNotice(updated, 1000);
  // Solo hay un sitio donde decir las cosas: el segundo aviso lleva delante el primero.
  assert.equal(f.modelsNoticeText(['GPT-6.3-Astra en Codex (antes GPT-6.2-Astra)', 'Opus 6 (nuevo)'], 1700),
    `${updated} Modelos actualizados: GPT-6.3-Astra en Codex (antes GPT-6.2-Astra); Opus 6 (nuevo). ClaudHome ya trabaja con ellos.`);
  // Pasado un rato ya se ha leído: no se repite.
  assert.doesNotMatch(f.modelsNoticeText(['Opus 6 (nuevo)'], 1000 + 20000), /Codex se ha actualizado/);
  assert.equal(f.modelsNoticeText([], 1700), ''); // sin novedades, nada que decir
});

test('de cada modelo de Codex se sabe si entiende audio, y para audio y vídeo se elige uno que lo entienda', () => {
  const { mediaModel } = require('../src/main/models');
  const list = codexCatalog([
    { model: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra', hidden: false, inputModalities: ['text', 'image', 'audio'] },
    { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list', input_modalities: ['text', 'image'] },
    { model: 'gpt-6.2-astra', displayName: 'GPT-6.2-Astra', hidden: false, inputModalities: ['text', 'image', 'audio', 'raro<script>'] },
    { model: 'gpt-oculto', hidden: true, inputModalities: ['text', 'audio'] },
  ]);
  assert.deepEqual(list[0].modalities, ['text', 'image', 'audio']);
  assert.deepEqual(list[1].modalities, ['text', 'image']);
  assert.deepEqual(list[2].modalities, ['text', 'image', 'audio']); // lo que no es un tipo conocido, fuera
  assert.deepEqual(codexCatalog(list), list); // lo guardado vuelve igual
  assert.equal(mediaModel(list, 'gpt-6.3-astra'), 'gpt-6.3-astra'); // el de revisar, si lo entiende
  assert.equal(mediaModel(list, 'gpt-6.2-sol'), 'gpt-6.3-astra'); // si no, el primero que se ofrezca y lo entienda
  assert.equal(mediaModel(list.filter((m) => m.id === 'gpt-6.2-sol'), 'gpt-6.2-sol'), null); // ninguno: no se puede
  assert.equal(mediaModel(null, 'gpt-6.2-astra'), null); // sin catálogo no se sabe
});

test('con la lista de verdad del Codex 0.177.1: el más capaz para revisar, el rápido para el mapa y razonamiento medio', () => {
  // Lo que contesta «codex debug models» en la 0.177.1 (2026-12-12), recortado a lo que se lee.
  const levels = (...names) => names.map((effort) => ({ effort }));
  const all = levels('low', 'medium', 'high', 'xhigh', 'max', 'ultra');
  const list = codexCatalog([
    { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', visibility: 'list', upgrade: null, supported_reasoning_levels: [...all, { effort: 'persistent' }] },
    { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list', upgrade: null, supported_reasoning_levels: all },
    { slug: 'gpt-6.2-astra', display_name: 'GPT-6.2-Astra', visibility: 'list', upgrade: null, supported_reasoning_levels: all },
    { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide', upgrade: null, supported_reasoning_levels: all.slice(0, 5) },
    { slug: 'gpt-6.1-terra', display_name: 'GPT-6.1 Terra', visibility: 'list', upgrade: null, supported_reasoning_levels: all },
    { slug: 'gpt-6.1-sol', display_name: 'GPT-6.1-Sol', visibility: 'list', upgrade: null, supported_reasoning_levels: all },
    { slug: 'gpt-6-astra', display_name: 'GPT-6-Astra', visibility: 'list', upgrade: null, supported_reasoning_levels: all },
    { slug: 'gpt-5.6-sol', display_name: 'GPT-5.6-Sol', visibility: 'hide', upgrade: { model: 'gpt-6.2-sol' }, supported_reasoning_levels: all },
  ]);
  assert.equal(pickCodex(list, CODEX_FIXED.review), 'gpt-6.3-astra');
  assert.equal(pickCodex(list, CODEX_FIXED.map), 'gpt-6.2-sol');
  assert.equal(CODEX_EFFORT, 'medium');
  assert.equal(fitEffort(list, 'gpt-6.3-astra', CODEX_EFFORT), 'medium');
  assert.equal(fitEffort(list, 'gpt-6.2-sol', CODEX_EFFORT), 'medium');
  // Un esfuerzo que ClaudHome no conoce («persistent») no estorba.
  assert.deepEqual(list[0].efforts, ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
});
