import { test, expect, type Page } from '@playwright/test';
import { compare } from '../src/checker';

const CATALOGUE: Record<string, string> = {
  '710': 'Ink A4',
  '720': 'Ink A3',
  '810': 'Clay A4',
};

type BagLine = { sku: number; colour: string; format: string };

const normalize = (value: string | null | undefined): string =>
  (value ?? '').trim().replace(/\s+/g, ' ');

async function readVisibleChoice(page: Page): Promise<string> {
  return normalize(await page.locator('#choice').textContent());
}

async function addPrint(page: Page): Promise<{ outgoingSku: number; line: BagLine }> {
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/prints/bag' && response.request().method() === 'POST',
    ),
    page.locator('#buy').click(),
  ]);
  const outgoing = response.request().postDataJSON() as { sku: number };
  const body = (await response.json()) as { line: BagLine };
  return { outgoingSku: outgoing.sku, line: body.line };
}

function verdictFor(visible: string, outgoingSku: number, line: BagLine) {
  return compare({
    visibleSelectedSize: visible,
    catalogue: CATALOGUE,
    observedOutgoingVariantId: String(outgoingSku),
    returnedCartItem: { size: `${line.colour} ${line.format}`, variantId: String(line.sku) },
  });
}

function trackBagPosts(page: Page): number[] {
  const posts: number[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/prints/bag') {
      posts.push((request.postDataJSON() as { sku: number }).sku);
    }
  });
  return posts;
}

test('prints buggy: Clay A3 silently sends and receives Clay A4 (810), mismatch on request and receipt', async ({ page }) => {
  const bagPosts = trackBagPosts(page);

  await page.goto('/prints?mode=bug');
  await expect(page.locator('#choice')).toHaveText('Ink A4');
  await expect(page.locator('#availability')).toHaveText('Available');
  await expect(page.locator('#buy')).toBeEnabled();

  await page.locator('#colour').selectOption('Clay');
  await page.locator('#format').selectOption('A3');
  await expect(page.locator('#choice')).toHaveText('Clay A3');
  await expect(page.locator('#availability')).toHaveText('Unavailable');
  await expect(page.locator('#buy')).toBeEnabled();

  const { outgoingSku, line } = await addPrint(page);
  expect(outgoingSku).toBe(810);
  expect(line).toEqual({ sku: 810, colour: 'Clay', format: 'A4' });
  expect(bagPosts).toEqual([810]);

  const visible = await readVisibleChoice(page);
  expect(visible).toBe('Clay A3');
  const report = verdictFor(visible, outgoingSku, line);
  expect(report.request).toBe('mismatch');
  expect(report.receipt).toBe('mismatch');
  expect(report.overall).toBe('mismatch');

  await expect(page.locator('#choice')).toHaveText('Clay A3');
  await expect(page.locator('#receipt')).toContainText('Clay A4');
});

test('prints buggy: valid Ink A3 sends and receives 720 and matches', async ({ page }) => {
  const bagPosts = trackBagPosts(page);

  await page.goto('/prints?mode=bug');
  await page.locator('#format').selectOption('A3');
  await expect(page.locator('#choice')).toHaveText('Ink A3');
  await expect(page.locator('#availability')).toHaveText('Available');
  await expect(page.locator('#buy')).toBeEnabled();

  const { outgoingSku, line } = await addPrint(page);
  expect(outgoingSku).toBe(720);
  expect(line).toEqual({ sku: 720, colour: 'Ink', format: 'A3' });
  expect(bagPosts).toEqual([720]);

  const visible = await readVisibleChoice(page);
  expect(visible).toBe('Ink A3');
  const report = verdictFor(visible, outgoingSku, line);
  expect(report.request).toBe('match');
  expect(report.receipt).toBe('match');
  expect(report.overall).toBe('match');

  await expect(page.locator('#receipt')).toContainText('Ink A3');
});

test('prints fixed: unavailable combination disables Add with zero bag requests, recovery Clay A4 matches', async ({ page }) => {
  const bagPosts = trackBagPosts(page);

  await page.goto('/prints?mode=fixed');
  await expect(page.locator('#choice')).toHaveText('Ink A4');
  await expect(page.locator('#availability')).toHaveText('Available');
  await expect(page.locator('#buy')).toBeEnabled();

  await page.locator('#colour').selectOption('Clay');
  await page.locator('#format').selectOption('A3');
  await expect(page.locator('#choice')).toHaveText('Clay A3');
  await expect(page.locator('#availability')).toHaveText('Unavailable');
  await expect(page.locator('#buy')).toBeDisabled();

  await page.evaluate(() => {
    const button = document.getElementById('buy') as HTMLButtonElement;
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  await expect(page.locator('#receipt')).toHaveText('');
  expect(bagPosts).toEqual([]);

  await page.locator('#format').selectOption('A4');
  await expect(page.locator('#choice')).toHaveText('Clay A4');
  await expect(page.locator('#availability')).toHaveText('Available');
  await expect(page.locator('#buy')).toBeEnabled();

  const { outgoingSku, line } = await addPrint(page);
  expect(outgoingSku).toBe(810);
  expect(line).toEqual({ sku: 810, colour: 'Clay', format: 'A4' });

  const visible = await readVisibleChoice(page);
  expect(visible).toBe('Clay A4');
  const report = verdictFor(visible, outgoingSku, line);
  expect(report.request).toBe('match');
  expect(report.receipt).toBe('match');
  expect(report.overall).toBe('match');

  expect(bagPosts).toEqual([810]);
  await expect(page.locator('#receipt')).toContainText('Clay A4');
});
