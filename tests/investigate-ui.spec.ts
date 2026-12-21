import { test, expect, type Page } from '@playwright/test';
import * as fs from 'node:fs';

type Plan = {
  shop: 'shirt' | 'print';
  choice: 'M' | 'L' | 'Clay A3' | 'Clay A4' | 'Ink A3' | 'Ink A4';
  timing: 'pending' | 'settled';
  hypothesis: string;
  advice: string;
};

type Example = {
  complaint: string;
  plan: Plan;
  source: 'recorded' | 'local';
  model?: string;
};

const MODEL = 'deepseek-v4p1-flash-1214-ultrafast';
const M_SLOW: Example = {
  complaint: 'I picked medium and tapped Add right away. My cart showed XS.',
  plan: {
    shop: 'shirt',
    choice: 'M',
    timing: 'pending',
    hypothesis: 'Adding immediately after selecting M may submit default XS before size lookup completes.',
    advice: 'Disable Add until the selected size resolves, or send the selected size with the add request.',
  },
  source: 'recorded',
  model: MODEL,
};
const L_WAITED: Example = {
  complaint: 'I chose large, waited for the size lookup, then added it.',
  plan: {
    shop: 'shirt',
    choice: 'L',
    timing: 'settled',
    hypothesis: 'Waiting for size lookup before Add may keep L through the cart update.',
    advice: 'Keep the selected size in the add request and verify the cart line uses the resolved size.',
  },
  source: 'recorded',
  model: MODEL,
};
const L_SLOW: Example = {
  complaint: 'I switched to a large shirt on a slow connection. I tapped Add while it was loading and got extra small.',
  plan: {
    shop: 'shirt',
    choice: 'L',
    timing: 'pending',
    hypothesis: 'Tapping Add during a slow size lookup may submit default XS instead of L.',
    advice: 'Block Add until lookup completes or send the selected L with the add request.',
  },
  source: 'recorded',
  model: MODEL,
};
const CLAY_PRINT: Example = {
  complaint: 'I chose Clay A3 but got Clay A4.',
  plan: {
    shop: 'print',
    choice: 'Clay A3',
    timing: 'settled',
    hypothesis: 'Choosing unavailable Clay A3 may substitute Clay A4 in the bag.',
    advice: 'Keep unavailable print combinations blocked instead of substituting another SKU.',
  },
  source: 'local',
};
const EXAMPLES = [M_SLOW, L_WAITED, L_SLOW, CLAY_PRINT];
const REJECTION = 'Name one supported shirt size or print combination and when you tapped Add.';

async function installPlannerRoutes(page: Page): Promise<string[]> {
  const plannerPosts: string[] = [];
  await page.route('**/api/examples', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({ examples: EXAMPLES, live: false }),
    });
  });
  await page.route('**/api/plan', async (route) => {
    const body = route.request().postDataJSON() as { complaint?: unknown };
    const complaint = typeof body.complaint === 'string' ? body.complaint : '';
    plannerPosts.push(complaint);
    const example = EXAMPLES.find((item) => item.complaint === complaint);
    if (!example) {
      await route.fulfill({
        status: 422,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ error: REJECTION }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({
        plan: example.plan,
        source: example.source,
        ...(example.model ? { model: example.model } : {}),
      }),
    });
  });
  return plannerPosts;
}

async function watchExternalRequests(page: Page): Promise<string[]> {
  const external: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (!['127.0.0.1', 'localhost'].includes(url.hostname)) {
      external.push(request.url());
    }
  });
  return external;
}

async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() =>
    Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth,
  );
}

async function waitForVerdict(page: Page): Promise<void> {
  await expect(page.locator('#result-verdict')).not.toHaveText(/RUNNING/, { timeout: 20000 });
}

test('console entry link is short, prominent and visible before scrolling', async ({ browser }) => {
  for (const width of [390, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 1000 } });
    const page = await context.newPage();
    await page.goto('/console.html');
    const link = page.locator('a[href="./investigate.html"]');
    await expect(link).toHaveCount(1);
    await expect(link).toContainText('Test a complaint');
    await expect(link).toBeVisible();
    const box = await link.boundingBox();
    expect(box, `${width}px entry link bounding box`).not.toBeNull();
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(width === 390 ? 844 : 1000);
    const style = await link.evaluate((element) => {
      const computed = getComputedStyle(element);
      return {
        fontSize: Number.parseFloat(computed.fontSize),
        background: computed.backgroundColor,
        color: computed.color,
      };
    });
    expect(style.fontSize).toBeGreaterThanOrEqual(10);
    expect(style.background).toBe('rgb(255, 212, 102)');
    expect(style.color).toBe('rgb(17, 21, 29)');
    await context.close();
  }
});

test('investigate page is responsive and presets are keyboard usable with truthful labels', async ({ browser }) => {
  for (const width of [390, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 1000 } });
    const page = await context.newPage();
    const external = await watchExternalRequests(page);
    await installPlannerRoutes(page);
    await page.goto('/investigate.html');
    await expect(page.locator('.inv-preset button')).toHaveCount(4);

    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    await expect(page.locator('#investigate')).toBeVisible();
    const actionBox = await page.locator('#investigate').boundingBox();
    expect(actionBox, `${width}px primary action bounding box`).not.toBeNull();
    expect((actionBox?.y ?? 0) + (actionBox?.height ?? 0)).toBeLessThanOrEqual(width === 390 ? 844 : 1000);

    const meta = page.locator('.inv-preset-meta');
    await expect(meta.nth(0)).toContainText('M · slow · Recorded Nexus plan');
    await expect(meta.nth(1)).toContainText('L · waited · Recorded Nexus plan');
    await expect(meta.nth(2)).toContainText('L · slow · Recorded Nexus plan');
    await expect(meta.nth(3)).toContainText('Clay A3 · print · Local rules · no AI call');
    await expect(meta.nth(3)).not.toContainText(/Nexus|AI plan/i);
    await expect(page.locator('.inv-preset-hypothesis').nth(0)).toContainText('default XS');

    if (width === 390) {
      const secondPreset = page.locator('.inv-preset button').nth(1);
      for (let index = 0; index < 10; index += 1) {
        await page.keyboard.press('Tab');
        if (await secondPreset.evaluate((element) => element === document.activeElement)) {
          break;
        }
      }
      await expect(secondPreset).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.locator('#complaint')).toHaveValue(L_WAITED.complaint);
    }
    expect(external).toEqual([]);
    await context.close();
  }
});

test('successful runs reset stale exports and retry across shirt and print evidence', async ({ page }) => {
  const external = await watchExternalRequests(page);
  const plannerPosts = await installPlannerRoutes(page);
  await page.goto('/investigate.html');
  await expect(page.locator('.inv-preset button')).toHaveCount(4);
  await expect(page.locator('#complaint')).toHaveValue(M_SLOW.complaint);

  await page.locator('#investigate').click();
  await expect(page.locator('.inv-frame-wrap')).toBeVisible();
  await waitForVerdict(page);
  await expect(page.locator('#result-verdict')).toHaveText('FIXED · MISMATCH → MATCH');
  await expect(page.locator('#plan-source')).toHaveText('Recorded Nexus plan · live browser run');
  await expect(page.locator('#plan-parameters')).toHaveText('shirt shop · choose M · pending timing');
  await expect(page.locator('#result-hypothesis')).toContainText('default XS');
  await expect(page.locator('#before-run [data-field="choice"]')).toHaveText('M');
  await expect(page.locator('#after-run [data-field="choice"]')).toHaveText('M');
  await expect(page.locator('#after-run [data-field="sent"]')).toHaveText('variant-m');
  await expect(page.locator('#after-run [data-field="status"]')).toHaveText('HTTP 200');
  await expect(page.locator('#advice-box')).toBeVisible();
  await expect(page.locator('#export-evidence')).toBeEnabled();
  await expect(page.locator('#export-test')).toBeEnabled();

  const [evidenceDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#export-evidence').click(),
  ]);
  const evidencePath = await evidenceDownload.path();
  expect(evidencePath).not.toBeNull();
  const evidenceText = fs.readFileSync(evidencePath as string, 'utf8');
  const evidence = JSON.parse(evidenceText) as { complaintExcluded?: boolean; complaint?: unknown };
  expect(evidenceDownload.suggestedFilename()).toBe('cartwitness-case-evidence.json');
  expect(evidence.complaintExcluded).toBe(true);
  expect(evidence.complaint).toBeUndefined();
  expect(evidenceText).not.toContain(M_SLOW.complaint);

  const [testDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#export-test').click(),
  ]);
  const testPath = await testDownload.path();
  expect(testPath).not.toBeNull();
  const exportedTest = fs.readFileSync(testPath as string, 'utf8');
  expect(testDownload.suggestedFilename()).toBe('cartwitness-complaint.spec.ts');
  expect(exportedTest).toContain('const CHOICE = "M"');
  expect(exportedTest).toContain("import { test, expect");

  await expect(page.locator('.inv-frame-wrap')).toBeHidden();
  await expect(page.locator('#case-progress')).toContainText('fixed: fixed control blocked the pending Add');
  await expect(page.locator('#case-progress')).toContainText('fixed: pressing Add');

  await page.locator('#complaint').fill(`${M_SLOW.complaint} stale`);
  await expect(page.locator('#export-evidence')).toBeDisabled();
  await expect(page.locator('#export-test')).toBeDisabled();
  await expect(page.locator('#stale-note')).toBeVisible();

  await page.locator('.inv-preset button').filter({ hasText: 'L · waited' }).click();
  await page.locator('#investigate').click();
  await waitForVerdict(page);
  await expect(page.locator('#result-verdict')).toHaveText('HEALTHY CONTROL · NOT REPRODUCED');
  await expect(page.locator('#before-run [data-field="outcome"]')).toHaveText('MATCH');
  await expect(page.locator('#after-run [data-field="outcome"]')).toHaveText('MATCH');
  await expect(page.locator('#before-run [data-field="choice"]')).toHaveText('L');
  await expect(page.locator('#after-run [data-field="choice"]')).toHaveText('L');
  await expect(page.locator('#advice-box')).toBeHidden();
  await expect(page.locator('#stale-note')).toBeHidden();
  await expect(page.locator('#export-evidence')).toBeEnabled();
  await expect(page.locator('#export-test')).toBeEnabled();

  await page.locator('.inv-preset button').filter({ hasText: 'Clay A3 · print' }).click();
  await page.locator('#investigate').click();
  await waitForVerdict(page);
  await expect(page.locator('#result-verdict')).toHaveText('VERIFIED SAFE BLOCK');
  await expect(page.locator('#plan-source')).toHaveText('Local rules · no AI call');
  await expect(page.locator('#before-run [data-field="choice"]')).toHaveText('Clay A3');
  await expect(page.locator('#after-run [data-field="choice"]')).toHaveText('Clay A3');
  await expect(page.locator('#after-run [data-field="sent"]')).toHaveText('No add request · safe block');
  await expect(page.locator('#after-run [data-field="status"]')).toHaveText('No HTTP add request');

  expect(plannerPosts).toEqual([M_SLOW.complaint, L_WAITED.complaint, CLAY_PRINT.complaint]);
  expect(external).toEqual([]);
});

test('rejected complaint shows a helpful error, no success claim and no exports', async ({ page }) => {
  const plannerPosts = await installPlannerRoutes(page);
  await page.goto('/investigate.html');
  await expect(page.locator('.inv-preset button')).toHaveCount(4);

  await page.locator('#complaint').fill('Something went wrong in my shop.');
  await page.locator('#investigate').click();
  await waitForVerdict(page);

  await expect(page.locator('#result-verdict')).toHaveText('INCOMPLETE · NO PASS');
  await expect(page.locator('#result-summary')).toContainText(REJECTION);
  await expect(page.locator('#result-summary')).toContainText('never counted as a pass');
  await expect(page.locator('#result-verdict')).not.toContainText(/FIXED|SAFE BLOCK|HEALTHY/);
  await expect(page.locator('#before-run [data-field="outcome"]')).toHaveText('WAITING');
  await expect(page.locator('#after-run [data-field="outcome"]')).toHaveText('WAITING');
  await expect(page.locator('#advice-box')).toBeHidden();
  await expect(page.locator('#export-evidence')).toBeDisabled();
  await expect(page.locator('#export-test')).toBeDisabled();
  await expect(page.locator('.inv-frame-wrap')).toBeHidden();
  expect(plannerPosts).toEqual(['Something went wrong in my shop.']);
});
