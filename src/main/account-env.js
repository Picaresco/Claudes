// Lo que depende de la cuenta de Claude (profiles.js) fuera de las sesiones: el entorno de los ayudantes
// que preguntan a Claude aparte (Haiku, Sonnet) y si una cuenta sigue en uso. Lo usa main.js.
const { childEnv: baseEnv } = require('./shells');

// Lo que haría que un ayudante no usara la cuenta del usuario (su plan) sino una clave de API o
// Bedrock, Vertex o Foundry, que se cobran aparte.
const PAID = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];

// Las preguntas a Haiku («Optimiza», «Actividad», «Ideas», las fichas…) van siempre con la cuenta de
// Claude del usuario, nunca con una clave de API: sin la cuenta, no se pregunta y la app sigue sin Haiku.
// profiles(): los perfiles (se crean después; mientras, la cuenta de siempre) · childEnv: el entorno
// base de los procesos (shells.js). → haikuEnv(profile): el entorno, o null si esa cuenta ya no está.
// profile: la cuenta con la que se hizo aquello por lo que se pregunta («Actividad» e «Ideas» lo apuntan
// al recogerlo: una sesión que trabaja al cambiar de cuenta sigue con la anterior hasta terminar, y lo
// suyo no sale por la nueva). Sin decirla, la que está en uso.
function createHelperEnv({ profiles = () => null, childEnv = baseEnv } = {}) {
  return (profile) => {
    const known = profiles();
    const own = known ? known.envOf(profile) : {};
    if (!own) return null;
    // Como en claudeCommand: si Claude es un .cmd, no buscar «node» en la carpeta de trabajo.
    const env = childEnv({ NoDefaultCurrentDirectoryInExePath: '1', ...own });
    for (const name of PAID) delete env[name];
    return env;
  };
}

// ¿Sigue abierta alguna sesión que arrancó con esa cuenta? Una que está arrancando (startingWith: la
// cuenta de cada pestaña que arranca), una pestaña con su proceso (también una que se está cerrando o
// que no ha salido al pararla) o la de una pestaña ya cerrada cuyo proceso no ha salido (ptys.lingering).
// Mientras tanto, su carpeta no se borra.
function createInUse({ startingWith, tabs, ptys }) {
  return (id) => [...startingWith.values()].includes(id)
    || [...tabs.map].some(([tabId, tab]) => tab.profile === id && ptys.has(tabId))
    || ptys.lingering().some((held) => held.profile === id);
}

module.exports = { createHelperEnv, createInUse, PAID };
