// Empaqueta la app en dist/Claudes-win32-x64/Claudes.exe
// Uso: npm run package            (cierra antes Claudes: no se puede sustituir mientras está abierta)
//      npm run package -- <carpeta>   para generarla en otra carpeta
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as packagerModule from '@electron/packager';
import { ignoredFiles } from './package-files.mjs';

const packager = packagerModule.packager ?? packagerModule.default;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const icon = path.join(root, 'build', 'icon.ico');
const out = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'dist');

const paths = await packager({
  dir: root,
  name: 'Claudes',
  platform: 'win32',
  arch: 'x64',
  out,
  overwrite: true,
  icon: fs.existsSync(icon) ? icon : undefined,
  // node-pty trae binarios y ejecutables auxiliares: tienen que quedar como archivos sueltos.
  asar: { unpackDir: 'node_modules/node-pty' },
  ignore: ignoredFiles(),
  win32metadata: { FileDescription: 'ClaudHome', ProductName: 'ClaudHome' },
});

// Chromium trae sus textos en 55 idiomas (unos 49 MB). La app está en español: basta con el
// español y el inglés, que es el que usa Chromium si falta el del sistema.
const LOCALES = new Set(['es.pak', 'es-419.pak', 'en-US.pak']);
for (const dir of paths) {
  const locales = path.join(dir, 'locales');
  if (!fs.existsSync(locales)) continue;
  let freed = 0;
  for (const name of fs.readdirSync(locales)) {
    if (LOCALES.has(name)) continue;
    const file = path.join(locales, name);
    freed += fs.statSync(file).size;
    fs.rmSync(file);
  }
  console.log(`Idiomas de Chromium: quedan ${[...LOCALES].join(', ')} (${Math.round(freed / 1048576)} MB menos)`);
}

console.log('Empaquetado en:', paths.join(', '));
