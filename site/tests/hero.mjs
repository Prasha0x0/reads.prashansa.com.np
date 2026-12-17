import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { capture, importPicks, launchBrowser, openPage, siteURL } from './screens.mjs';

const assets = new URL('../../assets/', import.meta.url);

async function main() {
  const { values } = parseArgs({ options: { url: { type: 'string' } } });
  const baseURL = siteURL(values.url);
  let sharp;
  try {
    ({ default: sharp } = await import('sharp'));
  } catch (error) {
    console.warn(`NOTES: Saving PNG hero images because sharp could not load.\n${error.message}`);
  }
  await mkdir(assets, { recursive: true });
  const browser = await launchBrowser();
  try {
    for (const theme of ['light', 'dark']) {
      let page;
      try {
        page = await openPage(browser, baseURL, theme, { width: 1600, height: 1000 }, 1);
        const response = await page.goto('/', { waitUntil: 'domcontentloaded' });
        if (!response?.ok()) throw new Error(`Home returned HTTP ${response?.status() ?? 'unknown'}.`);
        await importPicks(page);
        const heading = page.getByRole('heading', { name: 'Your picks', exact: true });
        await heading.evaluate(node => node.scrollIntoView({ block: 'start', behavior: 'instant' }));
        const png = await capture(page);
        const file = new URL(`hero-${theme}.${sharp ? 'webp' : 'png'}`, assets);
        const image = sharp ? await sharp(png).webp({ lossless: true }).toBuffer() : png;
        await writeFile(file, image);
        console.log(fileURLToPath(file));
      } catch (error) {
        console.error(`hero-${theme}: ${error.message}`);
        process.exitCode = 1;
      } finally {
        await page?.close().catch(error => console.error(error.message));
      }
    }
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
