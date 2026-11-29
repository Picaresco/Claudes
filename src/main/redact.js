// Tapa contraseñas, tokens y claves en comandos, direcciones y datos antes de enseñarlos o
// guardarlos en el «Log» (netlog.js). Ante la duda, tapa: de más solo se pierde un detalle del
// registro. Se llama con el texto entero y se recorta después: de una clave cortada por la mitad
// ya no se sabe que lo era.
// Además de lo que reconoce secrets.js (al final), sabe qué nombres llevan un secreto
// (DB_PASSWORD=…, "apiKey": "…", --client-secret …) y cómo se escriben las contraseñas en los
// programas corrientes (mysql -p…, plink -pw …, net use…).
const { maskSecrets } = require('./secrets');

const HIDDEN = '****';

// ¿Lleva un secreto lo que tiene este nombre? Se mira por palabras (DB_PASSWORD, apiToken,
// client-secret) o por cómo acaba una (PGPASSWORD): así, «max_tokens», «tokenizer» o «bypass» no.
const SECRET_WORDS = new Set(['password', 'passwd', 'pwd', 'pass', 'passphrase', 'contraseña', 'contrasena', 'clave', 'token', 'secret', 'secreto', 'apikey', 'community']);
const SECRET_END = /(?:password|passwd|passphrase|secret|apikey|accesstoken|authtoken)$/;
const SECRET_KEYS = /\b(?:api|access|account|private|client|auth|encryption|signing|storage|master|shared|subscription|license) key\b/;
const ABOUT_IT = new Set(['stdin', 'file', 'path', 'name', 'length', 'type', 'count', 'policy', 'expires']); // PASSWORD_FILE, --password-stdin…
function isSecretName(name) {
  const words = name.replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (ABOUT_IT.has(words[words.length - 1])) return false;
  return words.some((word) => SECRET_WORDS.has(word) || SECRET_END.test(word)) || SECRET_KEYS.test(words.join(' '));
}

// Un valor: entre comillas escapadas (\"…\"), entre comillas (aunque no se cierren) o suelto. En
// un JSON dentro de otro, una comilla del propio valor lleva más barras que las que lo cierran
// (\"ab\\\"cd\"): solo cierra la que lleva las mismas; si no la hay, se tapa todo lo que sigue.
const VALUE = /(\\+)(["'])(?:[\s\S]{0,4000}?(?<!\\)\1\2|[\s\S]{0,4000})|"(?:[^"\\]|\\[\s\S])*"?|'(?:[^'\\]|\\[\s\S])*'?|[^\s&;|<>'"]+/y;

// Tapa el valor que sigue a cada `prefix`. Si no lo lleva, se sigue mirando justo detrás del
// prefijo: lo que parece un valor puede ser otro nombre (--from-literal=password=…).
function hideAfter(text, prefix, wanted = () => true) {
  let out = '';
  let from = 0;
  let m;
  prefix.lastIndex = 0;
  while ((m = prefix.exec(text))) {
    const start = m.index + m[0].length;
    VALUE.lastIndex = start;
    if (!wanted(m) || !VALUE.test(text)) continue;
    out += text.slice(from, start) + HIDDEN;
    from = VALUE.lastIndex;
    prefix.lastIndex = from;
  }
  return out + text.slice(from);
}

// nombre=valor, "nombre": "valor", nombre => valor (con las comillas escapadas o sin escapar)
const ASSIGN = /(?<![\p{L}\p{N}_.-])-{0,2}([\p{L}_][\p{L}\p{N}_.-]{0,80})\\*["'`]?[ \t]*(?:=>|[=:])[ \t]*/gu;
// --nombre valor, -Nombre valor
const FLAG = /(?<![\p{L}\p{N}_./-])--?(\p{L}[\p{L}\p{N}_-]{0,80})[ \t]+(?!-)/gu;
// Cómo se pasa la contraseña en cada programa (hasta 300 caracteres dentro de la misma orden).
const PROGRAMS = [
  /\b(?:mysql\w*|mariadb[\w-]*|7z\w?)(?:\.exe)?["']?(?=\s)[^|;&\n]{0,300}?\s-p(?=[^\s-])/g,
  /\s-pw\s+/g, // plink, pscp, psftp
  /\b(?:docker|podman|helm|nerdctl|oras)(?:\.exe)?\b[^|;&\n]{0,200}?\slogin\b[^|;&\n]{0,300}?\s-p[\s=]+/g,
  /\b(?:psexec\w*|sshpass)(?:\.exe)?\b[^|;&\n]{0,300}?\s-p\s*/gi,
  /\bredis-cli(?:\.exe)?\b[^|;&\n]{0,300}?\s-a\s+/g,
  /\b(?:sqlcmd|bcp|osql|unzip|zip)(?:\.exe)?\b[^|;&\n]{0,300}?\s-P\s*/g,
  /\s-U\s+["']?[^\s%"']{1,80}%/g, // smbclient -U usuario%clave
  /\bnet(?:\.exe)?\s+use\s+(?:(?:\*|[a-z]:)\s+)?(?:"\\\\[^"\n]{1,300}"|\\\\\S{1,300})\s+(?![/*])/gi,
  /\bschtasks(?:\.exe)?\b[^|;&\n]{0,300}?\s\/rp\s+/gi,
  /\bConvertTo-SecureString\s+(?:-String\s+)?(?=["'])/gi,
];

function redact(input) {
  let text = String(input || '')
    // Una clave privada, entera (o hasta donde llegue el texto)
    .replace(/(-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----)[\s\S]*?(?:-----END [A-Z ]{0,30}PRIVATE KEY-----|$)/g, `$1 ${HIDDEN}`)
    // Credenciales en una dirección: https://usuario:clave@servidor, https://token@servidor
    .replace(/\b([a-z][\w+.-]{0,20}:\/\/)[^\s/:@'"]*:[^\s/@'"]+@/gi, `$1${HIDDEN}:${HIDDEN}@`)
    .replace(/\b([a-z][\w+.-]{0,20}:\/\/)[^\s/:@'"]{20,}@/gi, `$1${HIDDEN}@`)
    // Cabeceras Authorization y Cookie, y tokens Bearer/Basic
    .replace(/(authorization\\*["']?\s*[:=]\s*\\*["']?)(?:(bearer|basic|token|digest)\s+)?[^"'\\\n]+/gi, (_m, head, scheme) => `${head}${scheme ? `${scheme} ` : ''}${HIDDEN}`)
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, `$1 ${HIDDEN}`)
    .replace(/\b(cookie\s*:\s*)[^"'\n]+/gi, `$1${HIDDEN}`)
    // Parámetros de una dirección: enteros, hasta «&» (pueden llevar «;», «|», «#»…). También los
    // que se llaman de una forma que en otro sitio no diría nada.
    .replace(/([?&#])([\p{L}_][\p{L}\p{N}_.-]{0,80})=[^&\s'"]+/gu, (all, sep, name) => (
      /^(?:key|sig|signature|code|auth)$/i.test(name) || isSecretName(name) ? `${sep}${name}=${HIDDEN}` : all))
    // usuario:clave en -u/--user (curl, wget…)
    .replace(/(\s(?:-u|--user|--proxy-user)\s+["']?)([^\s:"']+):([^\s"']+)/gi, `$1$2:${HIDDEN}`)
    // Claves con prefijos conocidos (Anthropic, OpenAI, Stripe, GitHub, GitLab, Slack, AWS, Google, npm, Hugging Face) y JWT
    .replace(/\b(?:sk-ant-[\w-]{10,}|sk-(?:proj|svcacct|admin)-[\w-]{16,}|sk-[A-Za-z0-9]{20,}|(?:sk|rk|pk)_(?:live|test)_\w{10,}|whsec_\w{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|glpat-[\w-]{16,}|xox[abeoprs]-[\w-]{10,}|xapp-[\w-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[\w-]{30,}|ya29\.[\w-]{16,}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z0-9]{20,}|eyJ[\w-]{10,}\.[\w-]{10,}(?:\.[\w-]*)?)/g, HIDDEN);
  for (const prefix of PROGRAMS) text = hideAfter(text, prefix);
  text = hideAfter(text, ASSIGN, (m) => isSecretName(m[1]));
  text = hideAfter(text, FLAG, (m) => isSecretName(m[1]));
  // Un nombre y, sin nada más, su valor («password hunter2»)
  text = text.replace(/\b(password|passwd|pwd|pass|token|secret|api[_-]?key|access[_-]?key|client[_-]?secret|private[_-]?key|community)(\s+)("[^"]*"|'[^']*'|[^\s&'",;]+)/gi, `$1$2${HIDDEN}`);
  return maskSecrets(text);
}

module.exports = { redact, isSecretName };
