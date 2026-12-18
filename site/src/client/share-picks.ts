import { shortlistLimit, shortlistLink, validWork } from '../lib/shortlist.ts';

export interface ShareBook {
  work: string;
  title: string;
  author: string;
}

export function chooseList(books: readonly ShareBook[], trigger: HTMLButtonElement, signal: AbortSignal) {
  if (signal.aborted) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'shortlist-dialog';
  const heading = document.createElement('h2');
  heading.id = 'shortlist-heading';
  heading.textContent = 'Share a list';
  dialog.setAttribute('aria-labelledby', heading.id);
  const group = document.createElement('fieldset');
  const legend = document.createElement('legend');
  legend.textContent = 'Choose up to 10 picks';
  group.append(legend);
  const previewTitle = document.createElement('h3');
  previewTitle.id = 'shortlist-preview';
  previewTitle.textContent = 'Public preview';
  const preview = document.createElement('ol');
  preview.setAttribute('aria-labelledby', previewTitle.id);
  const copy = document.createElement('button');
  copy.textContent = 'Copy link';
  const close = document.createElement('button');
  close.textContent = 'Close';
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const fallback = document.createElement('input');
  fallback.readOnly = true;
  fallback.hidden = true;
  fallback.setAttribute('aria-label', 'Public list link');
  const selected = new Map<string, string>();
  const choices = new Map<string, HTMLInputElement>();

  function update() {
    preview.replaceChildren(...Array.from(selected.values(), text => {
      const line = document.createElement('li');
      line.textContent = text;
      return line;
    }));
    copy.disabled = !selected.size;
    fallback.hidden = true;
    fallback.value = '';
    status.textContent = choices.size ? `${selected.size} of ${shortlistLimit} selected`
      : 'There are no shareable picks in this selection.';
    for (const input of choices.values()) input.disabled = !input.checked && selected.size >= shortlistLimit;
  }
  for (const { work, title, author } of books) {
    if (!validWork(work) || choices.has(work)) continue;
    const text = `${title} · ${author}`;
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = work;
    input.onchange = () => {
      if (input.checked && selected.size < shortlistLimit) selected.set(work, text);
      else selected.delete(work);
      input.checked = selected.has(work);
      update();
    };
    const label = document.createElement('label');
    label.append(input, text);
    group.append(label);
    choices.set(work, input);
  }
  update();
  copy.onclick = async () => {
    const url = shortlistLink(location.origin, selected.keys());
    try {
      await navigator.clipboard.writeText(url);
      status.textContent = 'List link copied.';
    } catch {
      fallback.value = url;
      fallback.hidden = false;
      fallback.select();
      status.textContent = 'Select and copy the list link.';
    }
  };
  close.onclick = () => dialog.close();
  const dismiss = () => dialog.close();
  document.addEventListener('pustak:clearing', dismiss);
  signal.addEventListener('abort', dismiss, { once: true });
  dialog.addEventListener('close', () => {
    signal.removeEventListener('abort', dismiss);
    document.removeEventListener('pustak:clearing', dismiss);
    dialog.remove();
    if (trigger.isConnected) trigger.focus();
  }, { once: true });
  dialog.append(heading, group, previewTitle, preview, copy, close, fallback, status);
  document.body.append(dialog);
  dialog.showModal();
}
