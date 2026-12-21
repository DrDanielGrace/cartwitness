import { test, expect, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Plan, Run } from '../src/case-runner';

const ROOT = path.resolve(__dirname, '..');
const ORIGIN = 'http://cartwitness.test';

const readAsset = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8');
const SHIRT_HTML = readAsset('index.html');
const PRINT_HTML = readAsset('prints.html');
const APP_JS = readAsset('dist/app.js');
const PRINTS_JS = readAsset('dist/prints.js');
const CHECKER_JS = readAsset('dist/checker.js');
const RUNNER_JS = readAsset('dist/case-runner.js');
const EXPORT_JS = readAsset('dist/case-export.js');

const HARNESS_HTML = '<!doctype html><html><body><iframe id="case-frame"></iframe></body></html>';

const SHIRT_ITEMS: Record<string, { size: string; variantId: string }> = {
  'variant-xs': { size: 'XS', variantId: 'variant-xs' },
  'variant-m': { size: 'M', variantId: 'variant-m' },
  'variant-l': { size: 'L', variantId: 'variant-l' },
};
const VARIANTS: Record<string, string> = { XS: 'variant-xs', M: 'variant-m', L: 'variant-l' };
const PRINT_ITEMS: Record<number, { sku: number; colour: string; format: string }> = {
  710: { sku: 710, colour: 'Ink', format: 'A4' },
  720: { sku: 720, colour: 'Ink', format: 'A3' },
  810: { sku: 810, colour: 'Clay', format: 'A4' },
};

type Mount = '' | '/fireworks';
type HarnessOptions = {
  mount?: Mount;
  rewriteApi?: boolean;
  bagFailures?: number;
};
type HarnessState = {
  cartPosts: string[];
  bagPosts: string[];
  bagFailures: number;
};
type CaseResult = {
  before: Run;
  after: Run;
};
type HarnessRun = {
  result: CaseResult;
  progress: string[];
  frameSrc: string | null;
  state: HarnessState;
};

function mountedApiScript(source: string): string {
  return source.replaceAll('/api/', './api/');
}

async function installHarness(page: Page, options: HarnessOptions = {}): Promise<HarnessState> {
  const mount = options.mount ?? '';
  const rewriteApi = options.rewriteApi === true;
  const apiBase = rewriteApi ? mount : '';
  const state: HarnessState = {
    cartPosts: [],
    bagPosts: [],
    bagFailures: options.bagFailures ?? 0,
  };
  const appJs = rewriteApi ? mountedApiScript(APP_JS) : APP_JS;
  const printsJs = rewriteApi ? mountedApiScript(PRINTS_JS) : PRINTS_JS;
  const shirtPath = mount ? `${mount}/` : '/';
  const apiPath = (suffix: string): string => `${apiBase}/api${suffix}`;

  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== ORIGIN) {
      await route.abort();
      return;
    }
    const pathname = url.pathname;
    const method = request.method();
    const fulfill = (status: number, contentType: string, body = ''): Promise<void> =>
      route.fulfill({ status, contentType, body });

    if (method === 'GET' && pathname === `${mount}/harness`) {
      await fulfill(200, 'text/html; charset=utf-8', HARNESS_HTML);
      return;
    }
    if (method === 'GET' && pathname === shirtPath) {
      await fulfill(200, 'text/html; charset=utf-8', SHIRT_HTML);
      return;
    }
    if (method === 'GET' && pathname === `${mount}/prints`) {
      await fulfill(200, 'text/html; charset=utf-8', PRINT_HTML);
      return;
    }
    if (method === 'GET' && pathname === '/app.js') {
      await fulfill(200, 'text/javascript; charset=utf-8', appJs);
      return;
    }
    if (method === 'GET' && pathname === '/prints.js') {
      await fulfill(200, 'text/javascript; charset=utf-8', printsJs);
      return;
    }
    if (method === 'GET' && (pathname === '/case-runner.js' || pathname === `${mount}/case-runner.js`)) {
      await fulfill(200, 'text/javascript; charset=utf-8', RUNNER_JS);
      return;
    }
    if (method === 'GET' && (pathname === '/checker.js' || pathname === `${mount}/checker.js`)) {
      await fulfill(200, 'text/javascript; charset=utf-8', CHECKER_JS);
      return;
    }
    if (method === 'GET' && (pathname === '/case-export.js' || pathname === `${mount}/case-export.js`)) {
      await fulfill(200, 'text/javascript; charset=utf-8', EXPORT_JS);
      return;
    }
    if (method === 'GET' && (pathname === '/styles.css' || pathname === '/prints.css')) {
      await fulfill(200, 'text/css; charset=utf-8', '');
      return;
    }
    if (method === 'GET' && pathname.startsWith(apiPath('/variants/'))) {
      const size = decodeURIComponent(pathname.slice(apiPath('/variants/').length));
      const variantId = VARIANTS[size];
      if (!variantId) {
        await fulfill(404, 'application/json', JSON.stringify({ error: 'unknown size' }));
        return;
      }
      await fulfill(200, 'application/json', JSON.stringify({ variantId }));
      return;
    }
    if (method === 'POST' && pathname === apiPath('/cart')) {
      const body = request.postDataJSON() as { variantId?: unknown };
      const variantId = typeof body.variantId === 'string' ? body.variantId : '';
      state.cartPosts.push(variantId);
      const item = SHIRT_ITEMS[variantId];
      await fulfill(200, 'application/json', JSON.stringify({ items: item ? [item] : [] }));
      return;
    }
    if (method === 'POST' && pathname === apiPath('/prints/bag')) {
      const body = request.postDataJSON() as { sku?: unknown };
      const sku = typeof body.sku === 'number' && Number.isInteger(body.sku) ? body.sku : null;
      state.bagPosts.push(sku === null ? '' : String(sku));
      const line = sku === null ? null : PRINT_ITEMS[sku];
      if (!line) {
        await fulfill(sku === null ? 400 : 404, 'application/json', JSON.stringify({ error: 'unknown sku' }));
        return;
      }
      const failed = state.bagFailures > 0;
      if (failed) {
        state.bagFailures -= 1;
      }
      await fulfill(failed ? 500 : 200, 'application/json', JSON.stringify({ line }));
      return;
    }
    if (method === 'GET' && (
      pathname === '/favicon.ico' ||
      pathname === '/favicon.svg' ||
      pathname === '/favicon-32.png' ||
      pathname === '/apple-touch-icon.png' ||
      pathname === '/cartwitness-share.png'
    )) {
      await route.fulfill({ status: 204, body: '' });
      return;
    }

    await fulfill(404, 'application/json', JSON.stringify({ error: 'not found', pathname }));
  });

  return state;
}

async function runInHarness(
  page: Page,
  plan: Plan,
  options: HarnessOptions = {},
): Promise<HarnessRun> {
  const state = await installHarness(page, options);
  const mount = options.mount ?? '';
  await page.goto(`${ORIGIN}${mount}/harness`);
  const outcome = await page.evaluate(async (rawPlan) => {
    const modulePath = new URL('./case-runner.js', location.href).href;
    const runner = await import(modulePath);
    const iframe = document.getElementById('case-frame');
    if (!(iframe instanceof HTMLIFrameElement)) {
      throw new Error('Missing runner iframe');
    }
    const progress: string[] = [];
    const result = await runner.runCase(rawPlan, iframe, (step: string) => {
      progress.push(step);
    });
    return { result, progress, frameSrc: iframe.getAttribute('src') };
  }, plan) as { result: CaseResult; progress: string[]; frameSrc: string | null };
  return { ...outcome, state };
}

function expectShirtEvidence(run: Run, choice: 'M' | 'L', variantId: string): void {
  expect(run).toMatchObject({
    choice,
    sent: variantId,
    received: choice,
    receivedId: variantId,
    status: 200,
    outcome: 'match',
  });
}

for (const choice of ['M', 'L'] as const) {
  test(`shirt ${choice} pending becomes mismatch before and blocked after`, async ({ page }) => {
    const plan: Plan = {
      shop: 'shirt',
      choice,
      timing: 'pending',
      hypothesis: 'customer-visible hypothesis',
      advice: 'customer-visible advice',
    };
    const { result, progress, frameSrc, state } = await runInHarness(page, plan);
    const expectedVariant = choice === 'M' ? 'variant-m' : 'variant-l';

    expect(result.before).toMatchObject({
      choice,
      sent: 'variant-xs',
      received: 'XS',
      receivedId: 'variant-xs',
      status: 200,
      outcome: 'mismatch',
    });
    expect(result.after).toMatchObject({
      choice,
      sent: expectedVariant,
      received: choice,
      receivedId: expectedVariant,
      status: 200,
      outcome: 'match',
    });
    expect(state.cartPosts).toEqual(['variant-xs', expectedVariant]);
    expect(progress.length).toBeGreaterThan(0);
    expect(frameSrc).toBe('about:blank');
  });
}

test('shirt M settled control matches before and after exactly once each', async ({ page }) => {
  const plan: Plan = {
    shop: 'shirt',
    choice: 'M',
    timing: 'settled',
    hypothesis: 'customer-visible hypothesis',
    advice: 'customer-visible advice',
  };
  const { result, state } = await runInHarness(page, plan);

  expectShirtEvidence(result.before, 'M', 'variant-m');
  expectShirtEvidence(result.after, 'M', 'variant-m');
  expect(state.cartPosts).toEqual(['variant-m', 'variant-m']);
});

test('print Clay A3 is a real mismatch before and blocked after', async ({ page }) => {
  const plan: Plan = {
    shop: 'print',
    choice: 'Clay A3',
    timing: 'settled',
    hypothesis: 'customer-visible hypothesis',
    advice: 'customer-visible advice',
  };
  const { result, state } = await runInHarness(page, plan);

  expect(result.before).toMatchObject({
    choice: 'Clay A3',
    sent: '810',
    received: 'Clay A4',
    receivedId: '810',
    status: 200,
    outcome: 'mismatch',
  });
  expect(result.after).toMatchObject({
    choice: 'Clay A3',
    sent: null,
    received: null,
    receivedId: null,
    status: null,
    outcome: 'blocked',
  });
  expect(state.bagPosts).toEqual(['810']);
});

test('print Ink A3 control matches before and after exactly once each', async ({ page }) => {
  const plan: Plan = {
    shop: 'print',
    choice: 'Ink A3',
    timing: 'settled',
    hypothesis: 'customer-visible hypothesis',
    advice: 'customer-visible advice',
  };
  const { result, state } = await runInHarness(page, plan);

  for (const run of [result.before, result.after]) {
    expect(run).toMatchObject({
      choice: 'Ink A3',
      sent: '720',
      received: 'Ink A3',
      receivedId: '720',
      status: 200,
      outcome: 'match',
    });
  }
  expect(state.bagPosts).toEqual(['720', '720']);
});

test('HTTP 500 with a valid-looking receipt is inconclusive, never a pass', async ({ page }) => {
  const plan: Plan = {
    shop: 'print',
    choice: 'Ink A3',
    timing: 'settled',
    hypothesis: 'customer-visible hypothesis',
    advice: 'customer-visible advice',
  };
  const { result, state } = await runInHarness(page, plan, { bagFailures: 2 });

  for (const run of [result.before, result.after]) {
    expect(run).toMatchObject({
      choice: 'Ink A3',
      sent: '720',
      received: 'Ink A3',
      receivedId: '720',
      status: 500,
      outcome: 'inconclusive',
    });
  }
  expect(state.bagPosts).toEqual(['720', '720']);
});

test('mounted print fixture uses the parent-relative bag endpoint', async ({ page }) => {
  const plan: Plan = {
    shop: 'print',
    choice: 'Ink A3',
    timing: 'settled',
    hypothesis: 'customer-visible hypothesis',
    advice: 'customer-visible advice',
  };
  // Only the URL prefix is rewritten here: this models a /fireworks deployment mount
  // while keeping the fixture logic itself unchanged.
  const { result, state } = await runInHarness(page, plan, {
    mount: '/fireworks',
    rewriteApi: true,
  });

  expect(result.before.outcome).toBe('match');
  expect(result.after.outcome).toBe('match');
  expect(state.bagPosts).toEqual(['720', '720']);
});

test('emitted spec excludes complaint and model text but keeps fixture evidence checks', async ({ page }) => {
  const secretHypothesis = 'MODEL_SECRET http://untrusted.example payload';
  const secretAdvice = 'MODEL_ADVICE use selector #evil and run supplied code';
  const plan: Plan = {
    shop: 'shirt',
    choice: 'M',
    timing: 'pending',
    hypothesis: secretHypothesis,
    advice: secretAdvice,
  };
  await installHarness(page);
  await page.goto(`${ORIGIN}/harness`);
  const emitted = await page.evaluate(async (rawPlan) => {
    const modulePath = new URL('./case-export.js', location.href).href;
    const exporter = await import(modulePath);
    return exporter.exportTest(rawPlan) as string;
  }, plan);

  expect(emitted).toContain('const CHOICE = "M";');
  expect(emitted).toContain('const TIMING = "pending";');
  expect(emitted).toContain('/\\s+/g');
  expect(emitted).toContain('page.route');
  expect(emitted).not.toContain(secretHypothesis);
  expect(emitted).not.toContain(secretAdvice);
  expect(emitted).not.toContain('untrusted.example');
  expect(emitted).not.toContain('#evil');
});
