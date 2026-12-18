// Qué archivos del proyecto no van en el ejecutable (lo usa scripts/package.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Tienen que ser expresiones regulares (sobre rutas como «/src/main/main.js»): con una función,
// @electron/packager dejaría de aplicar las suyas (.git, node_modules/.bin…).
const NOT_NEEDED = [
  /^\/dist($|\/)/,
  /^\/\.claude($|\/)/,
  /^\/scripts($|\/)/,
  /^\/test($|\/)/,
  /^\/\.github($|\/)/,
  /^\/publicar($|\/)/,
  /^\/README\.md$/,
  /^\/(AGENTS|CLAUDE)\.md$/, // la guía para agentes
  /^\/docs($|\/)/,
  /^\/ejemplos-imagenes($|\/)/,
  /^\/build\/icon(-fuente)?\.png$/, // la app usa icon.ico
  /^\/eslint\.config\.mjs$/,
  /^\/tsconfig\.json$/, // la comprobación de tipos (npm run types)
  /^\/\.git(ignore|attributes)$/,
  /^\/node_modules\/\.package-lock\.json$/,
  /^\/node_modules\/node-addon-api\//, // solo hace falta para compilar node-pty
  /^\/node_modules\/node-pty\/(deps|src|third_party|scripts|typings|binding\.gyp)/,
  /^\/node_modules\/node-pty\/prebuilds\/(darwin|linux|win32-arm64)/,
  /^\/node_modules\/node-pty\/lib\/.*\.test\.js$/,
  /\.pdb$/,
  /\.map$/,
];

// Lo que carga la interfaz de las fuentes y de xterm: lo que enlaza index.html y las letras
// que piden esas hojas de estilos. De cada letra basta con el .woff2: el .woff es para
// navegadores que no lo entienden.
export function interfaceFiles(base = root) {
  const read = (file) => fs.readFileSync(path.join(base, file), 'utf8');
  const linked = [...read('src/renderer/index.html').matchAll(/(?:href|src)="\.\.\/\.\.\/(node_modules\/[^"]+)"/g)].map((m) => m[1]);
  const fonts = linked.filter((file) => file.endsWith('.css'))
    .flatMap((css) => [...read(css).matchAll(/url\(([^)]+\.woff2)\)/g)].map((m) => path.posix.join(path.posix.dirname(css), m[1])));
  return [...new Set([...linked, ...fonts])];
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// De los paquetes de la interfaz (fuentes y xterm) solo van esos archivos, con su licencia y su
// package.json: los demás (otros grosores, código fuente, tipos…) no se cargan nunca.
export function ignoredFiles(base = root) {
  const files = interfaceFiles(base);
  const packages = [...new Set(files.map((file) => file.match(/^node_modules\/(?:@[^/]+\/)?[^/]+/)[0]))];
  const keep = new Set([...files, ...packages.flatMap((dir) => [`${dir}/LICENSE`, `${dir}/package.json`])]);
  for (const file of files) {
    for (let dir = path.posix.dirname(file); !packages.includes(dir); dir = path.posix.dirname(dir)) keep.add(dir);
  }
  const any = (list) => `(?:${[...list].map(escape).join('|')})`;
  return [...NOT_NEEDED, new RegExp(`^/(?!${any(keep)}$)${any(packages)}/.`)];
}
