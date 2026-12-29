import AxeBuilder from '@axe-core/playwright';
import {expect, test} from '@playwright/test';

test('a long paste and replaced queries leave the shelf lab searchable', async ({page}) => {
  await page.goto('/lab/');
  const input = page.getByRole('combobox', {name: 'Search by book or mood'});
  await input.fill('     ');
  await input.press('Enter');
  await expect(page.locator('pustak-search [role=status]')).toHaveText('Enter a book title or describe a mood.');
  await input.fill('imaginary '.repeat(752));
  expect((await input.inputValue()).length).toBeLessThanOrEqual(160);
  await input.evaluate((el: HTMLInputElement) => {
    el.value = 'x'.repeat(7520);
    el.dispatchEvent(new Event('input', {bubbles:true}));
  });
  await expect(page.locator('pustak-search [role=status]')).toContainText('shorter');
  await input.fill('unrelated');
  await input.fill('The Hobbit');
  await expect(page.getByRole('option').filter({hasText:/The Hobbit/i}).first()).toBeVisible({timeout:15000});
});

test('empty and unsupported imports explain how to recover', async ({page}) => {
  await page.goto('/lab/');
  for(const [csv, message] of [['', 'empty'], ['Other,Columns\n1,2', 'Unsupported columns'], ['Book Id,Title\n', 'only a header']]){
    await page.getByLabel('Library export').setInputFiles({name:'books.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
    await expect(page.locator('pustak-import [role=status]')).toContainText(message);
  }
});

test('imported shelves and shared reader editions pass axe on a phone', async ({page,request}) => {
  const {reader} = await (await request.get('/models/manifest.json')).json();
  const works = Object.keys(reader.books).slice(0, 2);
  const csv = ['Work Id,Bookshelf', ...works.map(work => work+',read')].join('\n');
  await page.setViewportSize({width:390,height:844});
  await page.goto('/lab/');
  await page.getByLabel('Library export').setInputFiles({name:'shelf.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
  await expect(page.locator('.home')).toHaveAttribute('data-personal','');
  for(const path of ['/shelves/','/list/#w='+works.join(',')]){
    await page.goto(path);
    const links=page.getByRole('link',{name:/^Read online/});
    await expect(links).toHaveCount(2);
    const result=await new AxeBuilder({page}).analyze();
    expect(result.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)}))).toEqual([]);
  }
});
