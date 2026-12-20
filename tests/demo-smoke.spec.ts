import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import * as fs from 'node:fs';

const BASE_URL = 'http://127.0.0.1:4173';

type IsolatedDemo = {
  context: BrowserContext;
  page: Page;
  offLoopback: string[];
  observedCartIds: string[];
};

async function openIsolatedDemo(
  browser: Browser,
  viewport: { width: number; height: number },
): Promise<IsolatedDemo> {
  const context = await browser.newContext({ baseURL: BASE_URL, viewport });
  const offLoopback: string[] = [];
  const observedCartIds: string[] = [];

  context.on('request', (request) => {
    const url = new URL(request.url());
    const allowed =
      url.protocol === 'data:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port === '4173');
    if (!allowed) {
      offLoopback.push(request.url());
    }
    if (request.method() === 'POST' && url.pathname === '/api/cart') {
      try {
        const body = request.postDataJSON() as { variantId?: string };
        if (typeof body?.variantId === 'string') {
          observedCartIds.push(body.variantId);
        }
      } catch {
        // Ignore malformed local requests; the tests assert the exact IDs observed.
      }
    }
  });

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'http:' && url.hostname !== '127.0.0.1') {
      await route.abort();
      return;
    }
    await route.continue();
  });

  const page = await context.newPage();
  return { context, page, offLoopback, observedCartIds };
}

test('demo smoke: held bug mismatch is computed, pending clears, fixed replay matches', async ({ browser }) => {
  const { context, page, offLoopback, observedCartIds } = await openIsolatedDemo(browser, { width: 1440, height: 1000 });

  try {
    await page.goto('/');
    await expect(page).toHaveTitle(/CartWitness/);

    const frame = page.frameLocator('#shop-frame');
    await expect(frame.getByTestId('selected-size')).toHaveText('XS');
    await expect(frame.getByTestId('lookup')).toHaveText('Ready');
    await expect(frame.getByTestId('add')).toBeEnabled();

    await expect(page.locator('#verdict-request')).toHaveText('IDLE');
    await expect(page.locator('#verdict-receipt')).toHaveText('IDLE');
    await expect(page.locator('#verdict-overall')).toHaveText('IDLE');
    await expect(page.getByTestId('ledger-bug')).toContainText('No witness recorded yet');
    await expect(page.locator('#export-evidence')).toBeDisabled();

    await page.locator('#hold-toggle').click();
    await expect(page.locator('#hold-toggle')).toHaveAttribute('aria-pressed', 'true');

    await frame.getByRole('radio', { name: 'M', exact: true }).check();
    await expect(frame.getByTestId('lookup')).toHaveText('Checking M');
    await expect(frame.getByTestId('lookup')).toHaveAttribute('data-state', 'pending');
    await expect(frame.getByTestId('add')).toBeEnabled();
    await expect(page.locator('#live-status')).toContainText('Holding variant response for M');
    await expect(page.locator('#verdict-overall')).toHaveText('IDLE');

    await frame.getByTestId('add').click();
    await expect(frame.getByTestId('cart')).toHaveText('XS:variant-xs');
    await expect(page.locator('#field-visible')).toHaveText('M');
    await expect(page.locator('#field-expected')).toHaveText('variant-m');
    await expect(page.locator('#field-sent')).toHaveText('variant-xs');
    await expect(page.locator('#field-returned')).toHaveText('XS · variant-xs');
    await expect(page.locator('#verdict-request')).toHaveText('MISMATCH');
    await expect(page.locator('#verdict-receipt')).toHaveText('MISMATCH');
    await expect(page.locator('#verdict-overall')).toHaveText('MISMATCH');
    await expect(page.getByTestId('ledger-verdict-bug')).toHaveText('MISMATCH');

    const bugEvidence = JSON.parse((await page.locator('#json-preview').textContent()) ?? '{}');
    expect(bugEvidence.runs).toHaveLength(1);
    expect(bugEvidence.runs[0].outgoingCartRequest).toEqual({ variantId: 'variant-xs' });
    expect(bugEvidence.runs[0].returnedCartItem).toEqual({ size: 'XS', variantId: 'variant-xs' });
    expect(bugEvidence.runs[0].checker).toEqual({
      request: 'mismatch',
      receipt: 'mismatch',
      overall: 'mismatch',
    });
    expect(bugEvidence.runs[0].holdObservation).toMatchObject({
      size: 'M',
      addDisabledWhileHeld: false,
      lookupWhileHeld: 'Checking M',
    });

    await page.locator('#release-variant').click();
    await expect(frame.getByTestId('lookup')).toHaveText('Ready');
    await expect(frame.getByTestId('lookup')).toHaveAttribute('data-state', 'ready');
    await expect(page.locator('#live-status')).toContainText('Selected M · lookup Ready · Add enabled');
    await expect(page.locator('#release-variant')).toBeDisabled();

    await page.locator('#replay-fixed').click();
    await expect(page.getByTestId('ledger-verdict-fixed')).toHaveText('MATCH', { timeout: 15000 });
    await expect(page.locator('#mode-caption')).toHaveText('LIVE SHOP · /?mode=fixed');
    await expect(page.locator('#field-visible')).toHaveText('M');
    await expect(page.locator('#field-sent')).toHaveText('variant-m');
    await expect(page.locator('#field-returned')).toHaveText('M · variant-m');
    await expect(page.locator('#verdict-request')).toHaveText('MATCH');
    await expect(page.locator('#verdict-receipt')).toHaveText('MATCH');
    await expect(page.locator('#verdict-overall')).toHaveText('MATCH');
    await expect(page.locator('#export-evidence')).toBeEnabled();
    await expect(frame.getByTestId('cart')).toHaveText('M:variant-m');

    const fixedEvidence = JSON.parse((await page.locator('#json-preview').textContent()) ?? '{}');
    expect(fixedEvidence.runs).toHaveLength(2);
    expect(fixedEvidence.runs[0].checker.overall).toBe('mismatch');
    expect(fixedEvidence.runs[1].mode).toBe('fixed');
    expect(fixedEvidence.runs[1].outgoingCartRequest).toEqual({ variantId: 'variant-m' });
    expect(fixedEvidence.runs[1].returnedCartItem).toEqual({ size: 'M', variantId: 'variant-m' });
    expect(fixedEvidence.runs[1].checker).toEqual({
      request: 'match',
      receipt: 'match',
      overall: 'match',
    });
    expect(fixedEvidence.runs[1].holdObservation).toMatchObject({
      size: 'M',
      addDisabledWhileHeld: true,
      lookupWhileHeld: 'Checking M',
    });

    expect(observedCartIds).toEqual(['variant-xs', 'variant-m']);
    expect(fixedEvidence.runs.map((run: { outgoingCartRequest: { variantId: string } }) => run.outgoingCartRequest.variantId)).toEqual(observedCartIds);
    expect(fixedEvidence.runs[0].shopReportedIntent).toEqual({
      variantId: 'variant-xs',
      source: 'shop-reported-intent',
    });
    expect(fixedEvidence.runs[0].observedNetworkReceipt).toEqual({ size: 'XS', variantId: 'variant-xs' });
    expect(fixedEvidence.runs[0].evidenceSources).toEqual({
      outgoing: 'shop-reported-intent',
      receipt: 'observed-network-receipt',
    });
    expect(fixedEvidence.runs[0].cartTransport).toBe('ok');
    expect(fixedEvidence.runs[0].receiptStatus).toBe('confirmed');
    expect(fixedEvidence.runs[1].cartTransport).toBe('ok');
    expect(fixedEvidence.runs[1].receiptStatus).toBe('confirmed');

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#export-evidence').click(),
    ]);
    expect(download.suggestedFilename()).toBe('cartwitness-evidence.json');
    const downloadPath = await download.path();
    expect(downloadPath).not.toBeNull();
    const downloaded = JSON.parse(fs.readFileSync(downloadPath!, 'utf8'));
    expect(downloaded.runs).toEqual(fixedEvidence.runs);
    expect({ ...downloaded, generatedAt: 'ignored' }).toEqual({
      ...fixedEvidence,
      generatedAt: 'ignored',
    });
    expect(downloaded.runs).toHaveLength(2);
    expect(
      downloaded.runs.map((run: { observedNetworkReceipt: { variantId: string } | null }) =>
        run.observedNetworkReceipt?.variantId,
      ),
    ).toEqual(observedCartIds);
    expect(
      downloaded.runs.map((run: { returnedCartItem: { variantId: string } | null }) =>
        run.returnedCartItem?.variantId,
      ),
    ).toEqual(observedCartIds);

    expect(offLoopback).toEqual([]);
  } finally {
    await context.close();
  }
});

test('demo smoke: failed cart transport is unconfirmed and never a pass', async ({ browser }) => {
  const { context, page, offLoopback } = await openIsolatedDemo(browser, { width: 1440, height: 1000 });

  try {
    await page.route('**/api/cart', async (route) => {
      if (route.request().method() === 'POST') {
        await route.abort();
        return;
      }
      await route.continue();
    });

    await page.goto('/');
    await page.locator('.cw-mode button[data-mode="fixed"]').click();
    const frame = page.frameLocator('#shop-frame');
    await expect(frame.getByTestId('selected-size')).toHaveText('XS');
    await expect(frame.getByTestId('lookup')).toHaveText('Ready');

    await frame.getByRole('radio', { name: 'M', exact: true }).check();
    await expect(frame.getByTestId('lookup')).toHaveText('Ready');
    await expect(frame.getByTestId('add')).toBeEnabled();
    await frame.getByTestId('add').click();
    await expect(frame.getByTestId('cart')).toHaveText('Cart error');

    await expect(page.locator('#field-visible')).toHaveText('M');
    await expect(page.locator('#field-expected')).toHaveText('variant-m');
    await expect(page.locator('#field-sent')).toHaveText('variant-m');
    await expect(page.locator('#field-returned')).toHaveText('Unconfirmed · cart transport failed');
    await expect(page.locator('#verdict-request')).toHaveText('MATCH');
    await expect(page.locator('#verdict-receipt')).toHaveText('INCONCLUSIVE');
    await expect(page.locator('#verdict-overall')).toHaveText('INCONCLUSIVE');
    await expect(page.getByTestId('ledger-verdict-fixed')).toHaveText('INCONCLUSIVE');

    const evidence = JSON.parse((await page.locator('#json-preview').textContent()) ?? '{}');
    expect(evidence.runs).toHaveLength(1);
    expect(evidence.runs[0].cartTransport).toBe('failed');
    expect(evidence.runs[0].receiptStatus).toBe('unconfirmed');
    expect(evidence.runs[0].returnedCartItem).toBeNull();
    expect(evidence.runs[0].observedNetworkReceipt).toBeNull();
    expect(evidence.runs[0].checker).toEqual({
      request: 'match',
      receipt: 'inconclusive',
      overall: 'inconclusive',
    });
    expect(evidence.runs[0].checker.overall).not.toBe('match');

    expect(offLoopback).toEqual([]);
  } finally {
    await context.close();
  }
});

test('demo smoke: click-time snapshot survives a same-task size change after Add', async ({ browser }) => {
  const { context, page, offLoopback } = await openIsolatedDemo(browser, { width: 1440, height: 1000 });

  try {
    await page.goto('/');
    const frame = page.frameLocator('#shop-frame');
    await frame.getByRole('radio', { name: 'M', exact: true }).check();
    await expect(frame.getByTestId('selected-size')).toHaveText('M');
    await expect(frame.getByTestId('lookup')).toHaveText('Ready');
    await expect(frame.getByTestId('add')).toBeEnabled();

    await page.evaluate(() => {
      const frameEl = document.getElementById('shop-frame') as HTMLIFrameElement;
      const doc = frameEl.contentDocument;
      if (!doc) {
        throw new Error('Missing shop iframe document');
      }
      const add = doc.querySelector('[data-testid="add"]') as HTMLButtonElement;
      const next = doc.querySelector('input[name="size"][value="L"]') as HTMLInputElement;
      add.click();
      next.click();
    });

    await expect(page.locator('#field-visible')).toHaveText('M');
    await expect(frame.getByTestId('selected-size')).toHaveText('L');
    await expect(frame.getByTestId('cart')).toHaveText('M:variant-m');

    const evidence = JSON.parse((await page.locator('#json-preview').textContent()) ?? '{}');
    expect(evidence.runs).toHaveLength(1);
    expect(evidence.runs[0].selectedSizeAtClick).toBe('M');
    expect(evidence.runs[0].outgoingCartRequest).toEqual({ variantId: 'variant-m' });
    expect(evidence.runs[0].returnedCartItem).toEqual({ size: 'M', variantId: 'variant-m' });
    expect(evidence.runs[0].checker).toEqual({
      request: 'match',
      receipt: 'match',
      overall: 'match',
    });
    expect(offLoopback).toEqual([]);
  } finally {
    await context.close();
  }
});

test('narrow UI smoke: demo and shop fit a 390px viewport', async ({ browser }) => {
  const { context, page, offLoopback } = await openIsolatedDemo(browser, { width: 390, height: 844 });

  try {
    await page.goto('/');
    const frame = page.frameLocator('#shop-frame');
    await expect(frame.getByTestId('selected-size')).toHaveText('XS');
    await expect(frame.getByTestId('lookup')).toHaveText('Ready');

    const consoleOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(consoleOverflow.scrollWidth).toBeLessThanOrEqual(consoleOverflow.innerWidth);

    const frameOverflow = await frame.locator('html').evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(frameOverflow.scrollWidth).toBeLessThanOrEqual(frameOverflow.innerWidth);

    for (const selector of ['#hold-toggle', '#release-variant', '#replay-fixed', '#reset-run', '#export-evidence']) {
      const box = await page.locator(selector).boundingBox();
      expect(box, `${selector} should be laid out`).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    }

    await frame.getByRole('radio', { name: 'M', exact: true }).check();
    await expect(frame.getByTestId('lookup')).toHaveText('Ready');
    await expect(frame.getByTestId('add')).toBeEnabled();

    expect(offLoopback).toEqual([]);
  } finally {
    await context.close();
  }
});
