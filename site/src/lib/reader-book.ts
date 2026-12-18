import type { ReaderBlock, ReaderBook, ReaderRun } from './types.ts';

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function label(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function runs(value: unknown): value is ReaderRun[] {
  return Array.isArray(value) && value.every(run => object(run) && typeof run.s === 'string' &&
    [run.i, run.b, run.sc].every(flag => flag === undefined || flag === true));
}

function blocks(value: unknown): value is ReaderBlock[] {
  return Array.isArray(value) && value.every(block => {
    if (!object(block)) return false;
    switch (block.t) {
      case 'hr': return Array.isArray(block.runs) && block.runs.length === 0;
      case 'verse': return Array.isArray(block.runs) && block.runs.every(runs);
      case 'h2': case 'h3': case 'p': case 'quote': return runs(block.runs);
      default: return false;
    }
  });
}

function validBook(value: unknown, work: string): value is ReaderBook {
  if (!object(value) || value.schema !== 1 || value.work !== work ||
      !label(value.title) || !label(value.language) ||
      !Array.isArray(value.authors) || !value.authors.every(label)) return false;
  const source = value.source;
  if (!object(source) || source.name !== 'Standard Ebooks' || !label(source.license) ||
      !label(source.url) || !/^https:\/\/standardebooks\.org\/ebooks\/(?:[a-z0-9-]+\/)+[a-z0-9-]+$/.test(source.url) ||
      !label(source.repo) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(source.repo) ||
      !label(source.commit) || !/^[a-f0-9]{40}$/.test(source.commit)) return false;
  return Array.isArray(value.chapters) && value.chapters.length > 0 &&
    value.chapters.every(c => object(c) && label(c.id) && label(c.title) && blocks(c.blocks)) &&
    object(value.end) && blocks(value.end.colophon) && blocks(value.end.uncopyright);
}

export function decodeBook(bytes: ArrayBuffer, work: string): ReaderBook {
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!validBook(value, work)) throw new Error('Invalid edition');
  return value;
}

function appendRuns(parent: HTMLElement, line: ReaderRun[]) {
  for (const run of line) {
    let node: Node = document.createTextNode(run.s);
    for (const [enabled, tag] of [[run.sc, 'span'], [run.i, 'em'], [run.b, 'strong']] as const) {
      if (!enabled) continue;
      const wrapper = document.createElement(tag);
      if (tag === 'span') wrapper.className = 'small-caps';
      wrapper.append(node);
      node = wrapper;
    }
    parent.append(node);
  }
}

export function renderBlocks(blocks: ReaderBlock[]): DocumentFragment {
  const fragment = document.createDocumentFragment();
  for (const block of blocks) {
    if (block.t === 'verse') {
      const stanza = document.createElement('p');
      block.runs.forEach((line, index) => {
        if (index) stanza.append(document.createElement('br'));
        appendRuns(stanza, line);
      });
      fragment.append(stanza);
    } else {
      const element = document.createElement(block.t === 'quote' ? 'blockquote' : block.t);
      if (block.t !== 'hr') appendRuns(element, block.runs);
      fragment.append(element);
    }
  }
  return fragment;
}
