// Qué va en el ejecutable (scripts/package-files.mjs): todo lo que la app carga y nada de lo que
// solo sirve para desarrollar.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const load = () => import('../scripts/package-files.mjs');

// Como @electron/packager: si se ignora una carpeta, no entra nada de lo que tiene dentro.
function packed(ignored, file) {
  const parts = file.split('/');
  return parts.every((_, i) => !ignored.some((re) => `/${parts.slice(0, i + 1).join('/')}`.match(re)));
}

test('lo que carga la app va en el ejecutable', async () => {
  const { ignoredFiles, interfaceFiles } = await load();
  const ignored = ignoredFiles();
  // Los binarios de node-pty: los que trae o, si se ha compilado al instalar, los de build/Release.
  const native = ['prebuilds/win32-x64', 'build/Release'].map((dir) => `node_modules/node-pty/${dir}`)
    .find((dir) => fs.existsSync(path.join(root, dir, 'conpty.node')));
  assert.ok(native, 'faltan los binarios de node-pty');
  const wanted = [
    'package.json', 'CHANGELOG.md', 'LICENSE', 'build/icon.ico',
    'src/main/main.js', 'src/main/install-update.js', 'src/main/pdf-text.ps1', 'src/main/pdf-page.ps1', 'src/preload/preload.js',
    'src/renderer/index.html', 'src/renderer/styles.css', 'src/renderer/assets/vacio.jpg', 'src/workflow/SKILL.md',
    'src/plugins/superpowers/skills/pruebas-primero/writing-good-tests.md',
    ...['.claude-plugin/plugin.json', 'hooks/hooks.json', 'hooks/register.mjs'].map((file) => `src/plugins/claudhome-plan/${file}`),
    'node_modules/node-pty/package.json', 'node_modules/node-pty/LICENSE', 'node_modules/node-pty/lib/index.js',
    'node_modules/node-pty/lib/worker/conoutSocketWorker.js', 'node_modules/node-pty/lib/conpty_console_list_agent.js',
    ...['conpty.node', 'conpty_console_list.node', 'conpty/OpenConsole.exe'].map((file) => `${native}/${file}`),
    ...interfaceFiles(),
    ...['@fontsource/ibm-plex-sans', '@fontsource/ibm-plex-mono', '@xterm/xterm', '@xterm/addon-fit', '@xterm/addon-web-links', '@xterm/addon-unicode-graphemes']
      .flatMap((name) => [`node_modules/${name}/LICENSE`, `node_modules/${name}/package.json`]),
  ];
  for (const file of wanted) {
    assert.ok(fs.existsSync(path.join(root, file)), `no existe ${file}`);
    assert.ok(packed(ignored, file), `se queda fuera ${file}`);
  }
});

test('de las fuentes van los grosores enlazados, con todos sus alfabetos', async () => {
  const { interfaceFiles } = await load();
  const files = interfaceFiles();
  const html = fs.readFileSync(path.join(root, 'src/renderer/index.html'), 'utf8');
  const links = (html.match(/"\.\.\/\.\.\/node_modules\/[^"]+"/g) || []).map((link) => link.slice(7, -1));
  assert.ok(links.length >= 10);
  for (const link of links) assert.ok(files.includes(link), link);
  for (const css of links.filter((link) => link.includes('@fontsource'))) {
    const text = fs.readFileSync(path.join(root, css), 'utf8');
    const faces = (text.match(/@font-face/g) || []).length;
    const fonts = [...text.matchAll(/url\(\.\/(files\/[^)]+\.woff2)\)/g)].map((m) => `${path.posix.dirname(css)}/${m[1]}`);
    assert.equal(fonts.length, faces, css); // una .woff2 por cada alfabeto
    for (const font of fonts) assert.ok(files.includes(font), font);
  }
});

test('lo que solo sirve para desarrollar se queda fuera', async () => {
  const { ignoredFiles } = await load();
  const ignored = ignoredFiles();
  for (const file of [
    'scripts/package.mjs', 'test/empaquetado.test.js', 'README.md', 'AGENTS.md', 'CLAUDE.md', 'docs/cabecera.jpg', 'eslint.config.mjs', 'tsconfig.json', '.gitattributes', '.gitignore',
    'build/icon.png', 'build/icon-fuente.png', 'node_modules/.package-lock.json', 'node_modules/node-addon-api/napi.h',
    'node_modules/node-pty/lib/windowsTerminal.test.js', 'node_modules/node-pty/lib/index.js.map', 'node_modules/node-pty/src/index.ts',
    'node_modules/@xterm/xterm/src/common/InputHandler.ts', 'node_modules/@xterm/xterm/typings/xterm.d.ts', 'node_modules/@xterm/xterm/lib/xterm.mjs',
    'node_modules/@xterm/addon-fit/lib/addon-fit.mjs', 'node_modules/@fontsource/ibm-plex-sans/700.css',
    'node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff',
    'node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-italic.woff2',
    'node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2',
  ]) assert.ok(!packed(ignored, file), `sobra ${file}`);
});
