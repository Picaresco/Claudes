// ¿Lleva un secreto lo que tiene este nombre? Lo usan redact.js (tapar en el «Log») y secrets.js
// (avisar de una clave escrita en un archivo y no enviarla a Codex). Sin dependencias.
//
// Se mira por palabras (DB_PASSWORD, apiToken, client-secret) o por cómo acaba una (PGPASSWORD):
// así, «max_tokens», «tokenizer» o «bypass» no.
const SECRET_WORDS = new Set(['password', 'passwd', 'pwd', 'pass', 'passphrase', 'contraseña', 'contrasena', 'clave', 'token', 'secret', 'secreto', 'apikey', 'community']);
const SECRET_END = /(?:password|passwd|passphrase|secret|apikey|accesskey|secretkey|privatekey|accesstoken|authtoken)$/;
const SECRET_KEYS = /\b(?:api|access|account|private|client|auth|encryption|signing|storage|master|shared|subscription|license) key\b/;
const ABOUT_IT = new Set(['stdin', 'file', 'path', 'name', 'length', 'type', 'count', 'policy', 'expires']); // PASSWORD_FILE, --password-stdin…

// Las palabras de un nombre: passwordField → password field; password2 → password 2.
const wordsOf = (name) => String(name).replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2').replace(/(\p{L})(\d)/gu, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
// La última, sin contar un número de orden (password_file_2 habla de un archivo).
const lastWord = (words) => words.filter((word) => !/^\d+$/.test(word)).pop() || '';

function isSecretName(name) {
  const words = wordsOf(name);
  if (ABOUT_IT.has(lastWord(words))) return false;
  return words.some((word) => SECRET_WORDS.has(word) || SECRET_END.test(word)) || SECRET_KEYS.test(words.join(' '));
}

// Para avisar de una clave escrita en un archivo hace falta algo más: que el nombre no sea el de
// algo que solo habla de ella (passwordSelector, apiKeyHeader, client_secret_id) ni el de un
// archivo («clave.pem»). En el «Log» esto no se mira: ante la duda, allí se tapa.
const LABEL = new Set(['selector', 'field', 'label', 'input', 'error', 'errors', 'message', 'msg', 'placeholder', 'hint', 'help', 'id', 'ids', 'regex', 'regexp',
  'pattern', 'rule', 'rules', 'min', 'max', 'strength', 'fingerprint', 'header', 'headers', 'param', 'params', 'parameter', 'prop', 'column', 'col', 'env', 'var',
  'variable', 'title', 'text', 'form', 'button', 'icon', 'class', 'style', 'mode', 'format', 'prefix',
  'suffix', 'algorithm', 'algo', 'version', 'ttl', 'timeout', 'expiry', 'expiration', 'lifetime', 'required', 'visible', 'enabled', 'valid', 'invalid',
  'pem', 'crt', 'cer', 'pub', 'txt', 'json', 'js', 'ts', 'py', 'md', 'yml', 'yaml', 'ini', 'cfg', 'conf', 'log', 'csv', 'xml', 'html']);
// Una dirección puede llevar la credencial dentro (la de un webhook): solo se descarta si el nombre
// no era ya de los que se reconocían antes (tokenUrl no lo era; webhook_secret_url, sí).
const ADDRESS = new Set(['url', 'uri', 'endpoint', 'link', 'route', 'page', 'view']);
// Lo que se reconocía antes de mirar por palabras, esté donde esté en el nombre (PRIVATEKEY,
// mypasswordvalue): no se deja de ver. `legacy`: el de cada patrón (en un .env, también TOKEN).
const ANYWHERE = /password|passwd|pwd|contrase[ñn]a|secret|api[_-]?key|access[_-]?key|auth[_-]?token|access[_-]?token|client[_-]?secret|private[_-]?key/i;
function holdsSecret(name, legacy = ANYWHERE) {
  const last = lastWord(wordsOf(name));
  if (ABOUT_IT.has(last) || LABEL.has(last)) return false;
  const before = legacy.test(String(name));
  if (ADDRESS.has(last)) return before;
  return before || isSecretName(name);
}

// ¿Acaba el nombre en la palabra de la contraseña? (password, db_password, adminPass; no passwordTooShort)
const PASS_WORDS = new Set(['password', 'passwd', 'pwd', 'pass', 'passphrase', 'contraseña', 'contrasena', 'clave', 'secret', 'secreto']);
function endsInSecret(name) {
  const last = lastWord(wordsOf(name));
  return PASS_WORDS.has(last) || /(?:password|passwd|passphrase)$/.test(last);
}
// ¿Es el nombre de una contraseña (dbPassword, dbPasswordPrimary, clave; no una clave de servicio
// ni «secret», que también nombra etiquetas)? Su valor nunca se toma por una etiqueta, aunque sean
// palabras con guiones.
const passwordName = (name) => /password|passwd|passphrase|contrase[ñn]a/i.test(String(name)) // (también dentro de una palabra: mypasswordvalue)
  || wordsOf(name).some((word) => PASS_WORDS.has(word) && !/^secreto?$/.test(word));

module.exports = { isSecretName, holdsSecret, endsInSecret, passwordName, ANYWHERE };
