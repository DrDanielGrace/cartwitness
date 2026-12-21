import { test, expect, type Page } from '@playwright/test';
import { witnessCart } from '../tools/witness';

const PRINT_CATALOGUE = {
  '710': 'Ink A4',
  '720': 'Ink A3',
  '810': 'Clay A4',
} as const;

type BagLine = { sku: number; colour: string; format: string };

async function witnessPrint(page: Page) {
  return witnessCart(page, {
    readChoice: async () => (await page.locator('#choice').textContent()) ?? null,
    catalogue: PRINT_CATALOGUE,
    cartPath: '/api/prints/bag',
    click: async () => {
      await page.locator('#buy').click();
    },
    extractRequest: (request) => {
      const body = request.postDataJSON() as { sku?: number };
      return typeof body?.sku === 'number' ? String(body.sku) : null;
    },
    extractReceipt: async (response) => {
      const body = (await response.json()) as { line?: BagLine };
      if (!body.line) {
        return null;
      }
      return {
        size: `${body.line.colour} ${body.line.format}`,
        variantId: String(body.line.sku),
      };
    },
  });
}

for (const status of [302, 500]) {
  test(`adoption: witnessCart treats HTTP ${status} as failed and unconfirmed`, async ({ page }) => {
    await page.route('**/api/prints/bag', (route) =>
      route.fulfill({ status, json: { line: { sku: 720, colour: 'Ink', format: 'A3' } } }),
    );
    await page.goto('/prints?mode=bug');
    await page.locator('#format').selectOption('A3');
    const evidence = await witnessPrint(page);
    expect(evidence).toMatchObject({
      responseObserved: true,
      responseStatus: status,
      transport: 'failed',
      receiptStatus: 'unconfirmed',
      returnedCartItem: null,
      outgoingRequestId: '720',
      report: { request: 'match', receipt: 'inconclusive', overall: 'inconclusive' },
    });
  });
}

test('adoption: witnessCart on the local print fixture records Clay A3 mismatch and Ink A3 match', async ({
  page,
}) => {
  await page.goto('/prints?mode=bug');
  await page.locator('#colour').selectOption('Clay');
  await page.locator('#format').selectOption('A3');
  await expect(page.locator('#choice')).toHaveText('Clay A3');

  const mismatch = await witnessPrint(page);
  expect(mismatch.visibleChoiceAtClick).toBe('Clay A3');
  expect(mismatch.expectedId).toBeNull();
  expect(mismatch.outgoingRequestId).toBe('810');
  expect(mismatch.returnedCartItem).toEqual({ size: 'Clay A4', variantId: '810' });
  expect(mismatch.transport).toBe('ok');
  expect(mismatch.receiptStatus).toBe('confirmed');
  expect(mismatch.report).toEqual({
    request: 'mismatch',
    receipt: 'mismatch',
    overall: 'mismatch',
  });
  expect(mismatch.report.overall).not.toBe('match');

  await page.goto('/prints?mode=bug');
  await page.locator('#format').selectOption('A3');
  await expect(page.locator('#choice')).toHaveText('Ink A3');

  const match = await witnessPrint(page);
  expect(match.visibleChoiceAtClick).toBe('Ink A3');
  expect(match.expectedId).toBe('720');
  expect(match.outgoingRequestId).toBe('720');
  expect(match.returnedCartItem).toEqual({ size: 'Ink A3', variantId: '720' });
  expect(match.transport).toBe('ok');
  expect(match.receiptStatus).toBe('confirmed');
  expect(match.report).toEqual({
    request: 'match',
    receipt: 'match',
    overall: 'match',
  });
});

test('adoption: check form handles user-defined valid, mismatch, missing and unknown values without sending data', async ({
  page,
}) => {
  await page.goto('/check.html');
  const requests: string[] = [];
  page.on('request', (request) => {
    requests.push(`${request.method()} ${request.url()}`);
  });

  await expect(page.locator('#result')).toHaveAttribute('data-outcome', 'idle');
  for (const id of ['choice', 'expected', 'sent', 'received', 'label', 'alt-id', 'alt-label']) {
    await expect(page.locator(`#${id}`)).toHaveValue('');
  }

  await page.locator('#choice').fill('Blue Shirt');
  await page.locator('#expected').fill('sku-blue');
  await page.locator('#sent').fill('sku-blue');
  await page.locator('#received').fill('sku-blue');
  await page.locator('#label').fill('Blue Shirt');
  await page.locator('#check').click();
  await expect(page.locator('#result')).toHaveAttribute('data-outcome', 'match');
  await expect(page.locator('#result')).toContainText('Match');
  await expect(page.locator('#panel-request')).toHaveText('MATCH');
  await expect(page.locator('#panel-receipt')).toHaveText('MATCH');
  await expect(page.locator('#panel-overall')).toHaveText('MATCH');

  await page.locator('#choice').fill('Black Small');
  await page.locator('#expected').fill('sku-s');
  await page.locator('#sent').fill('sku-m');
  await page.locator('#received').fill('sku-m');
  await page.locator('#label').fill('Black Medium');
  await page.locator('#alt-id').fill('sku-m');
  await page.locator('#alt-label').fill('Black Medium');
  await page.locator('#check').click();
  await expect(page.locator('#result')).toHaveAttribute('data-outcome', 'mismatch');
  await expect(page.locator('#result')).toContainText('Mismatch');
  await expect(page.locator('#result')).toContainText('sku-m');
  await expect(page.locator('#panel-request')).toHaveText('MISMATCH');
  await expect(page.locator('#panel-receipt')).toHaveText('MISMATCH');
  await expect(page.locator('#panel-overall')).toHaveText('MISMATCH');

  await page.locator('#sent').fill('');
  await page.locator('#check').click();
  await expect(page.locator('#result')).toHaveAttribute('data-outcome', 'inconclusive');
  await expect(page.locator('#result')).toContainText('Incomplete evidence');
  await expect(page.locator('#result')).toContainText('Missing');
  await expect(page.locator('#result')).not.toContainText('Match:');

  await page.locator('#sent').fill('unknown-id');
  await page.locator('#check').click();
  await expect(page.locator('#result')).toHaveAttribute('data-outcome', 'inconclusive');
  await expect(page.locator('#result')).toContainText('Unknown product ID');
  await expect(page.locator('#panel-overall')).toHaveText('INCONCLUSIVE');

  await page.locator('#sent').fill('sku-s');
  await page.locator('#alt-id').fill('sku-s');
  await page.locator('#alt-label').fill('Black Medium');
  await page.locator('#check').click();
  await expect(page.locator('#result')).toHaveAttribute('data-outcome', 'inconclusive');
  await expect(page.locator('#result')).toContainText('Ambiguous product IDs');

  await page.locator('#alt-id').fill('sku-m');
  await page.locator('#alt-label').fill('Black Small');
  await page.locator('#check').click();
  await expect(page.locator('#result')).toHaveAttribute('data-outcome', 'inconclusive');
  await expect(page.locator('#result')).toContainText('Ambiguous option names');

  const storage = await page.evaluate(() => ({
    local: localStorage.length,
    session: sessionStorage.length,
  }));
  expect(storage).toEqual({ local: 0, session: 0 });
  expect(requests).toEqual([]);
  expect(new URL(page.url()).pathname).toBe('/check.html');
});

test('adoption: reconstructed sample, history links and mobile layout stay within the viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto('/check.html');
  await expect(page.getByRole('link', { name: /Vaishnavi-enterprise PR #2/ })).toHaveAttribute(
    'href',
    'https://github.com/NityanandMishra/Vaishnavi-enterprise/pull/2',
  );
  await expect(page.getByRole('link', { name: /Shopify Dawn PR #3495/ })).toHaveAttribute(
    'href',
    'https://github.com/Shopify/dawn/pull/3495',
  );
  await expect(page.locator('body')).toContainText('Reconstructed example only');
  await expect(page.locator('body')).toContainText('not original data');
  await expect(page.locator('body')).toContainText('does not test Shopify');

  await page.locator('#load-sample').click();
  await expect(page.locator('#choice')).toHaveValue('900 mm Pearl White');
  await expect(page.locator('#expected')).toHaveValue('pw-900');
  await expect(page.locator('#sent')).toHaveValue('pw-1200');
  await expect(page.locator('#received')).toHaveValue('pw-1200');
  await expect(page.locator('#label')).toHaveValue('1200 mm Pearl White');
  await expect(page.locator('#alt-id')).toHaveValue('pw-1200');
  await expect(page.locator('#alt-label')).toHaveValue('1200 mm Pearl White');
  await expect(page.locator('#result')).toHaveAttribute('data-outcome', 'mismatch');
  await expect(page.locator('#result')).toContainText('Mismatch');
  await expect(page.locator('#result')).toContainText('1200 mm Pearl White');
  await expect(page.locator('#panel-request')).toHaveText('MISMATCH');
  await expect(page.locator('#panel-receipt')).toHaveText('MISMATCH');
  await expect(page.locator('#panel-overall')).toHaveText('MISMATCH');

  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);
  await expect(page.getByRole('link', { name: /Back to CartWitness/ }).first()).toHaveAttribute(
    'href',
    './',
  );
});
