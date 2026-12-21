// Las tarjetas de las ramas del panel «Git» (git-panel.js), en su lateral: una por rama, con lo que trae y
// cuánto lleva frente a la principal. Al pulsarla, la lista va a su punto en la principal (onGo) y, ya elegida,
// «Ver lo último» lleva a su commit más nuevo (onTip). Los textos los pone git-words.js. Los nombres y mensajes
// vienen de git: siempre como texto.
import { $, el } from './dom.js';
import { branchCard } from './git-words.js';

let mergedOpen = false; // «Ya unidas» se queda como la dejes

// data: lo de git:branches (null: aún se está leyendo) · chosen: la elegida · colorOf(hash): el color de su
// línea en el árbol, o null si no se ve.
export function paintBranches(data, { chosen, colorOf, onGo, onTip }) {
  const box = $('#git-branches');
  if (!data) { box.replaceChildren(el('span', 'gp-meta', 'Mirando las ramas…')); return; }
  if (!data.ok) { box.replaceChildren(el('span', 'gp-meta', 'No se han podido leer las ramas. Prueba con «Actualizar».')); return; }
  const focused = box.contains(document.activeElement); // se vuelve a pintar entero: con el teclado, el foco sigue en su rama
  const active = [];
  const merged = [];
  for (const b of data.branches) {
    const words = branchCard(b, data.main);
    const card = el('div', `gp-branch gp-b-${words.state}`);
    const color = colorOf(b.hash);
    const go = el('button', 'gp-bgo');
    go.type = 'button';
    go.setAttribute('aria-pressed', String(b.name === chosen));
    go.title = `${b.name}\n${words.full || words.about}\n${words.hint}`;
    const name = el('span', 'gp-bname');
    name.append(el('i', `gp-bdot${color === null ? '' : ` gp-bc${color}`}`), el('b', '', b.name));
    go.appendChild(name);
    if (words.tags.length) { const tags = el('span', 'gp-btags'); tags.append(...words.tags.map((t) => el('span', `gp-tag gp-t-${t.kind}`, t.text))); go.appendChild(tags); }
    if (words.about) go.appendChild(el('span', 'gp-babout', words.about));
    if (words.facts) go.appendChild(el('span', 'gp-bfacts', words.facts));
    go.addEventListener('click', () => onGo(b));
    card.appendChild(go);
    if (b.name === chosen && !b.main) {
      const tip = el('button', 'gp-btip', 'Ver lo último de la rama');
      tip.type = 'button';
      tip.addEventListener('click', () => onTip(b));
      card.appendChild(tip);
    }
    (words.state === 'merged' ? merged : active).push(card);
  }
  const parts = [el('span', 'gp-k gp-bhead', `Ramas activas · ${active.length}`), ...active];
  if (active.length + merged.length <= 1) parts.push(el('span', 'gp-meta gp-bnone', 'No hay más ramas. Cuando se trabaje en una aparte, saldrá aquí.'));
  if (merged.length) {
    const more = el('details', 'gp-merged');
    more.open = mergedOpen || data.branches.some((b) => b.name === chosen && branchCard(b, data.main).state === 'merged');
    more.append(el('summary', 'gp-k', `Ya unidas a ${data.main} · ${merged.length}`), ...merged);
    more.addEventListener('toggle', () => { mergedOpen = more.open; });
    parts.push(more);
  }
  if (data.more) parts.push(el('span', 'gp-meta', `Y ${data.more} más, con cambios más antiguos.`));
  box.replaceChildren(...parts);
  const again = box.querySelector('.gp-bgo[aria-pressed="true"]');
  if (!again || !focused) return;
  again.focus({ preventScroll: true });
  again.parentElement.scrollIntoView({ block: 'nearest', inline: 'nearest' }); // al crecer con «Ver lo último»
}
