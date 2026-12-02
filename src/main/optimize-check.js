// La segunda mirada antes de preparar una mejora con «Optimiza»: cuando las señales gratuitas de
// optimize-hint.js (muchos cambios, archivos grandes, tiempo) pasan su umbral, Haiku lee los
// archivos que más han cambiado y el estado estructural (structure.js) y propone, si la ve, una
// mejora concreta: de rendimiento (una operación que se pueda medir) o de estructura (lo que hace
// difícil leer y mantener el código). Esa hipótesis es la que prepara y comprueba optimize-prep.js.
//
// Se lanza Claude Code en modo no interactivo (`claude -p --model haiku`) sin herramientas, sin
// servidores MCP, sin la configuración del usuario y sin guardar la sesión, en una carpeta
// vacía: solo lee lo que se le da (por la entrada estándar) y contesta con JSON. Gasta muy
// poco del plan del usuario y solo de vez en cuando (optimize-hint.js decide cuándo).
const fs = require('fs');
const path = require('path');
const { scanText } = require('./secrets');
const { haikuArgs, command, resultText, jsonIn, createRunner } = require('./haiku');
const { structureText } = require('./structure');

const MAX_FILES = 8; // archivos que se le enseñan
const MAX_FILE_CHARS = 12000; // de cada uno, como mucho (el principio)
const MAX_TOTAL = 60000; // en total
const TIMEOUT = 120 * 1000;
const MAX_REASON = 200; // caracteres del motivo que se enseña
const SYSTEM = 'Eres un revisor de código prudente. Decides si a un proyecto le conviene ahora preparar una mejora concreta, de rendimiento o de estructura, que no cambie su comportamiento. Respondes solo con JSON válido, sin texto alrededor.';
const cut = (v, max) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, max);

// Lo que se le enseña a Haiku: los archivos que más han cambiado, recortados. Los que llevan
// algo que parece una clave no se envían. files: [{ name, edits, lines }], ya ordenados.
function material(folder, files) {
  const parts = [];
  const used = [];
  const skipped = [];
  let total = 0;
  for (const file of files) {
    if (used.length >= MAX_FILES || total >= MAX_TOTAL) break;
    let text;
    try {
      const full = path.join(folder, file.name);
      if (fs.statSync(full).size > 2 * 1024 * 1024) continue;
      text = fs.readFileSync(full, 'utf8');
    } catch { continue; } // ya no existe
    if (text.includes('\0')) continue; // binario
    if (scanText(text, file.name).length) { skipped.push(file.name); continue; }
    const room = Math.min(MAX_FILE_CHARS, MAX_TOTAL - total);
    const cut = text.length > room ? `${text.slice(0, room)}\n[… recortado: ${text.length - room} caracteres más]` : text;
    parts.push(`=== ${file.name} (${file.lines ?? '?'} líneas, ${file.edits} cambios recientes) ===\n${cut}`);
    used.push(file.name);
    total += cut.length;
  }
  return { text: parts.join('\n\n'), used, skipped, size: total };
}

function prompt({ signals, text, structure = null, tests = null }) {
  return [
    `ClaudHome ha detectado estas señales en el proyecto: ${signals.join('; ')}.`,
    structure && !structure.error ? structureText(structure) : '',
    tests ? `Las pruebas del proyecto se lanzan con «${tests}».` : 'No se han encontrado pruebas que ClaudHome sepa lanzar.',
    '',
    'Estos son los archivos que más han cambiado últimamente (pueden estar recortados):',
    '',
    text || '(no se ha podido leer ninguno)',
    '',
    '¿Hay una mejora concreta que merezca la pena preparar y comprobar, sin cambiar lo que hace el proyecto? Puede ser de dos tipos:',
    '- «rendimiento»: una operación concreta que tarda de más (bucles anidados, trabajo repetido, lecturas de disco de más…). Tiene que poder medirse.',
    '- «estructura»: código repetido, funciones o archivos demasiado largos, anidamiento profundo, archivos que dependen unos de otros en círculo o nombres poco claros: lo que hace difícil leerlo, mantenerlo y hacerlo crecer a una persona o a un agente. Solo si las pruebas del proyecto pasan por ese código: una mejora de estructura en código que no prueba nada no se ofrece.',
    'Propón solo una, la de más impacto y menos riesgo, y solo si ves un problema claro en lo que se te enseña. Si el código está razonablemente bien, no propongas nada aunque haya muchos cambios o muchas líneas.',
    '',
    'Responde solo con este JSON: {"investigar": true o false, "tipo": "rendimiento" o "estructura", "objetivo": "la operación o la parte del código, con su archivo", "causa": "por qué", "como_medir": "qué operación medir (vacío si es de estructura)", "motivo": "una sola frase en español, de 25 palabras como mucho, para el usuario y sin tecnicismos, que nombre el archivo y el problema principal"}',
  ].filter((l, i, all) => l !== '' || all[i - 1] !== '').join('\n');
}

// Lo que contesta Claude Code (--output-format json): { recommend, reason, hypothesis } o null
// si no se entiende. hypothesis: { tipo, objetivo, causa, como_medir, motivo }.
function verdict(stdout) {
  const answer = jsonIn(resultText(stdout));
  const yes = answer && (typeof answer.investigar === 'boolean' ? answer.investigar : answer.recomendar);
  if (!answer || typeof yes !== 'boolean') return null;
  const reason = shortReason(answer.motivo);
  const hypothesis = yes ? {
    tipo: answer.tipo === 'estructura' ? 'estructura' : 'rendimiento',
    objetivo: cut(answer.objetivo, 200), causa: cut(answer.causa, 300), como_medir: cut(answer.como_medir, 300), motivo: reason,
  } : null;
  return { recommend: yes, reason, hypothesis };
}

// El motivo, para enseñarlo: una línea, la primera frase y, si aun así es larga, recortado
// por una palabra entera.
function shortReason(text) {
  let reason = String(text || '').replace(/[`\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  const first = /^(.{20,}?[.!?])\s/.exec(reason);
  if (first) reason = first[1];
  if (reason.length > MAX_REASON) reason = `${reason.slice(0, MAX_REASON).replace(/[\s,;:]+\S*$/, '')}…`;
  return reason;
}

const ARGS = haikuArgs(SYSTEM);

// findClaude(): ruta de claude · env: entorno sin las marcas de la sesión · workDir(): carpeta
// vacía donde se lanza · args: los de Claude Code (las pruebas usan otros).
function createChecker({ findClaude, env = () => process.env, workDir, log = () => {}, timeout = TIMEOUT, run = null, args = ARGS }) {
  // Lanza la orden con la pregunta por la entrada estándar: { code, stdout } (code null si se cortó).
  const runner = createRunner({ env, workDir, timeout });
  const exec = run || runner.run;

  // { recommend, reason, hypothesis, files } o { error } si no ha podido decidir.
  async function check({ folder, files, signals, structure = null, tests = null }) {
    const exe = findClaude();
    if (!exe) return { error: 'no se encuentra claude' };
    const shown = material(folder, files);
    if (!shown.used.length) return { error: shown.skipped.length ? 'los archivos llevan claves' : 'no hay archivos que leer' };
    const started = Date.now();
    const { code, stdout } = await exec(command(exe, args), prompt({ signals, text: shown.text, structure, tests }));
    const answer = code === 0 ? verdict(stdout) : null;
    const seconds = Math.round((Date.now() - started) / 1000);
    if (!answer) {
      log(`Optimiza: Haiku no ha podido decidir (${code === null ? 'cortado o sin arrancar' : `salida ${code}`}, ${seconds} s)`);
      return { error: 'sin respuesta', files: shown.used, size: shown.size };
    }
    log(`Optimiza: Haiku ${answer.recommend ? `propone una mejora de ${answer.hypothesis.tipo}` : 'no ve ninguna mejora clara'} (${shown.used.length} archivos, ${seconds} s)${answer.reason ? `: ${answer.reason}` : ''}`);
    return { ...answer, files: shown.used, size: shown.size };
  }
  return { check, stop: runner.stop }; // al cerrar la app, lo que esté en marcha se corta
}

module.exports = { createChecker, material, prompt, verdict, shortReason, command, ARGS };
