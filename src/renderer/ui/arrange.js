// Deja en `parent` justo estos elementos y en este orden, sin tocar los que ya están en su sitio: al
// mover un elemento se cortan sus animaciones y pierde el foco.
export function arrange(parent, nodes) {
  const wanted = new Set(nodes);
  for (const child of [...parent.children]) if (!wanted.has(child)) child.remove();
  nodes.forEach((node, i) => {
    if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] || null);
  });
}
