// «Optimiza»: cómo está el proyecto (src/main/optimize.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { checkProject, projectHead } = require('../src/main/optimize');
const { tempDir } = require('./helpers');

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Prueba', '-c', 'user.email=prueba@example.invalid', ...args], { cwd, stdio: 'pipe' });

test('sabe si el proyecto usa git, en qué rama está y si tiene cambios sin confirmar', async (t) => {
  assert.deepEqual(await checkProject(path.join(tempDir(t), 'no-existe')), { ok: false, error: 'La carpeta de este proyecto ya no existe.' });
  assert.equal((await checkProject(null)).ok, false);
  const plain = tempDir(t);
  // Una carpeta temporal puede quedar dentro de otro repositorio; si es así, esta parte no se comprueba.
  const outside = await checkProject(plain);
  assert.equal(outside.ok, true);
  const repo = tempDir(t);
  git(repo, 'init', '-q', '-b', 'principal');
  fs.writeFileSync(path.join(repo, 'a.js'), 'x');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'inicio');
  assert.deepEqual(await checkProject(repo), { ok: true, git: true, dirty: false, branch: 'principal' });
  fs.writeFileSync(path.join(repo, 'a.js'), 'y');
  assert.deepEqual(await checkProject(repo), { ok: true, git: true, dirty: true, branch: 'principal' });
  if (!outside.git) assert.deepEqual(outside, { ok: true, git: false, dirty: false, branch: null });
});

test('para preparar una mejora: la rama y el último commit, aunque haya cambios sin confirmar', async (t) => {
  const repo = tempDir(t);
  git(repo, 'init', '-q', '-b', 'main');
  assert.equal((await projectHead(repo)).error, 'el proyecto no tiene ningún commit');
  fs.writeFileSync(path.join(repo, 'a.js'), 'x');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'inicio');
  fs.writeFileSync(path.join(repo, 'a.js'), 'sin confirmar');
  const head = await projectHead(repo);
  assert.deepEqual([head.ok, head.branch, head.sha], [true, 'main', git(repo, 'rev-parse', 'HEAD').toString().trim()]);
  git(repo, 'checkout', '-q', '--detach');
  assert.equal((await projectHead(repo)).error, 'el proyecto no está en ninguna rama');
});
