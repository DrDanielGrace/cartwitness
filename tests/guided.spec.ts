import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

const BASE_URL = 'http://127.0.0.1:4173';

type Guided = {
  context: BrowserContext;
  page: Page;
  cartPosts: string[];
  offLoopback: string[];
};

async function openGuided(
  browser: Browser,
  viewport: { width: number; height: number },
): Promise<Guided> {
  const context = await browser.newContext({ baseURL: BASE_URL, viewport });
  const cartPosts: string[] = [];
  const offLoopback: string[] = [];

  context.on('request', (request) => {
    const url = new URL(request.url());
    const allowed =
      url.protocol === 'data:' ||
      (url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port === '4173');
    if (!allowed) {
      offLoopback.push(request.url());
    }
    if (request.method() === 'POST' && url.pathname === '/api/cart') {
      try {
        const body = request.postDataJSON() as { variantId?: string };
        if (typeof body?.variantId === 'string') {
          cartPosts.push(body.variantId);
        }
      } catch {
        // Ignore malformed local requests; exact IDs are asserted below.
      }
    }
  });

  const page = await context.newPage();
  await page.goto('/');
  return { context, page, cartPosts, offLoopback };
}

test('guided: one click runs the live M demo and records both receipts', async ({ browser }) => {
  const { context, page, cartPosts, offLoopback } = await openGuided(browser, {
    width: 1280,
    height: 900,
  });
  let releaseM: (() => void) | null = null;

  try {
    await expect(page).toHaveTitle(/CartWitness/);
    await expect(page.locator('#hero-title')).toContainText('You picked M. The cart got XS.');
    await expect(page.locator('input[name="demo-size"][value="M"]')).toBeChecked();
    await expect(page.locator('#before-status')).toContainText(/example|nothing recorded/i);
    await expect(page.locator('#after-status')).toContainText(/example|nothing recorded/i);
    await expect(page.locator('#before-verdict')).toHaveText('WAITING');
    await expect(page.locator('#after-verdict')).toHaveText('WAITING');
    await expect(page.locator('#demo-result')).toHaveAttribute('data-outcome', 'idle');
    await expect(page.locator('#demo-progress')).toHaveAttribute('role', 'status');
    await expect(page.locator('#run-demo')).toBeEnabled();

    let signalMStarted!: () => void;
    const mStarted = new Promise<void>((resolve) => {
      signalMStarted = resolve;
    });
    let releaseMGate!: () => void;
    const mGate = new Promise<void>((resolve) => {
      releaseMGate = resolve;
    });
    releaseM = releaseMGate;
    await page.route('**/api/variants/M', async (route) => {
      signalMStarted();
      await mGate;
      await route.continue();
    });

    await page.locator('#run-demo').click();
    await mStarted;
    await expect(page.locator('#run-demo')).toBeDisabled();
    await expect(page.locator('input[name="demo-size"][value="M"]')).toBeDisabled();
    await expect(page.locator('#hold-toggle')).toBeDisabled();
    await expect(page.locator('#replay-fixed')).toBeDisabled();
    await expect(page.locator('#reset-run')).toBeDisabled();
    releaseM();
    releaseM = null;

    await expect(page.locator('#before-status')).toContainText('Recorded live', {
      timeout: 15000,
    });
    await expect(page.locator('#before-picked')).toHaveText('M');
    await expect(page.locator('#before-sent')).toHaveText('variant-xs');
    await expect(page.locator('#before-got')).toHaveText('XS · variant-xs');
    await expect(page.locator('#before-verdict')).toHaveText('MISMATCH');
    await expect(page.locator('#before-why')).toContainText(
      'The shop was still updating your size when Add was pressed.',
    );

    await expect(page.locator('#after-status')).toContainText('Recorded live', {
      timeout: 15000,
    });
    await expect(page.locator('#after-picked')).toHaveText('M');
    await expect(page.locator('#after-sent')).toHaveText('variant-m');
    await expect(page.locator('#after-got')).toHaveText('M · variant-m');
    await expect(page.locator('#after-verdict')).toHaveText('MATCH');
    await expect(page.locator('#after-why')).toContainText('Add waited for the selected size.');

    await expect(page.locator('#cart-got-size')).toHaveText('XS');
    await expect(page.locator('#demo-result')).toHaveAttribute('data-outcome', 'match');
    await expect(page.locator('#demo-result')).toContainText('Complete comparison');
    await expect(page.locator('#demo-progress')).toContainText('Demo finished', {
      timeout: 15000,
    });
    await expect(page.locator('#run-demo')).toBeEnabled();
    await expect(page.locator('input[name="demo-size"][value="M"]')).toBeEnabled();
    await expect(page.locator('#hold-toggle')).toBeEnabled();

    await expect(page.getByTestId('ledger-verdict-bug')).toHaveText('MISMATCH');
    await expect(page.getByTestId('ledger-verdict-fixed')).toHaveText('MATCH');
    const frame = page.frameLocator('#shop-frame');
    await expect(frame.getByTestId('cart')).toHaveText('M:variant-m');

    expect(cartPosts).toEqual(['variant-xs', 'variant-m']);
    expect(offLoopback).toEqual([]);
  } finally {
    releaseM?.();
    await context.close();
  }
});

test('guided: repeating with L records new run IDs and the L choice', async ({ browser }) => {
  const { context, page, cartPosts } = await openGuided(browser, { width: 1280, height: 900 });

  try {
    await page.locator('#run-demo').click();
    await expect(page.locator('#after-verdict')).toHaveText('MATCH', { timeout: 15000 });
    const firstBeforeStatus = await page.locator('#before-status').textContent();

    await page.locator('input[name="demo-size"][value="L"]').check();
    await expect(page.locator('#picked-size')).toHaveText('L');
    await expect(page.locator('#hero-title')).toContainText('You picked L.');

    await page.locator('#run-demo').click();
    await expect(page.locator('#before-picked')).toHaveText('L', { timeout: 15000 });
    await expect(page.locator('#before-status')).toContainText('Recorded live');
    const secondBeforeStatus = await page.locator('#before-status').textContent();
    expect(secondBeforeStatus).not.toBe(firstBeforeStatus);
    expect(secondBeforeStatus).toContain('bug-3');

    await expect(page.locator('#before-sent')).toHaveText('variant-xs');
    await expect(page.locator('#before-got')).toHaveText('XS · variant-xs');
    await expect(page.locator('#before-verdict')).toHaveText('MISMATCH');

    await expect(page.locator('#after-picked')).toHaveText('L', { timeout: 15000 });
    await expect(page.locator('#after-status')).toContainText('Recorded live');
    expect(await page.locator('#after-status').textContent()).toContain('fixed-4');
    await expect(page.locator('#after-sent')).toHaveText('variant-l');
    await expect(page.locator('#after-got')).toHaveText('L · variant-l');
    await expect(page.locator('#after-verdict')).toHaveText('MATCH');
    await expect(page.locator('#after-why')).toContainText('Add waited for the selected size.');

    await expect(page.locator('#demo-result')).toHaveAttribute('data-outcome', 'match');
    await expect(page.locator('#demo-result')).toContainText(
      'you picked L, the buggy shop sent XS; after the fix the same choice sent L',
    );
    await expect(page.locator('#run-demo')).toBeEnabled();

    const frame = page.frameLocator('#shop-frame');
    await expect(frame.getByTestId('cart')).toHaveText('L:variant-l');

    expect(cartPosts).toEqual(['variant-xs', 'variant-m', 'variant-xs', 'variant-l']);
  } finally {
    await context.close();
  }
});

test('guided: run button is visible without scrolling on a 375x667 phone', async ({ browser }) => {
  const { context, page } = await openGuided(browser, { width: 375, height: 667 });

  try {
    const box = await page.locator('#run-demo').boundingBox();
    expect(box, '#run-demo should be laid out').not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(667);

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);

    const before = await page.locator('#before').boundingBox();
    const after = await page.locator('#after').boundingBox();
    expect(before).not.toBeNull();
    expect(after).not.toBeNull();
    expect(after!.y).toBeGreaterThanOrEqual(before!.y + before!.height - 1);

    const demoProgress = await page.locator('#demo-progress').boundingBox();
    expect(demoProgress, '#demo-progress should be laid out').not.toBeNull();
    expect(demoProgress!.x).toBeGreaterThanOrEqual(0);
    expect(demoProgress!.x + demoProgress!.width).toBeLessThanOrEqual(375);
  } finally {
    await context.close();
  }
});

test('guided: fixed POST returning wrong XS is a mismatch warning, never green success', async ({ browser }) => {
  const { context, page } = await openGuided(browser, { width: 1280, height: 900 });

  try {
    let cartPostCount = 0;
    await page.route('**/api/cart', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue();
        return;
      }
      cartPostCount += 1;
      if (cartPostCount === 2) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ items: [{ size: 'XS', variantId: 'variant-xs' }] }),
        });
        return;
      }
      await route.continue();
    });

    await page.locator('#run-demo').click();
    await expect(page.locator('#before-verdict')).toHaveText('MISMATCH', { timeout: 15000 });
    await expect(page.locator('#after-verdict')).toHaveText('MISMATCH', { timeout: 15000 });
    await expect(page.locator('#after-picked')).toHaveText('M');
    await expect(page.locator('#after-sent')).toHaveText('variant-m');
    await expect(page.locator('#after-got')).toHaveText('XS · variant-xs');

    await expect(page.locator('#demo-result')).toHaveAttribute('data-outcome', 'mismatch');
    await expect(page.locator('#demo-result')).not.toHaveAttribute('data-outcome', 'match');
    await expect(page.locator('#demo-result')).toContainText('Fix failed');
    await expect(page.locator('#demo-result')).not.toContainText('Complete comparison');
    await expect(page.locator('#demo-progress')).toContainText('fix did not match', {
      timeout: 15000,
    });
    expect(cartPostCount).toBe(2);
    await expect(page.locator('#run-demo')).toBeEnabled();
  } finally {
    await context.close();
  }
});

test('guided: failed cart transport is never reported as a success', async ({ browser }) => {
  const { context, page } = await openGuided(browser, { width: 1280, height: 900 });

  try {
    await page.route('**/api/cart', async (route) => {
      if (route.request().method() === 'POST') {
        await route.abort();
        return;
      }
      await route.continue();
    });

    await page.locator('#run-demo').click();
    await expect(page.locator('#before-verdict')).toHaveText('MISMATCH', {
      timeout: 15000,
    });
    await expect(page.locator('#before-got')).toContainText('unconfirmed');
    await expect(page.locator('#before-why')).toContainText('could not be confirmed');

    await expect(page.locator('#after-verdict')).toHaveText('INCONCLUSIVE', {
      timeout: 15000,
    });
    await expect(page.locator('#after-got')).toContainText('unconfirmed');

    await expect(page.locator('#demo-result')).toHaveAttribute('data-outcome', 'inconclusive');
    await expect(page.locator('#demo-result')).toContainText('Inconclusive');
    await expect(page.locator('#demo-result')).not.toContainText('Complete comparison');
    await expect(page.locator('#run-demo')).toBeEnabled();
    await expect(page.locator('#hold-toggle')).toBeEnabled();
  } finally {
    await context.close();
  }
});
