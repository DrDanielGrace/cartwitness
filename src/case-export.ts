import { validatePlan } from './case-runner.js';
import type {Plan} from './case-runner.js';

const literal = (value: string): string => JSON.stringify(value);

function shirtTest(plan: Plan): string {
  const choice = literal(plan.choice);
  const timing = literal(plan.timing);
  return String.raw`import { test, expect, type Response } from '@playwright/test';
import { compare } from '../src/checker';

const MODE = process.env.CARTWITNESS_MODE === 'bug' ? 'bug' : 'fixed';
const CHOICE = ${choice};
const TIMING = ${timing};
const VARIANTS: Record<string, string> = { M: 'variant-m', L: 'variant-l' };
const CATALOGUE: Record<string, string> = {
  'variant-xs': 'XS',
  'variant-m': 'M',
  'variant-l': 'L',
};
const EXPECTED_VARIANT = VARIANTS[CHOICE];

const normalize = (value: string | null | undefined): string =>
  (value ?? '').trim().replace(/\s+/g, ' ');

function isCartResponse(candidate: Response): boolean {
  return new URL(candidate.url()).pathname === '/api/cart' && candidate.request().method() === 'POST';
}

test('cartwitness shirt ' + CHOICE + ' ' + TIMING + ' reproduction', async ({ page }) => {
  const posts: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname !== '/api/cart' || request.method() !== 'POST') {
      return;
    }
    try {
      const body = request.postDataJSON() as { variantId?: unknown };
      posts.push(typeof body.variantId === 'string' ? body.variantId : '');
    } catch {
      posts.push('');
    }
  });

  let signalLookupStarted: () => void = () => undefined;
  const lookupStarted = new Promise<void>((resolve) => {
    signalLookupStarted = resolve;
  });
  let releaseLookup: () => void = () => undefined;
  const holdGate = new Promise<void>((resolve) => {
    releaseLookup = resolve;
  });
  const variantPath = '/api/variants/' + encodeURIComponent(CHOICE);
  if (TIMING === 'pending') {
    await page.route(
      (url) => url.pathname === variantPath,
      async (route) => {
        signalLookupStarted();
        await holdGate;
        await route.continue();
      },
    );
  }

  try {
    await page.goto('./?mode=' + MODE);
    const selected = page.getByTestId('selected-size');
    const lookup = page.getByTestId('lookup');
    const add = page.getByTestId('add');
    await expect(selected).toHaveText('XS');
    await expect(lookup).toHaveText('Ready');
    await expect(add).toBeEnabled();

    const readVisibleChoice = async (): Promise<string> => {
      const checked = await page.locator('input[name="size"]:checked').inputValue();
      const shown = normalize(await selected.textContent());
      expect(shown).toBe(checked);
      expect(shown).toBe(CHOICE);
      return shown;
    };

    const captureAdd = async (): Promise<{ response: Response; visible: string }> => {
      const visible = await readVisibleChoice();
      const [response] = await Promise.all([
        page.waitForResponse(isCartResponse),
        add.click(),
      ]);
      return { response, visible };
    };

    await page.getByRole('radio', { name: CHOICE, exact: true }).check();
    let evidence: { response: Response; visible: string };
    if (TIMING === 'pending') {
      await lookupStarted;
      await expect(lookup).toHaveText('Checking ' + CHOICE);
      if (MODE === 'fixed') {
        await expect(add).toBeDisabled();
        await add.dispatchEvent('click');
        await page.waitForTimeout(150);
        expect(posts).toEqual([]);
        releaseLookup();
        await expect(lookup).toHaveText('Ready');
        await expect(add).toBeEnabled();
        evidence = await captureAdd();
      } else {
        await expect(add).toBeEnabled();
        evidence = await captureAdd();
        releaseLookup();
      }
    } else {
      await expect(lookup).toHaveText('Ready');
      await expect(add).toBeEnabled();
      evidence = await captureAdd();
    }

    const { response, visible } = evidence;
    expect(response.status()).toBe(200);
    expect(response.request().redirectedFrom()).toBeNull();
    const outgoing = response.request().postDataJSON() as { variantId?: unknown };
    const body = await response.json() as { items?: Array<{ size?: unknown; variantId?: unknown }> };
    const item = body.items?.length === 1 ? body.items[0] : null;
    const outgoingId = typeof outgoing.variantId === 'string' ? outgoing.variantId : null;
    const returned = item && typeof item.size === 'string' && typeof item.variantId === 'string'
      ? { size: item.size, variantId: item.variantId }
      : null;
    const report = compare({
      visibleSelectedSize: visible,
      catalogue: CATALOGUE,
      observedOutgoingVariantId: outgoingId,
      returnedCartItem: returned,
    });
    expect(report.overall).toBe('match');
    expect(outgoingId).toBe(EXPECTED_VARIANT);
    expect(posts).toEqual([EXPECTED_VARIANT]);
    expect(returned).toEqual({ size: CHOICE, variantId: EXPECTED_VARIANT });
    expect(returned?.variantId).toBe(outgoingId);
  } finally {
    releaseLookup();
  }
});
`;
}

function printTest(plan: Plan): string {
  const choice = literal(plan.choice);
  const timing = literal(plan.timing);
  return String.raw`import { test, expect, type Response } from '@playwright/test';
import { compare } from '../src/checker';

const MODE = process.env.CARTWITNESS_MODE === 'bug' ? 'bug' : 'fixed';
const CHOICE = ${choice};
const TIMING = ${timing};
const SKU_BY_CHOICE: Record<string, string> = {
  'Clay A4': '810',
  'Ink A3': '720',
  'Ink A4': '710',
};
const CATALOGUE: Record<string, string> = {
  '710': 'Ink A4',
  '720': 'Ink A3',
  '810': 'Clay A4',
};
const EXPECTED_SKU = Object.hasOwn(SKU_BY_CHOICE, CHOICE) ? SKU_BY_CHOICE[CHOICE] : null;

const normalize = (value: string | null | undefined): string =>
  (value ?? '').trim().replace(/\s+/g, ' ');

function isBagResponse(candidate: Response): boolean {
  return new URL(candidate.url()).pathname === '/api/prints/bag' && candidate.request().method() === 'POST';
}

async function assertBagEvidence(response: Response, visible: string): Promise<void> {
  expect(response.status()).toBe(200);
  expect(response.request().redirectedFrom()).toBeNull();
  const outgoing = response.request().postDataJSON() as { sku?: unknown };
  const body = await response.json() as {
    line?: { sku?: unknown; colour?: unknown; format?: unknown };
  };
  const line = body.line ?? null;
  const outgoingId = typeof outgoing.sku === 'number' && Number.isInteger(outgoing.sku)
    ? String(outgoing.sku)
    : null;
  const returnedId = line && typeof line.sku === 'number' && Number.isInteger(line.sku)
    ? String(line.sku)
    : null;
  const returnedLabel = line && typeof line.colour === 'string' && typeof line.format === 'string'
    ? normalize(line.colour + ' ' + line.format)
    : null;
  const report = compare({
    visibleSelectedSize: visible,
    catalogue: CATALOGUE,
    observedOutgoingVariantId: outgoingId,
    returnedCartItem: returnedLabel && returnedId ? { size: returnedLabel, variantId: returnedId } : null,
  });
  expect(report.overall).toBe('match');
  expect(returnedId).toBe(outgoingId);
  if (EXPECTED_SKU !== null) {
    expect(outgoingId).toBe(EXPECTED_SKU);
    expect(returnedId).toBe(EXPECTED_SKU);
  }
}

test('cartwitness print ' + CHOICE + ' ' + TIMING + ' reproduction', async ({ page }) => {
  const posts: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname !== '/api/prints/bag' || request.method() !== 'POST') {
      return;
    }
    try {
      const body = request.postDataJSON() as { sku?: unknown };
      posts.push(typeof body.sku === 'number' && Number.isInteger(body.sku) ? String(body.sku) : '');
    } catch {
      posts.push('');
    }
  });

  await page.goto('./prints?mode=' + MODE);
  const colour = page.locator('#colour');
  const format = page.locator('#format');
  const choice = page.locator('#choice');
  const availability = page.locator('#availability');
  const buy = page.locator('#buy');
  const [colourValue, formatValue] = CHOICE.split(' ');
  await colour.selectOption(colourValue);
  await format.selectOption(formatValue);
  await expect(choice).toHaveText(CHOICE);
  const visible = normalize(await choice.textContent());
  expect(visible).toBe(CHOICE);

  if (CHOICE === 'Clay A3') {
    await expect(availability).toHaveText('Unavailable');
    const wasDisabled = await buy.isDisabled();
    const responsePromise = page.waitForResponse(isBagResponse).catch(() => null);
    await buy.dispatchEvent('click');
    const response = await Promise.race([
      responsePromise,
      page.waitForTimeout(500).then(() => null),
    ]);
    if (response === null) {
      expect(wasDisabled).toBe(true);
      expect(posts).toEqual([]);
      return;
    }
    await assertBagEvidence(response, visible);
    return;
  }

  const [response] = await Promise.all([
    page.waitForResponse(isBagResponse),
    buy.click(),
  ]);
  await assertBagEvidence(response, visible);
  expect(posts).toEqual([EXPECTED_SKU]);
});
`;
}

export function exportTest(plan:Plan):string {
  validatePlan(plan);
  return plan.shop === 'shirt' ? shirtTest(plan) : printTest(plan);
}
