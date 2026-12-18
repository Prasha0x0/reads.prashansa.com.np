import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import type { ReaderBlock } from '../../src/lib/types';

test('renderBlocks maps edition blocks and preserves literal text', async ({ page }) => {
  const { outputFiles } = await build({
    entryPoints: ['src/lib/reader-book.ts'],
    bundle: true, write: false, format: 'iife', globalName: 'renderer',
  });
  await page.addScriptTag({ content: outputFiles[0].text });
  const literal = '<img src=x onerror=alert(1)>';
  const input: ReaderBlock[] = [
    { t: 'h2', runs: [{ s: 'Chapter' }] },
    { t: 'h3', runs: [{ s: 'Section' }] },
    { t: 'p', runs: [{ s: 'Before ' }, { s: literal, i: true, b: true, sc: true }] },
    { t: 'quote', runs: [{ s: 'Quote' }] },
    { t: 'verse', runs: [[{ s: 'First' }], [], [{ s: 'Third' }]] },
    { t: 'hr', runs: [] },
  ];
  const result = await page.evaluate(blocks => {
    const { renderer } = window as unknown as {
      renderer: { renderBlocks(value: ReaderBlock[]): DocumentFragment };
    };
    const fragment = renderer.renderBlocks(blocks);
    return {
      tags: Array.from(fragment.children, node => node.localName),
      paragraph: fragment.querySelector('p')?.textContent,
      styled: fragment.querySelector('strong em span.small-caps')?.firstChild?.nodeValue,
      lines: Array.from(fragment.children[4].childNodes, node => node.nodeValue ?? node.nodeName),
      images: fragment.querySelectorAll('img').length,
    };
  }, input);
  expect(result).toEqual({
    tags: ['h2', 'h3', 'p', 'blockquote', 'p', 'hr'],
    paragraph: `Before ${literal}`, styled: literal,
    lines: ['First', 'BR', 'BR', 'Third'], images: 0,
  });
});
