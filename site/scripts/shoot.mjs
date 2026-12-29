import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { presets, routeName, routes, selected, site, themes, withBrowser } from './preview.mjs';

const { values } = parseArgs({ options: {
  route: { type: 'string' }, preset: { type: 'string' }, theme: { type: 'string' },
  steps: { type: 'string' },
} });
const steps = Number(values.steps ?? 0);
if (values.steps !== undefined && (!Number.isInteger(steps) || steps < 2 || steps > 60)) {
  throw Error('Choose 2 to 60 scroll steps, or omit --steps for full pages.');
}
const out = join(site, 'reports', 'shoot');
await mkdir(out, { recursive: true });
const tiles = [];
const manifest=JSON.parse(await readFile(new URL('../public/models/manifest.json',import.meta.url)));
const work=Object.keys(manifest.reader.books)[0];
const locations={'/':'/?film=3.35','/book/':'/book/?w='+work,'/read/':'/read/#w='+work,'/map/':'/map/?book=5'};

await withBrowser(async (origin, browser) => {
  for (const route of (values.route ? selected(values.route,routes,'a route') : routes.filter(r=>!['/404','/list/','/how/'].includes(r)))) {
    for (const preset of selected(values.preset, Object.keys(presets), 'a preset')) {
      for (const theme of selected(values.theme, themes, 'a theme')) {
        const page = await browser.newPage({ viewport: presets[preset], colorScheme: theme });
        try {
          if(route==='/shelves/'){
            await page.goto(origin);
            await page.evaluate(()=>customElements.whenDefined('pustak-import').then(()=>true));
            await page.getByLabel('Library export').setInputFiles(new URL('../../examples/goodreads_library_export.csv',import.meta.url).pathname);
            await page.locator('pustak-picks[data-pass="2"]').waitFor();
          }
          await page.goto(origin + (locations[route]??route));
          if(route==='/') {
            await page.waitForFunction(()=>window.__film);
            await page.evaluate(()=>window.__film.seek(3.35));
          }
          if(route==='/map/')await page.waitForFunction(()=>window.__pustakMap?.count);
          if(route==='/shelves/')await page.locator('.my-shelves li').first().waitFor();
          if(route==='/read/')await page.locator('#reader-pages').waitFor();
          if(route==='/book/')await page.locator('pustak-book[data-state="ready"]').waitFor();
          await page.evaluate(async () => {
            for (const image of document.images) image.loading = 'eager';
            await Promise.allSettled([...document.images].map(img => img.decode()));
            await document.fonts.ready;
          });
          for (let index = 0; index < (steps || 1); index++) {
            if (steps) {
              await page.evaluate(fraction => scrollTo({
                top: (document.documentElement.scrollHeight - innerHeight) * fraction, behavior: 'instant',
              }), index / (steps - 1));
              await page.waitForTimeout(550);
            }
            const name = [routeName(route), preset, theme, steps ? index + 1 : 'full'].join('-');
            const png = await page.screenshot({ fullPage: false });
            const thumb = await sharp(png).resize(352, 220, {
              fit: 'contain', background: '#efe8d8',
            }).png().toBuffer();
            const caption = Buffer.from(`<svg width="352" height="28"><rect width="352" height="28" fill="#fffdf7"/><text x="8" y="19" fill="#1f2a33" font-family="sans-serif" font-size="13">${name}</text></svg>`);
            tiles.push(await sharp({ create: { width: 352, height: 248, channels: 3, background: '#fffdf7' } })
              .composite([{ input: thumb, top: 0, left: 0 }, { input: caption, top: 220, left: 0 }])
              .png().toBuffer());
          }
        } finally { await page.close(); }
      }
    }
  }
},['--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist']);
for (let start = 0; start < tiles.length; start += 32) {
  const part = tiles.slice(start, start + 32);
  const cols = Math.min(part.length, 4);
  await sharp({ create: { width: cols * 352, height: Math.ceil(part.length / cols) * 248,
    channels: 3, background: '#efe8d8' } })
    .composite(part.map((input, i) => ({ input, left: i % cols * 352, top: Math.floor(i / cols) * 248 })))
    .png().toFile(join(out, `pages-sheet.png`));
}
console.log(out);
