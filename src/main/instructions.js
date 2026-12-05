// Instrucciones del usuario para todos sus proyectos (rueda de opciones › Instrucciones para Claude).
// ClaudHome las añade a cada pestaña delante del contexto de su proyecto (context.js); si chocan,
// mandan las del proyecto (panel «Contexto»). Sin tocarlas, unas de partida; vacías, ninguna.
const MAX_GENERAL = 8000;
const DEFAULT_GENERAL = [
  'Haz que lo que construyas sea lo más fácil posible para quien lo use:',
  '- Si una acción necesita dos pasos o más, guía al usuario con tarjetas de ayuda horizontales (un asistente paso a paso).',
  '- Pide al usuario solo lo imprescindible. Lo que puedas hacer tú automáticamente, propónlo y hazlo con su permiso.',
  '- Instaladores y requisitos: los menos clics posibles y todo empaquetado, sin obligar a instalar otros programas.',
  '- Explica cada paso con palabras sencillas, para alguien que no es experto.',
].join('\n');

// store: store.js (clave generalInstructions: el texto, '' si las ha vaciado; sin valor, las de partida).
function createInstructions({ store }) {
  const saved = () => { const value = store.get('generalInstructions', null); return typeof value === 'string' ? value : null; };
  const text = () => (saved() === null ? DEFAULT_GENERAL : saved()).trim().slice(0, MAX_GENERAL);
  return {
    text,
    get: () => ({ text: text(), isDefault: saved() === null, defaultText: DEFAULT_GENERAL, max: MAX_GENERAL }),
    set(value) {
      store.set('generalInstructions', typeof value === 'string' ? value.replace(/\r\n?/g, '\n').slice(0, MAX_GENERAL) : '');
      return text();
    },
    reset() {
      store.set('generalInstructions', null);
      return text();
    },
  };
}

module.exports = { createInstructions, DEFAULT_GENERAL, MAX_GENERAL };
