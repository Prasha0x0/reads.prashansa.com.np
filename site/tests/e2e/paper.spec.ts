import { expect, test } from '@playwright/test';

for (const colorScheme of ['light', 'dark'] as const) {
  test(`paper commands can be read with the keyboard in ${colorScheme} mode`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.emulateMedia({ colorScheme });
    await page.goto('/paper/');
    await page.getByRole('link', { name: 'frozen Open split' }).focus();
    for (const name of ['Evaluate the published Open model', 'Tune the Open model']) {
      const command = page.getByRole('region', { name, exact: true });
      await page.keyboard.press('Tab');
      await expect(command).toBeFocused();
      await expect(command).toHaveCSS('outline-style', 'solid');
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => command.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
    }
  });
}
