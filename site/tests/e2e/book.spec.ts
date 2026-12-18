import { expect, test } from '@playwright/test';

test('book_page_unknown_id_shows_message', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/book/?id=999999999');
  const book = page.locator('pustak-book');
  await expect(book.getByRole('status').first()).toHaveText('This book could not be found in the catalogue.');
  await expect(book.getByRole('link', { name: 'Search books' })).toHaveAttribute('href', '/#book-search');
  await expect(book.getByRole('button', { name: 'Mark as read' })).toHaveCount(0);
  await expect(book.getByRole('button', { name: 'Want to read' })).toHaveCount(0);
  expect(errors).toEqual([]);
});
