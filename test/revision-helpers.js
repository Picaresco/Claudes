// Lo que comparten las pruebas de la revisión de Codex (revision*.test.js): una salida de ejemplo y
// un revisor de mentira con todo lo que anota.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { createReview } = require('../src/main/review');
const { parseReview, opinionPrompt, planPrompt, SCOPES } = require('../src/main/codex');
const { Tabs } = require('../src/main/tabs');
const { tempDir } = require('./helpers');

// Lo que escribe `codex review` al final, como en la prueba de concepto.
const SAMPLE = [
  'The transcript scanner no longer counts appended usage records after the first read.',
  '',
  'Full review comments:',
  '',
  '- [P1] Await transcript reads before storing their byte offsets — C:/x/src/limits.js:195-195',
  '  `readFrom()` returns a Promise, so `scan()` can finish before the reads complete.',
  '  Await the read before storing its numeric offset.',
  '',
  '- [P2] Advance past an already reviewed growth threshold — C:/x/src/growth.js:27-27',
  '  After a warning at exactly 1,000 lines, `nextStep(1000)` now returns 1,000.',
  '',
].join('\n');

function makeReview(t, { enabled = true, usable = true, result = null, detailed = true, reviewChanges = null, checkSecrets = null, checkLogin = null, askCodex = null, extraFor = null, model = null, fitEffort = null, guard = null, securityModel = null, onGuard = null } = {}) {
  const saved = { codexReview: enabled };
  const sent = [];
  const logs = [];
  const records = [];
  const calls = [];
  const busy = [];
  const shown = []; // lo que enseña el indicador
  const tabs = new Tabs();
  const logs_ = tempDir(t);
  const review = createReview({
    tabs,
    store: { get: (k, f) => (k in saved ? saved[k] : f), set: (k, v) => { saved[k] = v; } },
    usable: () => usable,
    codex: {
      parseReview, opinionPrompt, planPrompt, SCOPES,
      askCodex: async (opts) => { calls.push({ ask: opts }); return askCodex ? askCodex(opts) : { ok: true, text: 'Opinión de Codex: falta el paso de las pruebas.', seconds: 12, aborted: false }; },
      reviewChanges: async (opts) => { calls.push(opts); if (reviewChanges) return reviewChanges(opts); return result || { ok: true, code: 0, text: SAMPLE, log: 'registro', seconds: 37, aborted: false }; },
    },
    send: (...args) => sent.push(args),
    log: (text) => logs.push(text),
    logsDir: () => logs_,
    detailedLogs: () => detailed,
    ...(checkSecrets ? { checkSecrets } : {}),
    ...(checkLogin ? { checkLogin } : {}),
    ...(extraFor ? { extraFor } : {}),
    ...(model ? { model } : {}),
    ...(fitEffort ? { fitEffort } : {}),
    ...(guard ? { guard } : {}),
    ...(securityModel ? { securityModel } : {}),
    ...(onGuard ? { onGuard } : {}),
    onBusy: (delta, tabId, what, icon) => { busy.push(delta); shown.push([what, icon].join(' · ')); },
    netlog: () => ({ record: (entry) => records.push(entry) }),
  });
  return { review, tabs, saved, sent, logs, records, calls, busy, shown, logsDir: logs_ };
}

// Un repositorio git de verdad, con un cambio sin confirmar.
function gitRepo(t) {
  const dir = tempDir(t);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Prueba', '-c', 'user.email=prueba@example.com', ...args], { cwd: dir, stdio: 'pipe' });
  fs.writeFileSync(path.join(dir, 'a.js'), 'const a = 1;\n');
  git('init', '-q');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  fs.writeFileSync(path.join(dir, 'a.js'), 'const a = 2;\n');
  return dir;
}

// Un turno listo para revisar en un repositorio con un cambio.
function armed(t, options) {
  const dir = gitRepo(t);
  const fixture = makeReview(t, options);
  fixture.tabs.ensure('t1').folder = dir;
  fixture.review.turnStarted('t1', 'Cambia a');
  fixture.review.toolUsed('t1', 'Edit', 'a.js', dir);
  fixture.review.willReview('t1', { event: 'Stop' });
  return { ...fixture, dir };
}

// Una pestaña con un turno empezado, en una carpeta de verdad.
function started(t, options, request = 'Añade un inicio de sesión') {
  const fixture = makeReview(t, options);
  const dir = tempDir(t);
  fixture.tabs.ensure('t1').folder = dir;
  fixture.review.turnStarted('t1', request.slice(0, 80), request);
  return { ...fixture, dir };
}

module.exports = { SAMPLE, makeReview, gitRepo, armed, started };
