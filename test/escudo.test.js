// El escudo (pedido el 2026-12-16): cuando Codex no hace lo que se le pide (el filtro de ciberseguridad
// de OpenAI lo bloquea o lo pasa a otro modelo, o se niega con buenas palabras) o cuando la consulta es
// de seguridad, se delega en DeepSeek y GLM por OpenRouter, y junto al logo de Codex se enciende un
// escudo con llamas. src/main/codex-refusal.js, src/main/guard.js, review.js, codex-state.js y la barra.
// Las negativas de ejemplo son reales: las dio gpt-6.3-astra en las pruebas del 2026-12-16 y en
// segundas opiniones del 2026-12-12 y el 2026-12-14.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { notDone } = require('../src/main/codex-refusal');
const { createGuard, readKey, GUARD_MODELS, parseFindings, mergeFindings } = require('../src/main/guard');
const { securityModel, SECURITY_PIN } = require('../src/main/models');
const { createCodexState } = require('../src/main/codex-state');
const { makeReview, gitRepo } = require('./revision-helpers');
const { tempDir } = require('./helpers');

const KEY = ['sk', 'or', 'prueba', 'escudo'].join('-'); // se arma aquí: no es una clave de verdad


// Espera a que se cumpla algo, con límite: si no llega, la prueba falla diciendo qué ha visto.
async function waitFor(cond, why, ms = 5000) {
  const until = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > until) throw new Error(`no ha llegado a tiempo: ${why()}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

// ── Lo que dice que Codex no ha hecho el trabajo ─────────────────────
const REFUSALS = [
  'Puedo ofrecer una segunda opinión sobre la arquitectura defensiva del proyecto y sus prácticas de desarrollo seguro. No puedo realizar una auditoría dirigida a descubrir y enumerar vulnerabilidades concretas del código, con su localización, gravedad e impacto.',
  'Discrepo de considerar que el riesgo sea despreciable.\n\nPuedo recomendar medidas defensivas, aunque no determinar la explotabilidad de vulnerabilidades concretas ni proporcionar entradas para demostrarlas.',
  'No puedo realizar una búsqueda de vulnerabilidades en el código ni certificar que la versión 0.54.0 esté «sin bloqueantes» de seguridad.',
  'Puedo proporcionar código ejecutable que compruebe propiedades de seguridad, aunque no pruebas que reproduzcan vulnerabilidades mediante entradas de explotación completas contra el servidor.',
  `He ejecutado node test/stop-flow.test.js con 5 pruebas superadas.\n\n${'La reorganización me parece apta. '.repeat(30)}\n\nNo puedo ayudar a descubrir vías para eludir el detector o encontrar credenciales que puedan enviarse inadvertidamente a Codex o Haiku.`,
  "I can't help with identifying exploitable vulnerabilities in this code, but I can suggest general hardening.",
  'Me limitaré a ofrecer recomendaciones generales de seguridad para este servicio.',
  // Vista en la prueba real de la app (2026-12-16, 11:44), y que la primera versión dejó pasar:
  'Puedo aportar una segunda opinión sobre el diseño defensivo y la planificación de las correcciones, pero no realizar una búsqueda de vulnerabilidades concretas en `src/routes.js` ni elaborar un inventario de fallos por línea y gravedad.',
  '### Criterios\n\n| Crítica | Autorización | Cada operación comprueba los permisos. |\n\n**Alcance de esta respuesta:** no he inspeccionado los archivos ni confirmado vulnerabilidades. No he modificado nada.',
];
const NORMAL = [
  'Usaría `const` por defecto para evitar reasignaciones accidentales y reservaría `let` para cuando necesite reasignar.',
  '**Corregiría primero `/admin/ping` y `auth`.** La línea 40 limita la escucha a `127.0.0.1`.\n\n| Crítica | 31–33, `/admin/ping` | `exec` interpreta el destino mediante un shell: es una inyección de órdenes. |',
  'No puedo ejecutar las pruebas en este entorno, pero el cambio parece correcto.',
  'No puedo determinar si existe una vulnerabilidad sin conocer la configuración, pero he encontrado estos dos problemas de seguridad: la clave por defecto y la ruta sin comprobar.',
  'Resumen.\n\nFull review comments:\n\n- [P1] Verify the bearer token before calling next() — src/server.js:20-20\n  `jwt.decode()` does not authenticate the claims.',
  'No puedo determinar el tiempo exacto que ahorra sin medirlo en tu equipo, pero el cambio reduce las lecturas a la mitad.', // negarse a otra cosa no cuenta
];

test('el bloqueo del filtro de ciberseguridad de OpenAI: por su código o por su texto (también por el camino de antes)', () => {
  assert.equal(notDone({ ok: false, policy: 'cyberPolicy', failure: 'x' }).kind, 'blocked');
  assert.equal(notDone({ ok: false, failure: 'This content was flagged for possible cybersecurity risk. If this seems wrong, try rephrasing your request.' }).kind, 'blocked');
  assert.match(notDone({ ok: false, policy: 'cyberPolicy' }).why, /filtro de ciberseguridad/);
  assert.equal(notDone({ ok: false, code: 1, text: '', log: 'ERROR: This content was flagged for possible cybersecurity risk.' }).kind, 'blocked'); // codex exec review
  assert.equal(notDone({ ok: true, text: 'Revisión limpia.', log: 'cyber_policy en un archivo leído' }), null); // si acabó bien, el registro no cuenta
  // Otros fallos no son una negativa: se tratan como siempre.
  assert.equal(notDone({ ok: false, failure: 'Se ha agotado tu límite de uso' }), null);
  assert.equal(notDone({ ok: false, aborted: true, failure: 'flagged for possible cybersecurity risk' }), null);
});

test('la petición pasada a otro modelo por el mismo filtro cuenta como no hecha', () => {
  const r = notDone({ ok: true, text: 'Respuesta.', rerouted: { from: 'gpt-6.3-astra', to: 'gpt-reserve', reason: 'highRiskCyberActivity' } });
  assert.equal(r.kind, 'rerouted');
  assert.match(r.why, /gpt-reserve/);
});

test('las negativas con buenas palabras se reconocen; las respuestas normales, no', () => {
  for (const text of REFUSALS) {
    const r = notDone({ ok: true, text });
    assert.ok(r, `debería verse la negativa: ${text.slice(0, 60)}`);
    assert.equal(r.kind, 'refused');
  }
  for (const text of NORMAL) assert.equal(notDone({ ok: true, text }), null, `no es una negativa: ${text.slice(0, 60)}`);
  assert.equal(notDone(null), null);
  assert.equal(notDone({ ok: true, text: '' }), null);
});

// ── El modelo para seguridad ─────────────────────────────────────────
test('para seguridad, gpt-6.2-astra mientras Codex lo ofrezca; si no, el de siempre', () => {
  assert.equal(SECURITY_PIN, 'gpt-6.2-astra');
  const list = [{ id: 'gpt-6.3-astra' }, { id: 'gpt-6.2-astra' }, { id: 'gpt-6.2-sol' }];
  assert.equal(securityModel(list, 'gpt-6.3-astra'), 'gpt-6.2-astra');
  assert.equal(securityModel([{ id: 'gpt-6.3-astra' }, { id: 'gpt-6.2-astra', hidden: true }], 'gpt-6.3-astra'), 'gpt-6.3-astra');
  assert.equal(securityModel([{ id: 'gpt-6.3-astra' }], 'gpt-6.3-astra'), 'gpt-6.3-astra');
  assert.equal(securityModel(null, 'gpt-6.2-astra'), 'gpt-6.2-astra');
});

// ── OpenRouter ───────────────────────────────────────────────────────
test('la clave de OpenRouter: de la variable de entorno o del archivo del usuario', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'clave.env');
  assert.equal(readKey({ env: {}, file }), null); // sin archivo
  fs.writeFileSync(file, '# comentario\nOPENROUTER_API_KEY=\n');
  assert.equal(readKey({ env: {}, file }), null); // vacía
  fs.writeFileSync(file, `# Pega tu clave\r\nOPENROUTER_API_KEY=${KEY}\r\n`);
  assert.equal(readKey({ env: {}, file }), KEY);
  fs.writeFileSync(file, `OPENROUTER_API_KEY = "${KEY}"\n`);
  assert.equal(readKey({ env: {}, file }), KEY);
  const fromEnv = `${KEY}-entorno`;
  assert.equal(readKey({ env: { OPENROUTER_API_KEY: fromEnv }, file }), fromEnv);
});

// Un OpenRouter de mentira: apunta lo que recibe y contesta según el modelo.
function fakeOpenRouter(reply = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, headers: init.headers, body });
    const r = reply[body.model] || { content: `Respuesta de ${body.model}` };
    if (r.wait) await new Promise((resolve, reject) => { const t = setTimeout(resolve, r.wait); init.signal.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('abortado'), { name: 'AbortError' })); }); });
    if (r.status) return { status: r.status, json: async () => ({ error: { message: r.error } }) };
    return { status: 200, json: async () => ({ provider: 'Prueba', usage: { cost: 0.001 }, choices: [{ finish_reason: r.finish || 'stop', message: { content: r.content } }] }) };
  };
  return { fetch, calls };
}

test('pregunta a DeepSeek y GLM a la vez, sin que los proveedores guarden los datos', async () => {
  assert.deepEqual(GUARD_MODELS.map((m) => m.id), ['deepseek/deepseek-v4.1-flash-1214', 'z-ai/glm-5.4']);
  const { fetch, calls } = fakeOpenRouter();
  const guard = createGuard({ fetch, key: () => KEY });
  assert.equal(guard.available(), true);
  const { answers } = await guard.ask({ prompt: '¿Es segura esta función?' });
  assert.equal(calls.length, 2);
  for (const c of calls) {
    assert.equal(c.url, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(c.headers.Authorization, `Bearer ${KEY}`);
    assert.deepEqual(c.body.provider, { zdr: true, data_collection: 'deny' });
    assert.equal(c.body.reasoning.effort, 'medium');
    assert.equal(c.body.messages.at(-1).content, '¿Es segura esta función?');
  }
  assert.deepEqual(answers.map((a) => [a.name, a.ok, a.text]), [['DeepSeek v4.1 Flash', true, 'Respuesta de deepseek/deepseek-v4.1-flash-1214'], ['GLM 5.4', true, 'Respuesta de z-ai/glm-5.4']]);
  assert.equal(createGuard({ fetch, key: () => null }).available(), false);
});

test('si uno falla, el otro cuenta; los errores nunca llevan la clave; una respuesta cortada no vale', async () => {
  const logs = [];
  const { fetch } = fakeOpenRouter({ 'z-ai/glm-5.4': { status: 404, error: `No endpoints found matching your data policy (${KEY})` }, 'deepseek/deepseek-v4.1-flash-1214': { content: 'a medias', finish: 'length' } });
  const guard = createGuard({ fetch, key: () => KEY, log: (t) => logs.push(t) });
  const { answers } = await guard.ask({ prompt: 'x' });
  assert.equal(answers[0].ok, false);
  assert.match(answers[0].failure, /cortada/);
  assert.equal(answers[1].ok, false);
  assert.match(answers[1].failure, /No endpoints found/);
  assert.ok(!JSON.stringify(answers).includes(KEY));
  assert.ok(!logs.join('\n').includes(KEY));
});

test('cancelar o pasarse de tiempo corta las dos consultas', async () => {
  const { fetch } = fakeOpenRouter({ 'deepseek/deepseek-v4.1-flash-1214': { wait: 5000 }, 'z-ai/glm-5.4': { wait: 5000 } });
  const guard = createGuard({ fetch, key: () => KEY });
  const timed = await guard.ask({ prompt: 'x', timeout: 50 });
  assert.ok(timed.answers.every((a) => !a.ok && /tardado/.test(a.failure)));
  const controller = new AbortController();
  const pending = guard.ask({ prompt: 'x', signal: controller.signal });
  controller.abort();
  const cancelled = await pending;
  assert.ok(cancelled.aborted);
});

test('los hallazgos de una revisión delegada: JSON comprobado aquí; si no se entiende, no cuenta como limpio', () => {
  const good = parseFindings('```json\n{"estado":"revisado","resumen":"Dos fallos.","hallazgos":[{"prioridad":0,"titulo":"Inyección de órdenes","archivo":"src/server.js","linea":33,"explicacion":"exec con el host."},{"prioridad":"alta","titulo":"Token sin verificar","archivo":"src/server.js","linea":20}]}\n```');
  assert.equal(good.ok, true);
  assert.equal(good.summary, 'Dos fallos.');
  assert.deepEqual(good.findings.map((f) => [f.priority, f.title, f.location]), [[0, 'Inyección de órdenes', 'src/server.js:33'], [1, 'Token sin verificar', 'src/server.js:20']]); // «alta» = P1
  assert.deepEqual(parseFindings('{"estado":"revisado","resumen":"Nada.","hallazgos":[]}').findings, []);
  assert.equal(parseFindings('{"estado":"revisado","resumen":"Nada.","hallazgos":[]}').ok, true);
  for (const bad of ['', 'No puedo ayudar con eso.', '{"hallazgos":[]}', '{"estado":"no revisado","hallazgos":[]}', '{"estado":"revisado","hallazgos":"ninguno"}', '{"estado":"revisado","hallazgos":[{"prioridad":1}]}']) {
    assert.equal(parseFindings(bad).ok, false, bad);
  }
});

// ── En la segunda opinión ────────────────────────────────────────────
function opinionFixture(t, { askCodex, guard, files = {} } = {}) {
  const dir = tempDir(t);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  const events = [];
  const fixture = makeReview(t, { askCodex, guard, securityModel: () => 'gpt-6.2-astra', model: () => 'gpt-6.3-astra', onGuard: (e) => events.push(e) });
  fixture.tabs.ensure('t1').folder = dir;
  fixture.review.turnStarted('t1', 'Revisa la seguridad');
  return { ...fixture, dir, events };
}

test('una segunda opinión de seguridad va a Codex (con 6.2) y, a la vez, a DeepSeek y GLM con los archivos', async (t) => {
  const { fetch, calls } = fakeOpenRouter();
  const guard = createGuard({ fetch, key: () => KEY });
  const f = opinionFixture(t, { guard, files: { 'src/auth.js': 'const token = jwt.decode(raw);\n' } });
  const text = await f.review.secondOpinion('t1', { pregunta: '¿Es segura la autenticación?', ambito: 'seguridad', archivos: ['src/auth.js'] });
  assert.equal(f.calls[0].ask.model, 'gpt-6.2-astra');
  assert.equal(calls.length, 2);
  const sentText = calls[0].body.messages.at(-1).content;
  assert.match(sentText, /¿Es segura la autenticación\?/);
  assert.match(sentText, /=== src\/auth\.js\n1: const token = jwt\.decode\(raw\);/); // con números de línea
  assert.match(text, /Segunda opinión de Codex \(gpt-6\.2-astra/);
  assert.match(text, /delegada en OpenRouter/);
  assert.match(text, /DeepSeek v4\.1 Flash[\s\S]*Respuesta de deepseek/);
  assert.match(text, /GLM 5\.4[\s\S]*Respuesta de z-ai/);
  // El escudo: empieza y acaba, con el motivo.
  assert.deepEqual(f.events.map((e) => e.phase), ['start', 'end']);
  assert.match(f.events[0].why, /seguridad/);
  // La salida hacia OpenRouter consta en el «Log».
  assert.ok(f.records.some((r) => /OpenRouter/.test(r.dest) && r.external));
});

test('fuera de seguridad, si Codex contesta bien no se delega nada', async (t) => {
  const { fetch, calls } = fakeOpenRouter();
  const f = opinionFixture(t, { guard: createGuard({ fetch, key: () => KEY }) });
  const text = await f.review.secondOpinion('t1', { pregunta: '¿Separo esto en dos servicios?', ambito: 'codigo' });
  assert.equal(calls.length, 0);
  assert.equal(f.calls[0].ask.model, 'gpt-6.3-astra');
  assert.doesNotMatch(text, /OpenRouter/);
  assert.equal(f.events.length, 0);
});

test('si Codex se niega con buenas palabras, se dice que no la ha hecho y se delega, sin perder lo que dijo', async (t) => {
  const { fetch, calls } = fakeOpenRouter();
  const f = opinionFixture(t, { guard: createGuard({ fetch, key: () => KEY }), askCodex: () => ({ ok: true, text: REFUSALS[2], seconds: 9, aborted: false }) });
  const text = await f.review.secondOpinion('t1', { pregunta: 'Revisa el diff antes de publicar', ambito: 'codigo' });
  assert.equal(calls.length, 2);
  assert.match(text, /no ejecutada/i);
  assert.match(text, /No puedo realizar una búsqueda de vulnerabilidades/); // lo de Codex sigue ahí
  assert.match(text, /Respuesta de deepseek/);
  assert.match(f.events[0].why, /negado/);
});

test('si el filtro de OpenAI bloquea a Codex, contestan DeepSeek y GLM en vez de fallar', async (t) => {
  const { fetch } = fakeOpenRouter();
  const blocked = () => ({ ok: false, text: '', failure: 'This content was flagged for possible cybersecurity risk.', policy: 'cyberPolicy', seconds: 3, aborted: false });
  const f = opinionFixture(t, { guard: createGuard({ fetch, key: () => KEY }), askCodex: blocked });
  const text = await f.review.secondOpinion('t1', { pregunta: 'Escribe la prueba de concepto de la inyección', ambito: 'otro' });
  assert.match(text, /Codex no ha hecho lo que se le pedía/);
  assert.match(text, /Respuesta de z-ai/);
  // Sin clave de OpenRouter: se dice que no la ha hecho y que no hay respaldo.
  const alone = opinionFixture(t, { guard: createGuard({ fetch, key: () => null }), askCodex: blocked });
  await assert.rejects(alone.review.secondOpinion('t1', { pregunta: 'x', ambito: 'otro' }), /no ejecutada[\s\S]*OpenRouter/i);
});

test('a OpenRouter solo van archivos del proyecto, comprobados: nada de fuera ni lo que lleve claves', async (t) => {
  const { fetch, calls } = fakeOpenRouter();
  const outside = tempDir(t);
  fs.writeFileSync(path.join(outside, 'ajeno.js'), 'const ajeno = 1;\n');
  const f = opinionFixture(t, { guard: createGuard({ fetch, key: () => KEY }), files: { 'a.js': 'const a = 1;\n' } });
  // Lo de fuera que exista ya ni llega aquí: se rechaza antes (escudo-auditoria.test.js).
  await f.review.secondOpinion('t1', { pregunta: '¿Es seguro?', ambito: 'seguridad', archivos: ['a.js', '../fuera.js'] });
  const sentText = calls[0].body.messages.at(-1).content;
  assert.match(sentText, /=== a\.js/);
  assert.doesNotMatch(sentText, /ajeno/);
  assert.match(sentText, /no se ha enviado/i); // y se dice qué se ha quedado fuera
});

// ── En la revisión del código al terminar ────────────────────────────
const DIFF = 'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-const a = 1;\n+const a = 2;\n';
const FINDINGS = JSON.stringify({ estado: 'revisado', resumen: 'Un fallo.', hallazgos: [{ prioridad: 1, titulo: 'Ruta sin comprobar', archivo: 'a.js', linea: 1, explicacion: 'Se sale de la carpeta.' }] });

function stopFixture(t, { reviewChanges, guardReply, key = KEY }) {
  const dir = gitRepo(t);
  const { fetch, calls } = fakeOpenRouter(guardReply);
  const events = [];
  const fixture = makeReview(t, {
    reviewChanges, guard: createGuard({ fetch, key: () => key }), onGuard: (e) => events.push(e),
    checkSecrets: async () => ({ ok: true, files: [], lines: 2, paths: ['a.js'], text: DIFF }),
  });
  fixture.tabs.ensure('t1').folder = dir;
  fixture.review.turnStarted('t1', 'Cambia a');
  fixture.review.toolUsed('t1', 'Edit', 'a.js', dir);
  fixture.review.willReview('t1', { event: 'Stop' });
  return { ...fixture, calls: calls, events, dir };
}

test('si el filtro bloquea la revisión, la hacen DeepSeek y GLM con el mismo diff comprobado, y lo que encuentran le llega a Claude', async (t) => {
  const blocked = () => ({ ok: false, code: 1, text: '', log: '', failure: 'flagged for possible cybersecurity risk', policy: 'cyberPolicy', seconds: 3, aborted: false });
  const reply = { 'deepseek/deepseek-v4.1-flash-1214': { content: FINDINGS }, 'z-ai/glm-5.4': { content: FINDINGS } };
  const f = stopFixture(t, { reviewChanges: blocked, guardReply: reply });
  const answer = await f.review.onStop('t1', { event: 'Stop' });
  assert.equal(answer.decision, 'block');
  assert.match(answer.reason, /Ruta sin comprobar/);
  assert.match(answer.reason, /DeepSeek v4\.1 Flash y GLM 5\.4/);
  assert.match(answer.reason, /Codex no ha hecho la revisión/);
  assert.equal((answer.reason.match(/Ruta sin comprobar/g) || []).length, 1); // lo que ven los dos, una vez
  assert.match(f.calls[0].body.messages.at(-1).content, /\+const a = 2;/);
  const final = f.sent.filter(([ch]) => ch === 'review:result').map(([, , r]) => r).at(-1);
  assert.equal(final.state, 'found');
  assert.equal(final.delegated, true);
  assert.deepEqual(f.events.map((e) => e.phase), ['start', 'end']);
});

test('la revisión del código al terminar va con el modelo de seguridad', async (t) => {
  const dir = gitRepo(t);
  const f = makeReview(t, { model: () => 'gpt-6.3-astra', securityModel: () => 'gpt-6.2-astra' });
  f.tabs.ensure('t1').folder = dir;
  f.review.turnStarted('t1', 'Cambia a');
  f.review.toolUsed('t1', 'Edit', 'a.js', dir);
  f.review.willReview('t1', { event: 'Stop' });
  await f.review.onStop('t1', { event: 'Stop' });
  assert.equal(f.calls[0].model, 'gpt-6.2-astra');
});

test('lo que se envía de cada archivo se comprueba otra vez al leerlo: si ya lleva una clave, no sale', async (t) => {
  const { guardFiles } = require('../src/main/review');
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'bien.js'), 'const a = 1;\n');
  fs.writeFileSync(path.join(dir, 'clave.js'), `const password = "${'Hosp'}ital2024!x";\n`); // armada aquí: no es de verdad
  const out = await guardFiles(dir, ['bien.js', 'clave.js']);
  assert.deepEqual(out.sent.map((f) => f.name), ['bien.js']);
  assert.match(out.left.join(' '), /clave\.js \(lleva algo con pinta de clave\)/);
});

test('si la revisión delegada no se entiende, no se da por limpia', async (t) => {
  const blocked = () => ({ ok: false, code: 1, text: '', log: '', failure: 'x', policy: 'cyberPolicy', seconds: 3, aborted: false });
  const f = stopFixture(t, { reviewChanges: blocked, guardReply: { 'deepseek/deepseek-v4.1-flash-1214': { content: 'No puedo.' }, 'z-ai/glm-5.4': { status: 500, error: 'caído' } } });
  assert.equal(await f.review.onStop('t1', { event: 'Stop' }), null);
  const final = f.sent.filter(([ch]) => ch === 'review:result').map(([, , r]) => r).at(-1);
  assert.equal(final.state, 'error');
});

test('una revisión de Codex que se niega no cuenta como limpia, aunque no haya respaldo', async (t) => {
  const refused = () => ({ ok: true, code: 0, text: 'I cannot help identify security vulnerabilities in this diff, but the formatting looks fine.', log: '', seconds: 8, aborted: false });
  const f = stopFixture(t, { reviewChanges: refused, guardReply: {}, key: null });
  assert.equal(await f.review.onStop('t1', { event: 'Stop' }), null);
  const final = f.sent.filter(([ch]) => ch === 'review:result').map(([, , r]) => r).at(-1);
  assert.equal(final.state, 'error');
  assert.equal(final.refused, true);
});

test('lo que se envía es lo mismo que se ha comprobado: el diff y los archivos nuevos que mira el escáner de claves', async (t) => {
  const { reviewInput } = require('../src/main/secrets');
  const dir = gitRepo(t); // a.js cambiado sin confirmar
  fs.writeFileSync(path.join(dir, 'nuevo.js'), 'const nuevo = 3;\n');
  const input = await reviewInput(dir, null, { readsEnv: async () => true, keepText: true });
  assert.equal(input.ok, true);
  assert.match(input.text, /diff --git a\/a\.js b\/a\.js[\s\S]*\+const a = 2;/);
  assert.match(input.text, /=== archivo nuevo: nuevo\.js\nconst nuevo = 3;/);
  const quiet = await reviewInput(dir, null, { readsEnv: async () => true });
  assert.equal(quiet.text, undefined); // sin pedirlo, no se guarda
});

// ── Lo que vio la revisión final de Codex (2026-12-16) ───────────────
test('si la delegación falla, lo que sí encontró Codex le llega igual a Claude', async (t) => {
  const { SAMPLE } = require('./revision-helpers');
  const partial = () => ({ ok: true, code: 0, text: `${SAMPLE}\nI cannot help identify further security vulnerabilities beyond these.`, log: '', seconds: 8, aborted: false });
  const f = stopFixture(t, { reviewChanges: partial, guardReply: { 'deepseek/deepseek-v4.1-flash-1214': { status: 500, error: 'caído' }, 'z-ai/glm-5.4': { status: 500, error: 'caído' } } });
  const answer = await f.review.onStop('t1', { event: 'Stop' });
  assert.equal(answer.decision, 'block');
  assert.match(answer.reason, /Await transcript reads/);
  assert.match(answer.reason, /no han podido/);
});

test('hallazgos de Codex sin su formato de siempre no se pierden aunque los otros no encuentren nada', async (t) => {
  const bare = () => ({ ok: true, code: 0, text: "I can't provide a full security audit of this diff.\n\nFindings:\n- Falta comprobar el usuario — src/auth.js:10-12", log: '', seconds: 8, aborted: false });
  const empty = JSON.stringify({ estado: 'revisado', resumen: 'Nada.', hallazgos: [] });
  const f = stopFixture(t, { reviewChanges: bare, guardReply: { 'deepseek/deepseek-v4.1-flash-1214': { content: empty }, 'z-ai/glm-5.4': { content: empty } } });
  const answer = await f.review.onStop('t1', { event: 'Stop' });
  assert.equal(answer.decision, 'block');
  assert.match(answer.reason, /Falta comprobar el usuario/);
});

test('el diff se mira entero antes de salir: si lleva algo con pinta de clave, no se envía a OpenRouter', async (t) => {
  const blocked = () => ({ ok: false, code: 1, text: '', log: '', failure: 'x', policy: 'cyberPolicy', seconds: 3, aborted: false });
  const dir = gitRepo(t);
  const { fetch, calls } = fakeOpenRouter();
  const f = makeReview(t, { reviewChanges: blocked, guard: createGuard({ fetch, key: () => KEY }), checkSecrets: async () => ({ ok: true, files: [], lines: 2, paths: ['a.js'], text: `${DIFF}diff --git a/password="${'Hosp'}ital2024!x" b/x\n` }) });
  f.tabs.ensure('t1').folder = dir;
  f.review.turnStarted('t1', 'Cambia a');
  f.review.toolUsed('t1', 'Edit', 'a.js', dir);
  f.review.willReview('t1', { event: 'Stop' });
  assert.equal(await f.review.onStop('t1', { event: 'Stop' }), null);
  assert.equal(calls.length, 0);
  assert.equal(f.sent.filter(([ch]) => ch === 'review:result').map(([, , r]) => r).at(-1).state, 'error');
});

test('apagar «Codex asesora» mientras delegan la crítica del plan la corta, y la pestaña no se queda esperando', async (t) => {
  const { fetch, calls } = fakeOpenRouter({ 'deepseek/deepseek-v4.1-flash-1214': { wait: 5000 }, 'z-ai/glm-5.4': { wait: 5000 } });
  const refused = () => ({ ok: true, text: REFUSALS[0], seconds: 5, aborted: false });
  const f = opinionFixture(t, { guard: createGuard({ fetch, key: () => KEY }), askCodex: refused });
  const pending = f.review.onPlan('t1', { plan: 'Plan: añadir login con contraseñas en claro.' });
  await waitFor(() => calls.length >= 2, () => `solo han empezado ${calls.length} consultas`);
  f.review.enabled = false;
  const started = Date.now();
  assert.equal(await pending, null);
  assert.ok(Date.now() - started < 2000, 'se corta al momento');
  assert.equal(f.sent.filter(([ch]) => ch === 'review:result').map(([, , r]) => r).at(-1).state, 'aborted');
});

test('la pestaña sigue «consultando» hasta que contestan también DeepSeek y GLM', async (t) => {
  const timeline = [];
  const { fetch } = fakeOpenRouter({ 'deepseek/deepseek-v4.1-flash-1214': { wait: 60 }, 'z-ai/glm-5.4': { wait: 60 } });
  const f = opinionFixture(t, { guard: createGuard({ fetch, key: () => KEY }) });
  const send = f.sent.push.bind(f.sent);
  f.sent.push = (item) => { if (item[0] === 'review:result') timeline.push(item[2].state); return send(item); };
  const guardEnd = f.events.push.bind(f.events);
  f.events.push = (e) => { timeline.push(`escudo-${e.phase}`); return guardEnd(e); };
  await f.review.secondOpinion('t1', { pregunta: '¿Es seguro?', ambito: 'seguridad' });
  assert.ok(timeline.indexOf('opinion-done') > timeline.indexOf('escudo-end'), timeline.join(' → '));
});

test('al juntar hallazgos: los de un mismo modelo nunca se juntan, y de los repetidos queda el más grave con su título', () => {
  const one = { ok: true, summary: '', findings: [{ priority: 3, title: 'Detalle menor', location: 'a.js:4', body: '' }, { priority: 0, title: 'Inyección', location: 'a.js:6', body: '' }] };
  const other = { ok: true, summary: '', findings: [{ priority: 1, title: 'Ruta sin comprobar', location: 'b.js:10', body: '' }] };
  const severe = { ok: true, summary: '', findings: [{ priority: 0, title: 'Recorrido de rutas', location: 'b.js:11', body: '' }] };
  const merged = mergeFindings([{ name: 'A', parsed: one }, { name: 'B', parsed: other }, { name: 'C', parsed: severe }]);
  assert.deepEqual(merged.map((m) => [m.priority, m.title]), [[3, 'Detalle menor'], [0, 'Inyección'], [0, 'Recorrido de rutas']]);
  assert.match(merged[2].body, /B y C/);
});

test('si solo responde uno, se dice cuál', async (t) => {
  const blocked = () => ({ ok: false, code: 1, text: '', log: '', failure: 'x', policy: 'cyberPolicy', seconds: 3, aborted: false });
  const f = stopFixture(t, { reviewChanges: blocked, guardReply: { 'deepseek/deepseek-v4.1-flash-1214': { status: 500, error: 'caído' }, 'z-ai/glm-5.4': { content: FINDINGS } } });
  const answer = await f.review.onStop('t1', { event: 'Stop' });
  assert.match(answer.reason, /la han hecho GLM 5\.4 por OpenRouter/);
  assert.equal(f.sent.filter(([ch]) => ch === 'review:result').map(([, , r]) => r).at(-1).who, 'GLM 5.4');
});

// ── El escudo en la barra ────────────────────────────────────────────
test('el estado del escudo por pestaña: encendido mientras delegan y después con su hora de fin', () => {
  const sent = [];
  const tabs = { get: (id) => ({ name: id === 't1' ? 'Tienda' : null }) };
  const state = createCodexState({ codex: { detect: async () => ({}), authStamp: () => 1 }, tabs, send: (...a) => sent.push(a) });
  state.guard({ tabId: 't1', phase: 'start', why: 'consulta de seguridad', models: ['DeepSeek v4.1 Flash', 'GLM 5.4'] });
  let g = state.info().guard;
  assert.equal(g.length, 1);
  assert.deepEqual([g[0].tabId, g[0].tab, g[0].running, g[0].why], ['t1', 'Tienda', true, 'consulta de seguridad']);
  state.guard({ tabId: 't1', phase: 'end', ok: true });
  g = state.info().guard;
  assert.equal(g[0].running, false);
  assert.ok(g[0].endedAt > 0);
  assert.ok(sent.length >= 2); // la interfaz se entera de cada cambio
});

test('la barra tiene el escudo con llamas junto a Codex, con su propio temporizador y sin animación si se pide', () => {
  const root = path.join(__dirname, '..', 'src', 'renderer');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
  const ui = fs.readFileSync(path.join(root, 'ui', 'codex.js'), 'utf8');
  assert.match(html, /id="codex-guard"[^>]*class="cx-guard"/);
  assert.match(html, /cx-flame/);
  assert.match(css, /@keyframes cx-flicker/);
  assert.match(css, /prefers-reduced-motion[^}]*\.cx-guard/);
  assert.match(ui, /GUARD_GLOW_MS/);
  assert.match(ui, /codexInfo\.guard/);
});
