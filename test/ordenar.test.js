// Colocar los elementos de una lista sin tocar los que ya están en su sitio (src/renderer/ui/arrange.js):
// mover uno corta sus animaciones y le quita el foco. Es un módulo ESM: se carga con import().
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'arrange.js')));

// Una lista de mentira que apunta lo que se le hace.
function fakeParent(...names) {
  const parent = { children: [], log: [] };
  const make = (name) => ({ name, remove() { parent.log.push(`quita ${name}`); parent.children = parent.children.filter((n) => n !== this); } });
  parent.insertBefore = (node, before) => {
    parent.log.push(`pone ${node.name}`);
    parent.children = parent.children.filter((n) => n !== node);
    parent.children.splice(before ? parent.children.indexOf(before) : parent.children.length, 0, node);
  };
  const nodes = Object.fromEntries(['a', 'b', 'c', 'd'].map((name) => [name, make(name)]));
  parent.children = names.map((name) => nodes[name]);
  return { parent, nodes, order: () => parent.children.map((n) => n.name).join('') };
}

test('si todo está en su sitio, no toca nada', async () => {
  const { arrange } = await load();
  const { parent, nodes } = fakeParent('a', 'b', 'c');
  arrange(parent, [nodes.a, nodes.b, nodes.c]);
  assert.deepEqual(parent.log, []);
});

test('al añadir o quitar uno, los demás no se tocan', async () => {
  const { arrange } = await load();
  const add = fakeParent('a', 'b');
  arrange(add.parent, [add.nodes.a, add.nodes.b, add.nodes.c]);
  assert.deepEqual([add.order(), add.parent.log], ['abc', ['pone c']]);
  const middle = fakeParent('a', 'c');
  arrange(middle.parent, [middle.nodes.a, middle.nodes.b, middle.nodes.c]);
  assert.deepEqual([middle.order(), middle.parent.log], ['abc', ['pone b']]);
  const first = fakeParent('a', 'b', 'c');
  arrange(first.parent, [first.nodes.b, first.nodes.c]);
  assert.deepEqual([first.order(), first.parent.log], ['bc', ['quita a']]);
});

test('deja justo esos elementos y en ese orden', async () => {
  const { arrange } = await load();
  for (const [from, to] of [['', 'ab'], ['abc', 'cab'], ['abc', 'bca'], ['abcd', 'dcba'], ['abc', 'dc'], ['abc', '']]) {
    const { parent, nodes, order } = fakeParent(...from);
    arrange(parent, [...to].map((name) => nodes[name]));
    assert.equal(order(), to, `${from} → ${to}`);
  }
});
