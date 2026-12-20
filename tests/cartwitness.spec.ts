import { test, expect, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { compare } from '../src/checker';

const SIZES = ['XS', 'M', 'L'] as const;
type Size = (typeof SIZES)[number];
type Mode = 'bug' | 'fixed';
type CartRequest = { variantId: string };
type CartItem = { size: Size; variantId: string };
type CartResponse = { items: CartItem[] };
type Evidence = {
  case: string;
  selectedSizeAtClick: Size;
  expectedVariantId: string;
  outgoingCartRequest: CartRequest | null;
  returnedCartItem: CartItem | null;
  requestMatchesSelection: boolean;
  returnedMatchesSelection: boolean;
  verdict: 'match' | 'mismatch';
};

const CATALOGUE: Record<Size, string> = {
  XS: 'variant-xs',
  M: 'variant-m',
  L: 'variant-l',
};

const CATALOGUE_BY_VARIANT: Record<string, Size> = {
  [CATALOGUE.XS]: 'XS',
  [CATALOGUE.M]: 'M',
  [CATALOGUE.L]: 'L',
};

const ITEMS_BY_VARIANT: Record<string, CartItem> = {
  [CATALOGUE.XS]: { size: 'XS', variantId: CATALOGUE.XS },
  [CATALOGUE.M]: { size: 'M', variantId: CATALOGUE.M },
  [CATALOGUE.L]: { size: 'L', variantId: CATALOGUE.L },
};

const ROOT = path.resolve(__dirname, '..');
const SHOP_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const APP_JS = fs.readFileSync(path.join(ROOT, 'dist', 'app.js'), 'utf8');

async function openShop(page: Page, options: { mode: Mode; delayM: boolean }) {
  let cartRequest: CartRequest | null = null;
  let cartResponse: CartResponse | null = null;
  let signalMStarted!: () => void;
  const mLookupStarted = new Promise<void>((resolve) => {
    signalMStarted = resolve;
  });
  let releaseM!: () => void;
  const mGate = new Promise<void>((resolve) => {
    releaseM = resolve;
  });

  await page.route(/^http:\/\/cartwitness\.test\//, async (route) => {
    const request = route.request();
    const url = new URL(request.url());

    if (url.pathname === '/') {
      await route.fulfill({ status: 200, contentType: 'text/html', body: SHOP_HTML });
      return;
    }

    if (url.pathname === '/app.js') {
      await route.fulfill({ status: 200, contentType: 'text/javascript', body: APP_JS });
      return;
    }

    if (url.pathname.startsWith('/api/variants/')) {
      const size = decodeURIComponent(url.pathname.slice('/api/variants/'.length)) as Size;
      if (size === 'M' && options.delayM) {
        signalMStarted();
        await mGate;
      }
      const variantId = CATALOGUE[size];
      if (!variantId) {
        await route.fulfill({
          status: 404,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'unknown size' }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ variantId }),
      });
      return;
    }

    if (url.pathname === '/api/cart' && request.method() === 'POST') {
      const body = request.postDataJSON() as CartRequest;
      cartRequest = body;
      const item = ITEMS_BY_VARIANT[body.variantId];
      cartResponse = { items: item ? [item] : [] };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(cartResponse),
      });
      return;
    }

    await route.abort();
  });

  await page.goto(`http://cartwitness.test/?mode=${options.mode}`);

  const addButton = page.getByTestId('add');
  const lookupStatus = page.getByTestId('lookup');
  const selectedSizeEl = page.getByTestId('selected-size');
  const cart = page.getByTestId('cart');

  await expect(selectedSizeEl).toHaveText('XS');
  await expect(lookupStatus).toHaveText('Ready');
  await expect(addButton).toBeEnabled();

  const readSelectedSize = async (): Promise<Size> => {
    const checked = await page.locator('input[name="size"]:checked').inputValue();
    const shown = (await selectedSizeEl.textContent())?.trim() ?? '';
    if (checked !== shown) {
      throw new Error(`Visible size mismatch: checked=${checked}, shown=${shown}`);
    }
    if (!SIZES.includes(checked as Size)) {
      throw new Error(`Unknown selected size: ${checked}`);
    }
    return checked as Size;
  };

  const readEvidence = async (caseName: string, selectedSizeAtClick: Size): Promise<Evidence> => {
    const expectedVariantId = CATALOGUE[selectedSizeAtClick];
    const outgoing = cartRequest;
    const returned = cartResponse?.items[0] ?? null;
    const report = compare({
      visibleSelectedSize: selectedSizeAtClick,
      catalogue: CATALOGUE_BY_VARIANT,
      observedOutgoingVariantId: outgoing?.variantId ?? null,
      returnedCartItem: returned,
    });
    const requestMatchesSelection = report.request === 'match';
    const returnedMatchesSelection = report.receipt === 'match';
    return {
      case: caseName,
      selectedSizeAtClick,
      expectedVariantId,
      outgoingCartRequest: outgoing,
      returnedCartItem: returned,
      requestMatchesSelection,
      returnedMatchesSelection,
      verdict: report.overall === 'match' ? 'match' : 'mismatch',
    };
  };

  return {
    addButton,
    lookupStatus,
    cart,
    mLookupStarted,
    releaseMLookup: () => releaseM(),
    readSelectedSize,
    readEvidence,
  };
}

test('settled: happy path adds the selected M', async ({ page }) => {
  const shop = await openShop(page, { mode: 'bug', delayM: false });
  await page.getByRole('radio', { name: 'M', exact: true }).check();
  await expect(shop.lookupStatus).toHaveText('Ready');
  await expect(shop.addButton).toBeEnabled();
  const selectedSizeAtClick = await shop.readSelectedSize();
  await shop.addButton.click();
  await expect(shop.cart).toHaveText(/.+/);
  const evidence = await shop.readEvidence('settled', selectedSizeAtClick);
  console.log(`CARTWITNESS_EVIDENCE ${JSON.stringify(evidence)}`);
  expect(evidence.selectedSizeAtClick).toBe('M');
  expect(evidence.outgoingCartRequest?.variantId).toBe(CATALOGUE.M);
  expect(evidence.returnedCartItem).toEqual(ITEMS_BY_VARIANT[CATALOGUE.M]);
  expect(evidence.verdict).toBe('match');
});

test('bug: Add during pending M lookup sends XS', async ({ page }) => {
  const shop = await openShop(page, { mode: 'bug', delayM: true });
  await page.getByRole('radio', { name: 'M', exact: true }).check();
  await shop.mLookupStarted;
  await expect(shop.lookupStatus).toHaveText('Checking M');
  await expect(shop.addButton).toBeEnabled();
  const selectedSizeAtClick = await shop.readSelectedSize();
  await shop.addButton.click();
  await expect(shop.cart).toHaveText(/.+/);
  shop.releaseMLookup();
  await expect(shop.lookupStatus).toHaveText('Ready');
  const evidence = await shop.readEvidence('bug', selectedSizeAtClick);
  console.log(`CARTWITNESS_EVIDENCE ${JSON.stringify(evidence)}`);
  expect(evidence.selectedSizeAtClick).toBe('M');
  expect(evidence.expectedVariantId).toBe(CATALOGUE.M);
  expect(evidence.outgoingCartRequest?.variantId).toBe(CATALOGUE.XS);
  expect(evidence.returnedCartItem).toEqual(ITEMS_BY_VARIANT[CATALOGUE.XS]);
  expect(evidence.requestMatchesSelection).toBe(false);
  expect(evidence.returnedMatchesSelection).toBe(false);
  expect(evidence.verdict).toBe('mismatch');
});

test('fixed: Add waits for pending M lookup, then sends M', async ({ page }) => {
  const shop = await openShop(page, { mode: 'fixed', delayM: true });
  await page.getByRole('radio', { name: 'M', exact: true }).check();
  await shop.mLookupStarted;
  await expect(shop.lookupStatus).toHaveText('Checking M');
  await expect(shop.addButton).toBeDisabled();
  shop.releaseMLookup();
  await expect(shop.lookupStatus).toHaveText('Ready');
  await expect(shop.addButton).toBeEnabled();
  const selectedSizeAtClick = await shop.readSelectedSize();
  await shop.addButton.click();
  await expect(shop.cart).toHaveText(/.+/);
  const evidence = await shop.readEvidence('fixed', selectedSizeAtClick);
  console.log(`CARTWITNESS_EVIDENCE ${JSON.stringify(evidence)}`);
  expect(evidence.selectedSizeAtClick).toBe('M');
  expect(evidence.outgoingCartRequest?.variantId).toBe(CATALOGUE.M);
  expect(evidence.returnedCartItem).toEqual(ITEMS_BY_VARIANT[CATALOGUE.M]);
  expect(evidence.requestMatchesSelection).toBe(true);
  expect(evidence.returnedMatchesSelection).toBe(true);
  expect(evidence.verdict).toBe('match');
});
