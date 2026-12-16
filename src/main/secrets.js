// Buena práctica para cualquier proyecto: avisar cuando hay una clave o contraseña escrita
// en un archivo que Claude acaba de editar.
//
// Una clave que llega a GitHub (o a cualquier copia del proyecto) hay que darla por robada
// aunque se borre después: queda en el historial. Cuando Claude edita un archivo, la app lo
// mira y, si encuentra algo con pinta de clave, se lo dice en ese momento para que la pase
// a un .env que git no suba y se lo cuente al usuario. Es un aviso, no un freno.
//
// - El aviso viaja en la respuesta al hook PostToolUse, como el de archivos que crecen.
// - Nunca se guarda ni se repite la clave: de cada una se recuerda solo una huella corta,
//   para no avisar dos veces de la misma clave en el mismo archivo.
// - Un .env es el sitio correcto para las claves: de él solo se avisa si git lo subiría.
// - Antes de una revisión de Codex (review.js) se comprueba lo que se le va a enviar: el
//   diff de lo que sigue git y los archivos nuevos que no deja fuera. Si lleva claves, o
//   no se ha podido comprobar todo, no se envía.
// - Como el de crecimiento, no ve lo que Claude cambia con comandos de la terminal.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { findGit, runGit, projectPrograms, readsEnvConfig } = require('./git');
const { norm } = require('./growth');
const { holdsSecret, endsInSecret, passwordName, ANYWHERE } = require('./secret-names');

const MAX_BYTES = 2 * 1024 * 1024; // un archivo mayor no se escribe a mano
const DEFAULT_BUDGET = 1500; // ms: el hook espera 2 s a la respuesta
const MAX_REMEMBERED = 50; // huellas recordadas por archivo
const MAX_DIFF = 20 * 1024 * 1024; // lo que se comprueba antes de una revisión de Codex
const MAX_UNTRACKED = 2000; // archivos nuevos como mucho (si hay más, no se comprueba: no se envía)

// Formatos conocidos de claves. `group`: el grupo con el valor secreto (si no, todo).
// `check`: lo que tiene que cumplir el valor (las claves de verdad mezclan letras y cifras;
// un identificador-en-minúsculas-largo no es una clave). `generic`: un nombre que suele
// llevar un secreto (password, api_key…) con un valor; se exige algo más para no confundir
// etiquetas, palabras sueltas o código con contraseñas. `files`: solo en esos archivos.
// `raw`: el valor no se compara con los de ejemplo (el contenido de una clave privada).
// Todos los tramos tienen límite: una línea muy larga (código minificado) no puede dejar
// colgado el proceso principal.
// `name`: el grupo con el nombre al que se da el valor; solo cuenta si ese nombre lleva un
// secreto (secret-names.js: por palabras, y sin los que solo hablan de él, como passwordSelector).
// `strict`: el nombre tiene que acabar en la palabra de la contraseña.
const mixed = (v) => /\d/.test(v) && /[a-z]/.test(v) && /[A-Z]/.test(v);
const hasDigit = (v) => /\d/.test(v);
// Una contraseña con espacios («Rio Azul 2026!»): pocas palabras y con alguna cifra (una frase no lo es).
const spaced = (v) => /\S\s+\S/.test(v) && /\d/.test(v) && v.trim().split(/\s+/).length <= 5;
const CODE = 'una contraseña o clave escrita en el código';
const PATTERNS = [
  { kind: 'una clave de Anthropic', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g, check: mixed },
  { kind: 'una clave de OpenAI', re: /\bsk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g, check: mixed },
  { kind: 'un token de GitHub', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/g, check: hasDigit },
  { kind: 'un token de GitLab', re: /\bglpat-[\w-]{20,}/g, check: hasDigit },
  { kind: 'un token de npm', re: /\bnpm_[A-Za-z0-9]{36,}/g, check: hasDigit },
  { kind: 'un token de Hugging Face', re: /\bhf_[A-Za-z0-9]{30,}/g, check: mixed },
  { kind: 'una clave de AWS', re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, check: hasDigit },
  { kind: 'una clave de Google', re: /\bAIza[0-9A-Za-z_-]{35}/g, check: hasDigit },
  { kind: 'un token de Slack', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, check: hasDigit },
  { kind: 'una dirección de Slack con su clave', re: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]{20,}/g, check: hasDigit },
  { kind: 'una clave de Stripe', re: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}/g, check: hasDigit },
  { kind: 'una clave de SendGrid', re: /\bSG\.[\w-]{16,}\.[\w-]{16,}/g, check: hasDigit },
  { kind: 'un token de sesión (JWT)', re: /\beyJ[\w-]{10,2000}\.[\w-]{10,4000}\.[\w-]{10,2000}/g, check: mixed },
  { kind: 'una clave privada', re: /-----BEGIN (?:[A-Z0-9]+ ){0,3}PRIVATE KEY(?: BLOCK)?-----(?:\s{0,4}(?:Version|Comment|Hash|Charset|Proc-Type|DEK-Info): [^\n]{0,200}\n){0,6}([A-Za-z0-9+/=\s]{40,400})/g, group: 1, raw: true, check: (v) => v.replace(/\s/g, '').length >= 40 },
  { kind: 'una contraseña dentro de una dirección de conexión', re: /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:@/'"`]{1,64}:([^\s@/'"`]{3,128})@/gi, group: 1 },
  { kind: 'un token de acceso', re: /\bBearer[ \t]{1,4}([A-Za-z0-9._~+/=-]{20,400})/g, group: 1, check: mixed },
  { kind: 'un token de npm', re: /:_authToken=([^\s"']{8,200})/g, group: 1 },
  // Una cadena de conexión: «…;Password=valor;…» (también AccountKey, de Azure)
  { kind: 'una contraseña dentro de una cadena de conexión', re: /(?<=[;"'])[ \t]{0,4}(?:password|pwd|accountkey|sharedaccesskey)[ \t]{0,4}=[ \t]{0,4}([^;"'\s]{6,200})(?=[;"'])/gi, group: 1, generic: true },
  // <add key="Password" value="…" />
  { kind: 'una contraseña o clave escrita en la configuración', re: /\b(?:key|name)=(["'])([\w.:-]{1,120})\1[ \t]{1,8}value=(["'])([^"'\s]{6,200})\3/gi, name: 2, group: 4, generic: true },
  // ConvertTo-SecureString "…" (PowerShell) y mysql -pclave
  { kind: CODE, re: /\bConvertTo-SecureString[ \t]{1,8}(?:-String[ \t]{1,8})?(["'])([^"'\n]{6,200})\1/gi, group: 2, generic: true },
  { kind: CODE, re: /\b(?:mysql\w{0,12}|mariadb[\w-]{0,12})(?:\.exe)?["']?[ \t](?:[^|;&\n]{0,300}?[ \t])?-p([^\s"'-][^\s"']{5,199})/g, group: 1, generic: true },
  // nombre = "valor" (también nombre: 'valor', "nombre": "valor", nombre => "valor")
  { kind: CODE, re: /(?<![\p{L}\p{N}_.-])([\p{L}\p{N}_.-]{1,120})["']?[ \t]{0,8}(?::|=>|=)[ \t]{0,8}(["'`])([^"'`\s]{6,200})\2/giu, name: 1, group: 3, generic: true, labels: true },
  // …y con espacios en el valor, solo si el nombre es el de una contraseña
  { kind: CODE, re: /(?<![\p{L}\p{N}_.-])([\p{L}\p{N}_.-]{1,120})["']?[ \t]{0,8}(?::|=>|=)[ \t]{0,8}(["'`])([^"'`\n]{6,80})\2/giu, name: 1, strict: true, group: 3, generic: true, check: spaced },
  // NOMBRE=valor en un .env o en un guion (export, set, $env:)
  { kind: CODE, re: /^[ \t]{0,40}(?:export[ \t]{1,8}|set[ \t]{1,8}|\$env:)?([A-Za-z0-9_]{1,120})[ \t]{0,8}=[ \t]{0,8}([^\s"'`#<>]{6,200})(?:[ \t]+#[^\n]*)?[ \t]*$/gim, name: 1, group: 2, generic: true, legacy: /PASSWORD|PASSWD|PWD|SECRET|TOKEN|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY/i },
  // nombre: valor sin comillas, en archivos de configuración (YAML, INI, TOML…)
  { kind: 'una contraseña o clave escrita en la configuración', re: /^[ \t-]{0,40}([\p{L}\p{N}_.-]{1,120})[ \t]{0,8}:[ \t]{0,8}([^\s"'`#<>]{6,200})(?:[ \t]+#[^\n]*)?[ \t]*$/gimu, name: 1, group: 2, generic: true, files: /\.(ya?ml|ini|conf|cfg|properties|toml)$/i },
];
// ¿Vale el nombre al que se da el valor? (Sin grupo de nombre, el propio patrón ya lo dice.)
// (legacy: lo que ese patrón reconocía antes en cualquier parte del nombre; en un .env, también TOKEN.)
const named = ({ name, strict, legacy }, m) => !name || (strict ? endsInSecret(m[name] || '') : holdsSecret(m[name] || '', legacy || ANYWHERE));

// Valores de ejemplo, plantillas y referencias a variables: no son claves de verdad.
const PLACEHOLDER = /example|ejemplo|sample|muestra|dummy|fake|placeholder|changeme|c[aá]mbiame|redacted|xxx|\*\*\*|\.\.\.|\$\{[^}]*\}|\{\{|\}\}|<[^>]*>|^\$[A-Za-z_]\w*$|%[A-Za-z_]\w*%|%[sd(]|^(?:your|tu)[_-]/i;
// Un valor que es solo el nombre del campo («password», «api_key», «db_password_here»).
const NAME_ONLY = /^(?:(?:my|mi|the)[_-]?)?(?:db[_-]?|database[_-]?)?(?:password|passwd|pwd|contrase(?:ñ|n)a|secret|token|api[_-]?key|access[_-]?key|auth[_-]?token|client[_-]?secret|private[_-]?key|clave)(?:[_-]?(?:here|aqu[ií]))?$/i;
const REPEATED = /(.)\1{5,}/;
// El abecedario seguido («abcdefghij», diez letras o más) en un valor largo, de token: un relleno,
// como una letra repetida. Una clave de verdad, al azar, no lo lleva. (Las cifras seguidas no
// cuentan: el número de un bot de Telegram puede llevar «12345678»; ni un valor corto, que puede
// ser una contraseña mala, pero de verdad.)
function sequential(value, run = 10) {
  if (value.length < 20) return false;
  let n = 1;
  for (let i = 1; i < value.length; i += 1) {
    const a = value.charCodeAt(i - 1) | 32; // (mayúsculas y minúsculas, igual)
    const b = value.charCodeAt(i) | 32;
    const same = /[a-z]/i.test(value[i - 1]) && /[a-z]/i.test(value[i]); // solo letras: «12345678» puede ser parte de un identificador de verdad
    n = same && b === a + 1 ? n + 1 : 1;
    if (n >= run) return true;
  }
  return false;
}
// Código, no un valor: una llamada, un índice, una ruta de objeto (config.clave) o el final
// de una expresión.
const CODE_LIKE = /[()[\]]|[;,]$|^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/;

// Una etiqueta, no un valor: dos o tres palabras en minúsculas unidas por guiones, puntos o barras
// («required-string», «login.forgot-password»). Solo se mira en valores entre comillas del código
// (`labels`): en un .env o en la configuración todo valor es un dato, y una contraseña puede ser
// varias palabras («olmo-cobre-luna-nube»); con cuatro o más, también en el código.
const WORDS_ONLY = /^\p{Ll}+(?:[-._/]\p{Ll}+)+$/u;
// …salvo que sea un token: el prefijo de uno conocido («ghp_», «npm_», «sk_»…) y 20 letras o más, o
// una «palabra» larga casi sin vocales, como las letras al azar (un nombre técnico largo de verdad,
// «paymentrequestupdateevent», tiene las suyas: un 40 %; unas letras al azar, cerca del 20 %).
const TOKEN_PREFIX = /^(?:gh[pousr]|github|npm|sk|rk|pk|hf|glpat|xox[abposr]|sg|shp(?:at|ss|ca))$/;
const randomWord = (w) => w.length >= 16 && (w.match(/[aeiouáéíóú]/g) || []).length / w.length < 0.28;
const tokenLike = (words) => (TOKEN_PREFIX.test(words[0]) && words.slice(1).join('').length >= 20) || words.some(randomWord);

const DATA_FILE = /[.](?:ya?ml|ini|conf|cfg|properties|toml|env|json)$/i;

// data: el valor viene de un archivo de datos (un .env, la configuración): allí no hay código, así
// que unos paréntesis o un punto no lo descartan.
function plausible(value, generic, labels = false, data = false) {
  if (PLACEHOLDER.test(value) || NAME_ONLY.test(value) || REPEATED.test(value) || sequential(value)) return false;
  if (!generic) return true;
  if (!data && CODE_LIKE.test(value)) return false;
  if (labels && WORDS_ONLY.test(value)) {
    const words = value.split(/[-._/]/);
    if (words.length <= 3 && !tokenLike(words)) return false;
  }
  // Una palabra corta («Bearer», «basic») o un número corto (un puerto, un plazo) no es una contraseña.
  if (!/[^A-Za-z]/.test(value) && value.length < 16) return false;
  if (/^\d+$/.test(value) && value.length < 12) return false;
  return true;
}

const fingerprint = (kind, value) => crypto.createHash('sha256').update(`${kind}\n${value}`).digest('hex').slice(0, 12);

// Lo que parece una clave en un texto: [{ kind, line, fp }], sin el valor. Una por huella.
// file: nombre del archivo (algunos patrones solo valen para ciertos tipos).
function scanText(input, file = '', { allPatterns = false } = {}) {
  const out = [];
  const seen = new Set();
  const covered = []; // [inicio, fin) de los valores ya encontrados
  if (typeof input !== 'string' || !input) return out;
  // Un byte nulo no esconde lo demás (antes se daba por binario y no se miraba: lo vio la auditoría del
  // 2026-12-16): se quita y se mira el resto.
  if (input.includes('\0')) input = input.replace(/\0/g, '');
  if (!input) return out;
  const name = typeof file === 'string' ? file : ''; // puede venir sin nombre (un texto suelto)
  const dataFile = Boolean(name) && (isEnvFile(name) || DATA_FILE.test(name)); // allí todo valor es un dato, también entre comillas
  const text = input.replace(/\r\n?/g, '\n'); // saltos de Windows: «$» es el final de la línea
  for (const pattern of PATTERNS) {
    const { kind, re, group, generic, check, files, raw, labels } = pattern;
    if (files && !files.test(file) && !allPatterns) continue; // en un texto libre (una pregunta, un plan), todos
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) && out.length < 20) {
      const value = group ? m[group] : m[0];
      if (!named(pattern, m) || (!raw && !plausible(value, generic, labels && !dataFile && !passwordName(m[pattern.name] || ''), dataFile)) || (check && !check(value))) continue;
      const start = m.index + m[0].indexOf(value);
      if (covered.some(([a, b]) => start < b && start + value.length > a)) continue; // ya contada
      const fp = fingerprint(kind, raw ? value.replace(/\s/g, '') : value);
      if (seen.has(fp)) continue;
      seen.add(fp);
      covered.push([start, start + value.length]);
      out.push({ kind, line: text.slice(0, start).split('\n').length, fp });
    }
  }
  return out.sort((a, b) => a.line - b.line);
}

// Una clave privada se tapa entera: hasta su final, esté como esté (con cabeceras, en una línea de
// un JSON, en los cambios de un archivo…). Si está cortada o su final queda muy lejos, mientras
// parezca una clave. El texto se recorre una sola vez, por grande que sea.
const KEY_START = /-----BEGIN [A-Z0-9 ]{0,30}PRIVATE KEY(?: BLOCK)?-----/g;
const KEY_END = /-----END [A-Z0-9 ]{0,30}PRIVATE KEY(?: BLOCK)?-----/g;
const KEY_MAX = 40000;
// Lo que hay entre sus trozos: espacios y saltos (también escritos: «\n») y el «+» o «-» de una línea
// en los cambios de un archivo. Solo el último trozo puede ser corto.
const KEY_HEADER = /(?:\s|\\[nrt]|(?<=\n)[-+])*(?:Proc-Type|DEK-Info|Version|Comment|Hash|Charset): [^\r\n\\]{0,200}/y;
const KEY_PART = /(?:\s|\\[nrt]|(?<=\n)[-+])*([A-Za-z0-9+/=]+)/y;
const KEY_PART_MIN = 16;

// Hasta dónde llega lo que parece una clave sin final que empieza en `from`.
function looksLikeKey(text, from) {
  let to = from;
  KEY_HEADER.lastIndex = from;
  while (KEY_HEADER.test(text)) to = KEY_HEADER.lastIndex;
  KEY_PART.lastIndex = to;
  for (let m = KEY_PART.exec(text); m; m = KEY_PART.exec(text)) {
    to = KEY_PART.lastIndex;
    if (m[1].length < KEY_PART_MIN) break;
  }
  return to;
}

function maskPrivateKeys(text) {
  const starts = [...text.matchAll(KEY_START)].map((m) => [m.index, m.index + m[0].length]);
  const ends = starts.length ? [...text.matchAll(KEY_END)].map((m) => m.index) : [];
  let out = '';
  let done = 0; // hasta dónde está ya en `out`
  let next = 0; // el siguiente final
  starts.forEach(([, from], i) => {
    while (next < ends.length && ends[next] < from) next += 1;
    const limit = Math.min(from + KEY_MAX, i + 1 < starts.length ? starts[i + 1][0] : text.length);
    const to = next < ends.length && ends[next] <= limit ? ends[next] : looksLikeKey(text, from);
    if (to - from < 40) return; // solo se habla de ella
    out += `${text.slice(done, from)}****`;
    done = to;
  });
  return out + text.slice(done);
}

// El texto con lo que parece una clave tapado («****»), con los mismos patrones que scanText.
// Para lo que se le pasa a otro modelo (el panel «Actividad», narrator.js; las fichas del contexto…).
const REPEAT_MIN = 10; // letras a partir de las cuales una clave encontrada se tapa en todo el texto
function maskSecrets(input) {
  if (typeof input !== 'string' || !input) return '';
  const text = maskPrivateKeys(input);
  // Todo se busca en el texto tal cual y se tapa al final, de una vez: si se fuera tapando patrón a
  // patrón, una clave dentro de otra (una contraseña que acaba como un token) dejaría la de fuera a
  // medias, porque el siguiente patrón ya vería «****» en su valor.
  const found = []; // [inicio, fin) de cada valor
  for (const pattern of PATTERNS) {
    const { re, group, generic, check, raw } = pattern;
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (!m[0]) { re.lastIndex += 1; continue; }
      const value = group ? m[group] : m[0];
      // (Sin mirar si es una etiqueta: aquí no se sabe de qué archivo viene y, ante la duda, se tapa.)
      if (typeof value !== 'string' || !value || !named(pattern, m) || (!raw && !plausible(value, generic)) || (check && !check(value))) continue;
      // En todos los sitios de lo encontrado (la asignación y, si lo repite, su comentario).
      for (let at = m[0].indexOf(value); at >= 0; at = m[0].indexOf(value, at + value.length)) found.push([m.index + at, m.index + at + value.length]);
    }
  }
  if (!found.length) return text;
  // Una clave ya encontrada se tapa también donde se repite suelta (en un comentario, en un ejemplo
  // de uso). Solo las largas: una corta o corriente («admin») dejaría el texto lleno de asteriscos.
  for (const value of new Set(found.map(([from, to]) => text.slice(from, to)).filter((v) => v.length >= REPEAT_MIN))) {
    for (let at = text.indexOf(value); at >= 0; at = text.indexOf(value, at + value.length)) found.push([at, at + value.length]);
  }
  found.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let out = '';
  let done = 0;
  for (const [from, to] of found) {
    if (from >= done) out += `${text.slice(done, from)}****`; // (si se pisa con el anterior, ya está tapado: solo se alarga)
    done = Math.max(done, to);
  }
  return out + text.slice(done);
}

// .env, .env.local, .env.production… (no las plantillas: .env.example, .env.sample…).
const isEnvFile = (file) => /^\.env(\..+)?$/i.test(path.basename(file)) && !/\.(example|sample|template|dist|defaults?)$/i.test(file);

// ¿Está la carpeta dentro de un repositorio git? (una carpeta o archivo .git en ella o en
// alguna superior; sin lanzar git).
function insideGitRepo(dir) {
  let current = path.resolve(dir);
  for (;;) {
    if (fs.existsSync(path.join(current, '.git'))) return true;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

// ¿Lo deja git fuera (.gitignore)? true, false o null si no se sabe (sin git, fuera de un
// repositorio…). Un archivo ya confirmado no está «fuera», aunque .gitignore lo nombre.
async function isIgnored(full) {
  const { ok, code } = await runGit(['check-ignore', '-q', '--', full], { cwd: path.dirname(full), timeout: 5000 });
  if (ok) return true;
  return code === 1 ? false : null;
}


// Texto de un archivo: UTF-8 o UTF-16 (lo que escribe PowerShell 5 con «>»), según su
// marca o por sus ceros alternos. null si es binario.
function decodeText(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  const be = (start) => { const b = Buffer.from(buf.subarray(start, start + ((buf.length - start) & ~1))); b.swap16(); return b.toString('utf16le'); };
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return be(2);
  if (!buf.includes(0)) return buf.toString('utf8');
  const n = Math.min(buf.length, 4096) & ~1;
  let odd = 0;
  let even = 0;
  for (let i = 0; i < n; i += 1) if (buf[i] === 0) { if (i % 2) odd += 1; else even += 1; }
  if (odd > n / 4 && even === 0) return buf.toString('utf16le');
  if (even > n / 4 && odd === 0) return be(0);
  return null;
}

// Lo que parece una clave en el contenido de un archivo, sea texto o no: si no se puede leer como texto
// (un NUL en cualquier parte basta para que decodeText lo tome por binario), se miran sus bytes tal cual,
// para que un NUL no deje pasar una clave hacia Codex u OpenRouter.
function scanBuffer(buf, file = '', options) {
  const decoded = decodeText(buf);
  return scanText(decoded !== null ? decoded : buf.toString('latin1'), file, options);
}

async function readText(full) {
  const st = await fs.promises.stat(full);
  if (!st.isFile() || st.size > MAX_BYTES) return null;
  return decodeText(await fs.promises.readFile(full));
}

class Secrets {
  // store: el guardado de la app (clave «secretWarnings»); log(texto): registro de la app.
  constructor({ store, log }) {
    this.store = store;
    this.log = log || (() => {});
  }

  // Claude acaba de editar `file` en el proyecto `project`. Devuelve el aviso para Claude,
  // o null. base: carpeta para resolver una ruta relativa; budget: ms como mucho (si se
  // pasa, no se avisa ni se anota: el aviso ya no llegaría).
  // defer: devuelve { notice, commit } y no anota nada hasta commit() (cuando el aviso
  // de verdad llega a Claude).
  async edited(project, file, { base = null, budget = DEFAULT_BUDGET, defer = false } = {}) {
    if (!project || typeof file !== 'string' || !file) return null;
    const deadline = Date.now() + budget;
    const full = path.resolve(base || project, file);
    if (/[\\/](?:\.git|node_modules)[\\/]/i.test(full)) return null;
    let text;
    try { text = await readText(full); } catch { return null; }
    if (text === null) return null;
    let notice;
    let key;
    let fresh;
    if (isEnvFile(full)) {
      // El sitio de las claves: solo hay que avisar si git lo subiría.
      if (!scanText(text, full).length || !insideGitRepo(path.dirname(full)) || (await isIgnored(full)) !== false) return null;
      fresh = [{ fp: 'gitignore' }];
      key = this.keyFor(project, full);
      if (this.remembered(project, key).includes('gitignore')) return null;
      notice = [
        `ClaudHome · buenas prácticas: el archivo ${full} guarda claves o contraseñas, pero git no lo deja fuera: se subiría con ellas a GitHub.`,
        `Añade su nombre (${path.basename(full)}, o .env* para todos) al .gitignore del proyecto; si ya estaba confirmado en git, sácalo del repositorio con «git rm --cached» sin borrarlo del disco.`,
        'Díselo al usuario en una o dos frases, sin escribir nunca las claves en tus respuestas.',
      ].join(' ');
    } else {
      const found = scanText(text, full);
      if (!found.length) return null;
      key = this.keyFor(project, full);
      const known = this.remembered(project, key);
      fresh = found.filter((f) => !known.includes(f.fp));
      if (!fresh.length) return null;
      const kinds = [...new Set(fresh.map((f) => f.kind))];
      const lines = [...new Set(fresh.map((f) => f.line))];
      notice = [
        `ClaudHome · buenas prácticas: en el archivo ${full} hay lo que parece ${kinds.join(', ')} (línea${lines.length > 1 ? 's' : ''} ${lines.join(', ')}).`,
        'Una clave o contraseña escrita en el código acaba en GitHub y en cualquier copia del proyecto, y entonces hay que darla por robada aunque se borre después.',
        'Pásala ya a una variable de entorno o a un archivo .env que git no suba (comprueba que .env está en .gitignore) y léela desde el código por su nombre, para que todo siga funcionando igual.',
        'Que el usuario te haya dado la clave no significa que quiera tenerla escrita en el código: hazlo aunque te la haya dado él.',
        'Déjala como está solo si es un valor de ejemplo o falso, o si el usuario te ha pedido expresamente que quede escrita en ese archivo.',
        'En cualquier caso, cuéntaselo al usuario en una o dos frases y no escribas nunca la clave en tus respuestas.',
        'No volverás a recibir este aviso por esta misma clave en este archivo.',
      ].join(' ');
    }
    if (Date.now() > deadline) {
      this.log(`buenas prácticas: revisar si ${full} tiene claves ha tardado demasiado; se deja para la próxima edición`);
      return null;
    }
    const commit = () => {
      this.remember(project, key, fresh.map((f) => f.fp));
      this.log(`buenas prácticas: posible clave en ${full}: se avisa a Claude`);
    };
    if (defer) return { notice, commit };
    commit();
    return notice;
  }

  // Lo que vería Codex al revisar los cambios sin confirmar del repositorio de `cwd`.
  reviewInput(cwd, signal) { return reviewInput(cwd, signal, { keepText: true }); } // con el texto, para el escudo (review.js)

  keyFor(project, full) {
    const p = norm(project);
    return norm(full).startsWith(`${p}/`) ? norm(full).slice(p.length + 1) : norm(full);
  }

  remembered(project, key) {
    const all = this.store.get('secretWarnings', {});
    return ((all[norm(project)] || {})[key]) || [];
  }

  remember(project, key, fps) {
    const all = { ...this.store.get('secretWarnings', {}) };
    const mine = { ...(all[norm(project)] || {}) };
    mine[key] = [...new Set([...(mine[key] || []), ...fps])].slice(-MAX_REMEMBERED);
    all[norm(project)] = mine;
    this.store.set('secretWarnings', all);
  }
}

// Un diff de git, por archivos: [[ruta, texto]], sin las marcas de línea (+, -, espacio)
// para que los patrones que miran el principio de la línea funcionen igual.
function splitDiff(text) {
  const parts = [];
  let current = null;
  let inHunk = false; // las cabeceras (---, +++, index…) van antes del primer @@
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/\r$/, '');
    const head = /^diff --git a\/.* b\/(.*)$/.exec(line);
    if (head) { current = [head[1].replace(/^"|"$/g, ''), [], false]; parts.push(current); inHunk = false; continue; }
    if (!current) continue;
    if (line.startsWith('@@')) {
      inHunk = true;
      const context = line.replace(/^@@[^@]*@@ ?/, ''); // la línea de la función que contiene el cambio
      if (context) current[1].push(context);
      continue;
    }
    if (!inHunk && /^Binary files /.test(line)) { current[2] = true; continue; }
    if (inHunk && /^[+\- ]/.test(line)) current[1].push(line.slice(1)); // también «------BEGIN…» borrado
  }
  // [ruta, texto], y [ruta, '', true] si git lo trata como binario.
  return parts.map(([file, lines, binary]) => (binary ? [file, lines.join('\n'), true] : [file, lines.join('\n')]));
}

// Lo que verá Codex en una revisión de cambios sin confirmar (`--uncommitted`): el diff de
// lo que sigue git, preparado o no (también las líneas borradas), y los archivos nuevos que
// git no deja fuera. Devuelve { ok, files }: ok = false si no se ha podido comprobar todo
// (sin git, demasiado grande, un archivo que no se puede leer…), y files, los que llevan
// algo con pinta de clave (rutas relativas a la raíz del repositorio).
// Si el propio proyecto define programas que git ejecutaría al comparar, no se compara: se
// devuelve cuáles (programs), o cannotCheck si no se ha podido mirar o si el git de Codex iría
// sin protecciones (readsEnv). Con keepText, devuelve también `text`: el diff y los archivos nuevos tal
// como se han comprobado (lo que se le enviaría al escudo, review.js), o null si pasa de TEXT_MAX.
// Los demás filtros (los del
// usuario y Git LFS) se aplican: el diff tiene que ser el que verá Codex.
const TEXT_MAX = 1024 * 1024;
async function reviewInput(cwd, signal = null, { readsEnv = readsEnvConfig, keepText = false } = {}) {
  if (!findGit()) return { ok: false, files: [] };
  const stopped = () => Boolean(signal && signal.aborted);
  const run = async (args, where) => {
    if (stopped()) return null;
    const config = ['core.quotepath=off', 'diff.noprefix=false', 'diff.mnemonicPrefix=false', 'diff.relative=false'];
    const { ok, stdout } = await runGit(args, { cwd: where, config, timeout: 30000, maxBuffer: MAX_DIFF, signal });
    return ok ? stdout : null;
  };
  const cancelled = (files = []) => ({ ok: false, files, aborted: true });
  const top = await run(['rev-parse', '--show-toplevel'], cwd);
  if (stopped()) return cancelled();
  if (top === null) return { ok: false, files: [] };
  const root = path.resolve(top.trim());
  const own = await projectPrograms(root, { signal });
  if (stopped()) return cancelled();
  if (own.found.length) return { ok: false, files: [], programs: own.found };
  if (!own.ok || !(await readsEnv({ signal }))) return stopped() ? cancelled() : { ok: false, files: [], cannotCheck: true };
  // Lo preparado (frente a lo confirmado) y lo no preparado (frente a lo preparado), por
  // separado: una clave preparada y luego borrada de la copia de trabajo sigue en lo preparado.
  const diffArgs = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/'];
  const diffs = [await run([...diffArgs, '--cached'], root), await run(diffArgs, root)];
  if (stopped()) return cancelled();
  if (diffs.some((d) => d === null)) return { ok: false, files: [] };
  const risky = new Set();
  // Lo que git trata como binario puede ser texto en UTF-16 (scripts de PowerShell): se lee
  // la versión preparada (git cat-file, sin filtros) o la de la copia de trabajo.
  const readBlob = async (spec) => {
    const { ok, stdout } = await runGit(['cat-file', 'blob', spec], { cwd: root, timeout: 30000, maxBuffer: MAX_BYTES + 1, encoding: 'buffer', signal });
    return ok ? stdout : null;
  };
  let tracked = 0;
  let lines = 0; // líneas cambiadas (y las de los archivos nuevos)
  const paths = new Set(); // archivos que cambian
  for (const [which, diff] of [['cached', diffs[0]], ['work', diffs[1]]]) {
    const parts = splitDiff(diff);
    if (diff.trim() && !parts.length) return { ok: false, files: [] }; // un formato que no se entiende: sin comprobar
    tracked += parts.length;
    // Las líneas añadidas o quitadas (sin las cabeceras «--- a/…» y «+++ b/…»).
    lines += (diff.match(/^[+-](?!\+\+ |-- )/gm) || []).length;
    for (const [rel, text, binary] of parts) {
      paths.add(rel);
      if (!binary) { if (scanText(text, rel).length) risky.add(rel); continue; }
      let buf;
      if (which === 'cached') buf = await readBlob(`:${rel}`);
      else { try { const st = await fs.promises.stat(path.join(root, rel)); if (st.size <= MAX_BYTES) buf = await fs.promises.readFile(path.join(root, rel)); else return { ok: false, files: [...risky] }; } catch { continue; } } // borrado: nada que leer
      if (stopped()) return cancelled([...risky]);
      if (buf === null) continue; // borrado del índice
      if (scanBuffer(buf, rel).length) risky.add(rel);
    }
  }
  const kept = keepText ? [diffs[0], diffs[1]].filter((d) => d.trim()) : null;
  const listed = await run(['ls-files', '--others', '--exclude-standard', '-z'], root);
  if (listed === null) return { ok: false, files: [] };
  const untracked = listed.split('\0').filter(Boolean);
  if (untracked.length > MAX_UNTRACKED) return { ok: false, files: [...risky] };
  for (const rel of untracked) {
    if (stopped()) return cancelled([...risky]);
    const full = path.join(root, rel);
    let text;
    try {
      const st = await fs.promises.stat(full);
      if (!st.isFile()) continue;
      const head = Buffer.alloc(Math.min(8192, st.size));
      const fh = await fs.promises.open(full, 'r');
      try { await fh.read(head, 0, head.length, 0); } finally { await fh.close(); }
      if (decodeText(head) === null) {
        // Binario: no se cuenta como texto, pero se miran sus bytes (si no es enorme) por si lleva una clave.
        if (st.size <= MAX_BYTES && scanBuffer(await fs.promises.readFile(full), rel).length) risky.add(rel);
        continue;
      }
      if (st.size > MAX_BYTES) return { ok: false, files: [...risky] }; // texto enorme: no se ha podido comprobar
      const buf = await fs.promises.readFile(full);
      text = decodeText(buf);
      // Un NUL más adelante: no es texto para enviar, pero tampoco se da por limpio sin mirarlo.
      if (text === null) { if (scanBuffer(buf, rel).length) risky.add(rel); continue; }
    } catch {
      return { ok: false, files: [...risky] };
    }
    paths.add(rel);
    if (kept) kept.push(`=== archivo nuevo: ${rel.replace(/\\/g, '/')}\n${text}`);
    lines += text.split('\n').length;
    if (scanText(text, rel).length) risky.add(rel);
  }
  // Sin nada que revisar (Claude ya lo ha confirmado o deshecho): no se lanza Codex.
  if (!tracked && !untracked.length) return { ok: true, files: [], empty: true };
  const text = kept ? kept.join('\n') : undefined;
  return { ok: true, files: [...risky], lines, paths: [...paths], ...(kept ? { text: text.length > TEXT_MAX ? null : text } : {}) };
}

module.exports = { Secrets, scanText, scanBuffer, maskSecrets, isEnvFile, splitDiff, reviewInput, decodeText };
