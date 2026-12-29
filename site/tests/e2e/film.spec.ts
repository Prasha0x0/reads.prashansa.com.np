import { expect, test } from '@playwright/test';

test('the still player supports reduced motion, keyboard search and saved pause', async ({page}) => {
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(this: HTMLCanvasElement,type: string,...args:unknown[]) {
      return type.includes('webgl') ? null : Reflect.apply(get,this,[type,...args]);
    } as typeof get;
  });
  await page.goto('/');
  await expect(page.locator('#film')).toHaveAttribute('data-tier','stills');
  await page.locator('#film').focus();
  await page.keyboard.press('k');
  await expect(page.getByRole('button',{name:'Play film'})).toBeVisible();
  await page.locator('#film-time').fill('20');
  await expect(page.locator('#film output')).toHaveText('Reason');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-short-film','true');
  await page.keyboard.press('/');
  await expect(page.locator('#book-search')).toBeFocused();
});
