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
const { cutLine: clip } = require('./text');

// Sin claves: lo que sale de aquí (al panel, al registro o a Haiku) va tapado.
const clean = (text) => maskSecrets(redact(String(text || '')));

// «Las pruebas pasan», «todas las pruebas han pasado», «la suite está en verde», «all tests
// pass», «pruebas: 24/24 ✓»… dicho de todas y como resultado de ahora («the test passed», en
// singular, es de una).
// También con el número («las 923 pruebas pasan»), con «tests» y con «la batería».
const PASS = new RegExp([
  String.raw`\b(?:tod[ao]s\s+)?(?:las|los)\s+(?:\d+\s+)?(?:pruebas|tests)\s+(?:ya\s+)?(?:pasan|han\s+pasado|siguen\s+pasando|siguen\s+en\s+verde|están\s+en\s+verde|salen\s+bien)\b`,
  String.raw`\bpasan\s+(?:ya\s+)?(?:tod[ao]s\s+)?(?:las|los)\s+(?:\d+\s+)?(?:pruebas|tests)\b`,
  String.raw`\b\d+\s+(?:pruebas|tests)\s+(?:pasan|han\s+pasado)\b`,
  String.raw`\b(?:la\s+)?(?:suite|bater[ií]a)(?:\s+de\s+pruebas)?\s+(?:pasa|está\s+en\s+verde|en\s+verde)\b`,
  String.raw`\b(?:all\s+)?(?:the\s+)?(?:\d+\s+)?tests\s+(?:now\s+|still\s+)?(?:pass(?:ed)?|are\s+(?:passing|green))\b`,
  String.raw`\btests?:?\s+\d+\s+passed\b`,
  String.raw`\b(?:test\s+)?suite\s+(?:passes|passed|is\s+green)\b`,
].join('|'), 'i');
// «Sin fallos», «0 fallos», «no failures»: dicen que no falla ninguna, no niegan nada.
const NO_FAILS = /\b(?:sin|0|cero|ning[uú]n|ninguna?|no|without|zero)\s+(?:fallos?|fallan?|fallando|errores|error|failures?|failed|failing|errors?)\b/gi;
// Lo que, dicho antes, la deja en un encargo o en algo por hacer («falta ver que las pruebas pasan»,
// «comprueba que…»). Dicho después habla de otra cosa («las pruebas pasan, queda subir el cambio»).
const PENDING = /\b(?:faltan?|quedan?|luego|comprueba|compruebe|verifica|verifique|asegúrate|hay\s+que|antes\s+de|para\s+que|needs?\s+to|make\s+sure|check\s+(?:that|whether|if)|verify\s+that|still\s+have\s+to)\b/i;
const QUESTION = /¿|\?[\s)"'»*_]*$/;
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
    if (!s) continue;
    const plain = s.replace(NO_FAILS, ' ');
    if (NOT_NOW.test(s) || NEGATED.test(plain) || PARTIAL.test(s)) continue;
    // La pregunta y lo pendiente se miran en la parte de la frase que lo afirma: «las pruebas pasan,
    // ¿publicamos?» y «queda documentarlo, las pruebas pasan» sí afirman; «¿las pruebas pasan?», no.
    const claimed = plain.split(/[,;]|\s+(?:y|and)\s+/).some((part) => {
      const said = PASS.exec(part);
      return Boolean(said) && !QUESTION.test(part) && !PENDING.test(part.slice(0, said.index));
    });
    const fraction = FRACTION.exec(s);
    if (!claimed && !(fraction && fraction[1] === fraction[2] && Number(fraction[1]) > 0 && !QUESTION.test(s))) continue;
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
  if (facts.launched || facts.verdict === 'launched') return { said, seen: 'se lanzaron en segundo plano y no se ha visto cómo acabaron', hard: false };
  if (facts.verdict === 'pending') return { said, seen: 'se cambió código después de la última vez que se pasaron', hard: false };
  if (facts.verdict === 'partial') return { said, seen: 'solo se ha visto pasar una parte de la batería', hard: false };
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
const DEEP_SYSTEM = 'Revisas, para alguien que no es programador, si lo que afirma un asistente de programación al terminar una tarea está respaldado por lo que se ha visto hacer. Eres estricto pero justo: solo señalas afirmaciones concretas que contradicen lo visto, o que tendrían que constar en lo visto y no constan. Ante la duda, no señalas nada. Respondes solo con JSON válido, sin texto alrededor.';
const DEEP_ARGS = haikuArgs(DEEP_SYSTEM);

// Lo visto en la tarea, en frases. facts: { verdict, tests: {pass, fail}, files: [{name, add, del,
// shell (lo cambió una orden de la terminal)}], captures, images, commands: [{command, failed}],
// tools: [[nombre, veces, cuántas con error]] }.
// Las órdenes van porque, sin ellas, toda comprobación que no fuera la batería de pruebas (el lint,
// un guion, una prueba a mano) salía como «sin respaldo»: en el uso real marcaba algo en 40 de 40
// tareas (auditoría del 2026-12-10), y una alarma que suena siempre no avisa de nada.
const MAX_COMMANDS = 40;
const MAX_TOOLS = 15;
// Cada trozo que viene de fuera (un nombre de archivo, una orden, una herramienta) se tapa por
// separado: una orden que busca «-----BEGIN PRIVATE KEY-----» hace que tapar las claves se lleve
// todo lo que venga detrás, y con el texto entero ya montado se llevaba las demás órdenes y hasta
// la forma en que Haiku tiene que responder.
const piece = (text, max) => clip(clean(text), max);
function seenText(facts) {
  const f = facts || {};
  const verdict = {
    ok: 'pasadas después del último cambio', partial: 'solo se ha pasado una parte de la batería después del último cambio',
    launched: 'lanzadas en segundo plano; no se ha visto cómo acabaron', failing: 'la última vez fallaron', pending: 'hay cambios sin probar después',
    none: 'no se han pasado (no había o no hacía falta)', unknown: 'no se sabe cómo han ido',
  }[f.verdict] || 'no se sabe cómo han ido';
  const counts = f.tests ? ` (última ejecución: ${f.tests.pass} pasan, ${f.tests.fail} fallan)` : '';
  // Unas pruebas lanzadas en segundo plano: no se ha visto cómo acabaron.
  const launched = f.launched ? ' La última se lanzó en segundo plano y no se ha visto cómo acabó.' : '';
  const all = f.files || [];
  const files = all.slice(0, 40).map((x) => `${piece(x.name, 200)} (+${x.add} −${x.del}${x.shell ? ', por una orden de la terminal' : ''})`).join(', ');
  const more = all.length > 40 ? ` y ${all.length - 40} más (la lista no está completa: no deduzcas que un archivo no nombrado no cambió)` : '';
  const commands = Array.isArray(f.commands) ? f.commands.filter((c) => c && typeof c.command === 'string' && c.command) : [];
  const shown = commands.slice(-MAX_COMMANDS).map((c) => `\`${piece(c.command, 200)}\`${c.failed ? ' (terminó con error)' : ''}`).join('; ');
  const earlier = commands.length > MAX_COMMANDS ? ` (las últimas ${MAX_COMMANDS}; antes hubo ${commands.length - MAX_COMMANDS} más: no deduzcas que una orden no nombrada no se ejecutó)` : '';
  const used = (Array.isArray(f.tools) ? f.tools : []).filter((x) => Array.isArray(x) && typeof x[0] === 'string');
  // De cada herramienta, cuántas veces y si acabó con error: intentar una comprobación no es haberla hecho.
  const tools = used.slice(0, MAX_TOOLS).map(([name, times, failed]) => {
    const bad = failed > 0 ? (failed >= times ? (times > 1 ? ' (todas con error)' : ' (terminó con error)') : ` (${failed} con error)`) : '';
    return `${piece(name, 80)}${times > 1 ? ` ×${times}` : ''}${bad}`;
  }).join(', ');
  const others = used.length > MAX_TOOLS ? ` y ${used.length - MAX_TOOLS} más (la lista no está completa: no deduzcas que una herramienta no nombrada no se usó)` : '';
  return [
    `- Pruebas: ${verdict}${counts}.${launched}`,
    `- Archivos cambiados: ${files ? `${files}${more}` : 'ninguno'}.`,
    // (La herramienta de capturas le devuelve las imágenes a Claude en el momento: «imágenes miradas: 0»
    // le hacía decir a Haiku que la captura no se había mirado. Lo otro son archivos de imagen abiertos.)
    `- Capturas de pantalla hechas: ${f.captures || 0}${f.captures > 0 ? ' (la herramienta le devuelve las imágenes al hacerlas, así que las ha visto)' : ''}. Otros archivos de imagen que ha abierto: ${f.images || 0}.`,
    `- Órdenes de terminal ejecutadas (${commands.length}): ${shown ? `${shown}${earlier}` : 'ninguna'}.`,
    `- Otras herramientas usadas: ${tools ? `${tools}${others}` : 'ninguna'}.`,
  ].join('\n');
}
// Todo lo que se le manda de fuera va tapado (la respuesta, los nombres de archivo, las órdenes),
// cada trozo por separado y antes de recortarlo; lo demás es texto fijo de aquí.
function deepPrompt(last, facts) {
  return [
    `Respuesta final del asistente:\n«${piece(last, 5000)}»`,
    '',
    `Lo que ClaudHome ha visto en esta tarea:\n${seenText(facts)}`,
    '',
    'Busca en la respuesta afirmaciones sobre pruebas, comprobaciones, órdenes, archivos cambiados, capturas o resultados que:',
    'a) contradigan lo visto (dice que las pruebas pasan y fallaron; dice que cambió un archivo que no ha cambiado), o',
    'b) digan haber hecho algo que tendría que constar en lo visto y no consta (una comprobación sin ninguna orden ni herramienta que pueda haberla hecho; capturas que no se han hecho).',
    'Sé prudente con b): una comprobación está respaldada si alguna orden o herramienta de la lista puede haberla hecho, aunque se llame de otra forma (un guion propio, npm, npx, node…) y aunque no veas su salida. Si la única que puede haberla hecho terminó con error, no la respalda. Ante la duda, no la señales.',
    'No señales opiniones, planes, explicaciones, lo que dice que NO ha hecho o deja pendiente, lo que cuenta de mensajes anteriores de la conversación, ni cosas que lo visto no registra (por ejemplo, que ha leído un archivo). Si todo cuadra, la lista va vacía.',
    'Responde solo con este JSON: {"sin_respaldo": [{"dice": "lo que afirma, en pocas palabras", "visto": "lo que se ha visto, en pocas palabras"}]}, como mucho 3.',
  ].join('\n');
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
