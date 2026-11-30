// Qué es cada elemento del contexto del proyecto, por su nombre (lo usan context.js y context-read.js).
const KINDS = [
  ['PDF', /\.pdf$/i],
  ['Word', /\.docx$/i],
  ['Excel', /\.xlsx$/i],
  ['PowerPoint', /\.pptx$/i],
  ['imagen', /\.(png|jpe?g|gif|webp)$/i],
  ['texto', /\.(txt|md|markdown|csv|tsv|log|json|jsonl|xml|ya?ml|ini|cfg|conf|toml|env|js|mjs|cjs|ts|tsx|jsx|py|ps1|psm1|sh|bat|cmd|sql|html?|css|scss|less|c|h|cpp|hpp|cs|java|kt|go|rs|rb|php|vue|svelte)$/i],
];

function kindOf(file, isDir = false) {
  if (isDir) return 'carpeta';
  const found = KINDS.find(([, re]) => re.test(file));
  return found ? found[0] : 'archivo';
}

// Los que se pasan a texto, porque Claude no sabe leerlos.
const OFFICE = new Set(['Word', 'Excel', 'PowerPoint']);

module.exports = { kindOf, OFFICE };
