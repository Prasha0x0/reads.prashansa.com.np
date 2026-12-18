let nextId = 0;
const buttons = new WeakMap<Element, HTMLButtonElement>();

function updateGrid(grid: HTMLElement) {
  const count = grid.childElementCount;
  let button = buttons.get(grid);
  if (count <= 2) {
    button?.remove();
    buttons.delete(grid);
    delete grid.dataset.shelfExpanded;
    return;
  }
  if (!button) {
    if (!grid.id) grid.id = `shelf-grid-${++nextId}`;
    const sibling = grid.nextElementSibling;
    button = sibling instanceof HTMLButtonElement && sibling.classList.contains('shelf-toggle')
      && sibling.getAttribute('aria-controls') === grid.id ? sibling : document.createElement('button');
    button.type = 'button';
    button.className = 'shelf-toggle';
    button.setAttribute('aria-controls', grid.id);
    grid.dataset.shelfExpanded ??= 'false';
    button.onclick = () => {
      const expand = grid.dataset.shelfExpanded !== 'true';
      grid.dataset.shelfExpanded = String(expand);
      updateGrid(grid);
      if (expand) grid.children[2]?.querySelector<HTMLElement>('a[href]')?.focus();
    };
    buttons.set(grid, button);
  }
  if (button !== grid.nextElementSibling) grid.after(button);
  const expanded = grid.dataset.shelfExpanded === 'true';
  button.setAttribute('aria-expanded', String(expanded));
  button.textContent = expanded ? 'Show fewer' : `Show all ${count}`;
}

const main = document.getElementById('main');
if (main) {
  main.querySelectorAll<HTMLElement>('.cover-grid').forEach(updateGrid);
  new MutationObserver(records => {
    const grids = new Set<HTMLElement>();
    for (const record of records) {
      if (record.target instanceof HTMLElement && record.target.matches('.cover-grid')) grids.add(record.target);
      for (const node of record.removedNodes) {
        if (node instanceof HTMLElement && node.matches('.cover-grid')) buttons.get(node)?.remove();
      }
      for (const node of record.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.matches('.cover-grid')) grids.add(node);
        node.querySelectorAll<HTMLElement>('.cover-grid').forEach(grid => grids.add(grid));
      }
    }
    for (const grid of grids) if (grid.isConnected) updateGrid(grid);
  }).observe(main, { childList: true, subtree: true });
}
