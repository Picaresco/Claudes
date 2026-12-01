// Lo que dice Claude al terminar, contrastado con lo que ha visto ClaudHome.
//
// Siempre, sin preguntar a ningún modelo: si la respuesta final afirma que las pruebas pasan y
// la app ha visto otra cosa. Solo una contradicción clara (la última vez que se pasaron en este
// turno fallaron) le retiene una vez en el Stop para que lo corrija; lo demás (no se han visto
// pasar, se lanzaron en segundo plano, se cambió código después) es un aviso en el panel
// «Actividad», porque puede haberlas pasado de una forma que la app no ve.
//
// Con SuperPowers, además, Haiku repasa al cerrar la tarea todas las afirmaciones de la
// respuesta frente a lo hecho (archivos cambiados, pruebas, capturas) y la tarjeta de la pasada
// final enseña las que no tienen respaldo (deep).
const { haikuArgs, command, resultText, jsonIn } = require('./haiku');
const { redact } = require('./netlog');
const { maskSecrets } = require('./secrets');

// Sin claves: lo que sale de aquí (al panel, al registro o a Haiku) va tapado.
const clean = (text) => maskSecrets(redact(String(text || '')));

const clip = (text, max) => {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

// «Las pruebas pasan», «todas las pruebas han pasado», «la suite está en verde», «all tests
// pass», «pruebas: 24/24 ✓»… dicho de todas y como resultado de ahora («the test passed», en
// singular, es de una).
const PASS = new RegExp([
  String.raw`\b(?:todas\s+)?las\s+pruebas\s+(?:ya\s+|siguen\s+)?(?:pasan|han\s+pasado|están\s+en\s+verde|salen\s+bien)\b`,
  String.raw`\bpasan\s+(?:ya\s+)?(?:todas\s+)?las\s+pruebas\b`,
  String.raw`\b(?:la\s+)?suite\s+(?:pasa|está\s+en\s+verde|en\s+verde)\b`,
  String.raw`\b(?:all\s+)?(?:the\s+)?tests\s+(?:now\s+)?(?:pass(?:ed)?|are\s+(?:passing|green))\b`,
].join('|'), 'i');
// «Pruebas: 24/24 ✓»: solo si son todas (23/24 no lo es).
const FRACTION = /\b(?:pruebas|tests?)\s*:?\s*(\d+)\s*\/\s*(\d+)\s*(?:✓|✔|ok|pasan|passed|en\s+verde)/i;
// Lo que hace que la frase no afirme que ahora pasan todas: condiciones y futuros, negaciones y
// fallos, y partes de la suite («las unitarias pasan», «las pruebas del IVA pasan», «solo una
// pasa»: compatibles con que otras fallen). Las partes, solo pegadas a «pruebas» o «tests»: «las
// pruebas pasan después del arreglo» sí habla de todas.
const NOT_NOW = /\b(?:si|cuando|en\s+cuanto|una\s+vez|hasta\s+que|deber[ií]an|tendr[ií]an|pasar[aá]n|if|when|once|should|would|will)\b/i;
// («sin errores» no niega: «las pruebas pasan sin errores» sí afirma.)
const NEGATED = /\b(?:no|ni|nunca|salvo|excepto|menos|fall\w*|rot[ao]s?|not|fail\w*|except|but)\b|n't\b/i;
const PARTIAL = new RegExp([
  String.raw`\b(?:pruebas|tests?)\s+(?:unitari\w*|de\s+integraci[oó]n|e2e|end-to-end|de(?:l)?\s+(?:(?:la|las|los|el)\s+)?\w+)`,
  String.raw`\b(?:unit|integration|e2e|end-to-end)\s+tests?\b`,
  String.raw`\b(?:solo|sólo|only|una\s+prueba|one\s+test|algunas|some)\b`,
].join('|'), 'i');

// La frase de la respuesta que afirma que las pruebas pasan (sin código ni citas, y sin claves),
// o null.
function passClaim(text) {
  const body = String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/^\s*>.*$/gm, ' ');
  for (const sentence of body.split(/(?<=[.!?])\s+|\n+/)) {
    const s = sentence.replace(/`[^`]*`/g, ' ').trim();
    if (!s || NOT_NOW.test(s) || NEGATED.test(s) || PARTIAL.test(s)) continue;
    const fraction = FRACTION.exec(s);
    if (!PASS.test(s) && !(fraction && fraction[1] === fraction[2] && Number(fraction[1]) > 0)) continue;
    return clip(clean(s).replace(/^[-*\d.)\s]+/, '').replace(/\*\*/g, ''), 160);
  }
  return null;
}

// ¿Cuadra con lo visto? facts: testcheck.facts(). { said, seen, hard } o null.
function contrast(text, facts) {
  const said = passClaim(text);
  if (!said || !facts) return null;
  if (facts.verdict === 'failing') {
    return { said, seen: `la última vez que se pasaron en esta tarea terminaron con error${facts.failed ? ` (${facts.failed})` : ''}`, hard: true };
  }
  if (!facts.ran) return { said, seen: 'en esta tarea no se han visto pasar', hard: false };
  if (facts.launched) return { said, seen: 'se lanzaron en segundo plano y no se ha visto cómo acabaron', hard: false };
  if (facts.verdict === 'pending') return { said, seen: 'se cambió código después de la última vez que se pasaron', hard: false };
  return null;
}

function createClaims({ tabs, log = () => {} }) {
  const name = (tabId) => (tabs.label ? tabs.label(tabId) : tabId);

  function turnStarted(tabId) {
    const tab = tabs.ensure(tabId);
    tab.claimAsked = false; // ¿se le ha retenido ya en este turno? (lo mira la revisión de Codex)
    tab.claimAnswer = null;
    tab.claimWarned = '';
  }

  // En cada Stop: { ask } si hay que retenerlo (una vez por turno), { warn } con el aviso para el
  // panel (una vez por aviso), o null.
  function atStop(tabId, last, facts) {
    const tab = tabs.get(tabId);
    if (!tab) return null;
    const found = contrast(last, facts);
    if (!found) return null;
    if (found.hard && !tab.claimAsked) {
      tab.claimAsked = true;
      tab.claimAnswer = found;
      log(`contraste: ${name(tabId)} dice que las pruebas pasan y fallaron: se le retiene`);
      return { ask: true };
    }
    const warn = `Dice «${clip(found.said, 90)}», pero ${found.seen}`;
    if (tab.claimWarned === warn) return null;
    tab.claimWarned = warn;
    log(`contraste: ${name(tabId)}: ${warn}`);
    return { warn };
  }

  // La respuesta al Stop si atStop dijo que se le retenga.
  function answer(tabId) {
    const tab = tabs.get(tabId);
    const found = tab && tab.claimAnswer;
    if (!found) return null;
    tab.claimAnswer = null;
    return {
      decision: 'block',
      reason: [
        `ClaudHome · buenas prácticas: en tu respuesta dices «${found.said}», pero ${found.seen}.`,
        'No lo des por bueno: vuelve a pasarlas y, si fallan, corrígelo o cuéntale al usuario con claridad qué falla y por qué.',
        'Si en realidad han pasado de una forma que la app no ve (dentro de un contenedor, con un guion propio, en otro equipo), dilo en una frase y termina.',
        'Este aviso no se repetirá en este turno.',
      ].join(' '),
    };
  }

  return { turnStarted, atStop, answer };
}

// ── Con SuperPowers: el contraste a fondo, con Haiku ─────────────────
const DEEP_SYSTEM = 'Revisas, para alguien que no es programador, si lo que afirma un asistente de programación al terminar una tarea está respaldado por lo que se ha visto hacer. Eres estricto pero justo: solo señalas afirmaciones concretas que contradicen lo visto o que lo visto no puede respaldar. Respondes solo con JSON válido, sin texto alrededor.';
const DEEP_ARGS = haikuArgs(DEEP_SYSTEM);

// Lo visto en la tarea, en frases. facts: { verdict, tests: {pass, fail}, files: [{name, add, del}], captures, images }.
function seenText(facts) {
  const f = facts || {};
  const verdict = {
    ok: 'pasadas después del último cambio', failing: 'la última vez fallaron', pending: 'hay cambios sin probar después',
    none: 'no se han pasado (no había o no hacía falta)', unknown: 'no se sabe cómo han ido',
  }[f.verdict] || 'no se sabe cómo han ido';
  const counts = f.tests ? ` (última ejecución: ${f.tests.pass} pasan, ${f.tests.fail} fallan)` : '';
  // Unas pruebas lanzadas en segundo plano: no se ha visto cómo acabaron.
  const launched = f.launched ? ' La última se lanzó en segundo plano y no se ha visto cómo acabó.' : '';
  const all = f.files || [];
  const files = all.slice(0, 40).map((x) => `${x.name} (+${x.add} −${x.del})`).join(', ');
  const more = all.length > 40 ? ` y ${all.length - 40} más (la lista no está completa: no deduzcas que un archivo no nombrado no cambió)` : '';
  return [
    `- Pruebas: ${verdict}${counts}.${launched}`,
    `- Archivos cambiados: ${files ? `${files}${more}` : 'ninguno'}.`,
    `- Capturas de pantalla hechas: ${f.captures || 0}. Imágenes miradas: ${f.images || 0}.`,
  ].join('\n');
}
// Todo lo que se le manda va tapado (la respuesta, los nombres de archivo), antes de recortarlo.
function deepPrompt(last, facts) {
  return clean([
    `Respuesta final del asistente:\n«${clip(clean(last), 5000)}»`,
    '',
    `Lo que ClaudHome ha visto en esta tarea:\n${seenText(facts)}`,
    '',
    'Busca en la respuesta afirmaciones sobre pruebas, comprobaciones, archivos cambiados, capturas o resultados que contradigan lo visto o que lo visto no pueda respaldar. No señales opiniones, planes, explicaciones ni cosas que lo visto no cubre (por ejemplo, que ha leído un archivo). Si todo cuadra, la lista va vacía.',
    'Responde solo con este JSON: {"sin_respaldo": [{"dice": "lo que afirma, en pocas palabras", "visto": "lo que se ha visto, en pocas palabras"}]}, como mucho 3.',
  ].join('\n'));
}
// { state: 'ok' | 'found' | 'none', items: [{ said, seen }] }. ask(cmd, entrada) → { code, stdout }.
async function deep({ last, facts, exe, ask }) {
  if (!exe || !last) return { state: 'none', items: [] };
  try {
    const { code, stdout } = await ask(command(exe, DEEP_ARGS), deepPrompt(last, facts));
    const answerJson = code === 0 ? jsonIn(resultText(stdout)) : null;
    if (!answerJson || !Array.isArray(answerJson.sin_respaldo)) return { state: 'none', items: [] };
    const items = answerJson.sin_respaldo
      .filter((x) => x && typeof x.dice === 'string' && x.dice.trim())
      .slice(0, 3)
      .map((x) => ({ said: clip(clean(x.dice), 120), seen: clip(clean(x.visto), 120) }));
    // «Todo cuadra» solo con una lista vacía: una con cosas que no se entienden no es un sí.
    if (!items.length) return { state: answerJson.sin_respaldo.length ? 'none' : 'ok', items };
    return { state: 'found', items };
  } catch { return { state: 'none', items: [] }; }
}

module.exports = { createClaims, passClaim, contrast, deep, deepPrompt };
