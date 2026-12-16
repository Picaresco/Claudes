// La lista «Dónde está cada cosa» del README, al día con src/main (scripts/readme-map.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const load = () => import('../scripts/readme-map.mjs');

const readme = (body) => `# App\n\n### Dónde está cada cosa\n\n\`\`\`\n${body}\n\`\`\`\n\n## Desarrollo\n`;

test('con la lista completa no hay nada que decir', async () => {
  const { mapProblems } = await load();
  const text = readme('src/main/          proceso principal\n  main.js            arranque\n  updater.js, install-update.js   actualización\n  pdf-text.ps1       un PDF\nsrc/preload/       puente');
  assert.deepEqual(mapProblems(text, ['main.js', 'updater.js', 'install-update.js', 'pdf-text.ps1']), []);
});

test('dice qué archivo falta en la lista y cuál ya no existe', async () => {
  const { mapProblems } = await load();
  const text = readme('src/main/\n  main.js   arranque\n  viejo.js  lo que había\nsrc/renderer/\n  renderer.js   entrada');
  const problems = mapProblems(text, ['main.js', 'nuevo.js']);
  assert.equal(problems.length, 2);
  assert.ok(problems.some((p) => p.includes('nuevo.js') && /no sale/.test(p)), problems.join('\n'));
  assert.ok(problems.some((p) => p.includes('viejo.js') && /no existe/.test(p)), problems.join('\n'));
  // Lo de la interfaz no cuenta como del proceso principal.
  assert.ok(!problems.some((p) => p.includes('renderer.js')));
});

test('cuenta cualquier archivo, no solo .js, y solo el nombre del principio de cada fila', async () => {
  const { mapProblems } = await load();
  // defaults.json falta; launch.js solo se nombra en la descripción de otro (con un solo espacio).
  const text = readme('src/main/\n  auto-background.js lo de launch.js y preload.js\n  a.js, b.js   dos');
  const problems = mapProblems(text, ['auto-background.js', 'a.js', 'b.js', 'defaults.json', 'launch.js']);
  assert.deepEqual(problems.map((p) => p.split(' ')[0]).sort(), ['src/main/defaults.json', 'src/main/launch.js'], problems.join('\n'));
});

test('mainFiles da todos los archivos de src/main, sean del tipo que sean', async (t) => {
  const { mainFiles } = await load();
  const { tempDir } = require('./helpers');
  const root = tempDir(t);
  fs.mkdirSync(path.join(root, 'src', 'main', 'sub'), { recursive: true });
  for (const f of ['a.js', 'b.ps1', 'defaults.json']) fs.writeFileSync(path.join(root, 'src', 'main', f), '');
  assert.deepEqual(mainFiles(root), ['a.js', 'b.ps1', 'defaults.json']);
});

test('sin la lista, también se dice', async () => {
  const { mapProblems } = await load();
  assert.equal(mapProblems('# App\n', ['main.js']).length, 1);
});

test('el README de verdad está al día', async () => {
  const { mapProblems, mainFiles } = await load();
  const root = path.join(__dirname, '..');
  assert.deepEqual(mapProblems(fs.readFileSync(path.join(root, 'README.md'), 'utf8'), mainFiles(root)), []);
});
