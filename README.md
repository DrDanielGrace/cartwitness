# CartWitness

CartWitness is a local-only cart integrity demo. It shows a test shop where a held variant lookup can let "Add to cart" send the previous size (the buggy build), then replays the same choice on a fixed build. A reusable checker computes request, receipt and overall verdicts from observed evidence — nothing is hardcoded.

## Hosted demo

A hosted copy is available at:

**https://hackathon.creativegrace.tech/fireworks/**

The hosted copy is still the same local fixture concept: a simulated checkout with no real orders, payments, customer data or merchant connection.

## Clean setup and tests

Requires Node.js. From a clean checkout run these exact commands:

```sh
npm ci
npx playwright install chromium
npm test
```

`npm test` builds with `tsc` and runs the Playwright suite headless against loopback `127.0.0.1` only. To serve the app locally:

```sh
npm run dev
```

Then open `http://127.0.0.1:4173/` for the developer console. Direct fixture shops are at `http://127.0.0.1:4173/?mode=bug` and `http://127.0.0.1:4173/?mode=fixed`.

## One-click guided demo

On `/` (or the hosted demo):

1. Choose **M** or **L** under **Your size**.
2. Click **Run live demo**. It holds the variant lookup, records the buggy shop's real cart receipt, then replays the same choice on the fixed shop.
3. Read the **Before the fix** and **After the fix** panels. The summary is green only when both receipts are confirmed, the buggy run observed a mismatch, the fixed run matched, and both runs used the same visible choice. If the fixed run is a confirmed mismatch, the summary shows a clear warning that the fix failed. Missing or unconfirmed evidence stays neutral and never passes.
4. Click **Check your own shop** to use the plain-language evidence form at `/check.html`.

Changing **M** or **L** clears stale panels, results and illustration labels. On a phone, the decorative example art is hidden once a run starts so real results come first. The **Manual test lab** below the guided demo still exposes the hold/release/replay controls and the redacted JSON export.

## Check your own shop (`/check.html`)

`/check.html` is a browser-only, plain-language evidence form. It has no network calls, no storage, no analytics, no personal data fields and no store URLs.

- Required fields: chosen option (`#choice`), expected product ID (`#expected`), observed sent product ID (`#sent`), returned product ID (`#received`) and returned option name (`#label`).
- Optional fields: a second stocked product ID and option name for the alternate item.
- The catalogue is built only from the expected ID mapped to the chosen option, plus the optional alternate item. Unknown IDs, missing evidence, duplicate IDs and duplicate option labels are rejected as inconclusive and never green.
- The verdicts reuse `compare()` from `src/checker.ts`.
- **Load reconstructed example** fills illustrative IDs for the historical report of choosing 900 mm Pearl White while 1200 mm Pearl White reached the cart. It is explicitly a reconstructed example with illustrative IDs — not original data and not a store audit.

## Second storefront — the print shop

A second, fully independent local storefront lives at `http://127.0.0.1:4173/prints?mode=bug` and `http://127.0.0.1:4173/prints?mode=fixed` (also reachable from the **Print shop** link in the console header). It shares no shop logic, `postMessage` wiring or checker code with the first shop.

- Two selects, `#colour` (Ink, Clay) and `#format` (A4, A3), drive `#choice`, `#availability`, the `#buy` button and `#receipt`.
- The server-side inventory is Ink A4 = sku 710, Ink A3 = 720, Clay A4 = 810; Clay A3 is unavailable. Add posts `{ "sku": <number> }` to `/api/prints/bag`, and the receipt line is built from the server inventory, never the browser.

Reproducing the simulated print-shop defect:

1. Open `/prints?mode=bug`, choose **Clay A3**. Availability says `Unavailable`, but the buggy build leaves **Add to bag** enabled.
2. Click **Add to bag**. The shop silently posts sku `810` (Clay A4). The visible choice still reads `Clay A3`, while the receipt shows the substituted `Clay A4` line.
3. Open `/prints?mode=fixed` and choose **Clay A3**. **Add to bag** is disabled; no bag request is possible. Choosing **Clay A4** re-enables it and the round trip matches.

This defect is disclosed on the page itself and is a local simulation only.

## Reusing `witnessCart` in your own local test shop

`tools/witness.ts` exports `witnessCart(page, opts)`. It is a Playwright helper, not a server-side URL tester. It captures the visible choice just before the click, listens only for a POST to the exact same-origin path you pass, pairs that request with its own response using `request.response()`, uses bounded waits, and returns normalized evidence plus the `compare()` report. Missing or unconfirmed proof never becomes a pass.

A working example is in `tests/adoption.spec.ts` against the local print fixture. To use it in your own local Playwright test:

```ts
import { witnessCart } from './tools/witness';

const evidence = await witnessCart(page, {
  readChoice: async () => (await page.locator('#choice').textContent()) ?? null,
  catalogue: { '710': 'Ink A4', '720': 'Ink A3', '810': 'Clay A4' },
  cartPath: '/api/prints/bag',
  click: async () => {
    await page.locator('#buy').click();
  },
  extractRequest: (request) => {
    const body = request.postDataJSON() as { sku?: number };
    return typeof body?.sku === 'number' ? String(body.sku) : null;
  },
  extractReceipt: async (response) => {
    const body = (await response.json()) as {
      line?: { sku: number; colour: string; format: string };
    };
    if (!body.line) return null;
    return {
      size: `${body.line.colour} ${body.line.format}`,
      variantId: String(body.line.sku),
    };
  },
});

// evidence.visibleChoiceAtClick, evidence.outgoingRequestId,
// evidence.returnedCartItem, evidence.receiptStatus, evidence.report
```

Supply an independent catalogue in your own test; do not reuse the shop's assumptions. The helper returns `inconclusive` evidence if the click sends no matching POST, the response is missing, extraction fails, or a required value is absent.

## Tests

```sh
npm test
```

Coverage includes:

- `tests/checker.spec.ts` — reusable `compare()` outcomes (match, request mismatch, receipt mismatch, catalogue change, missing response, received size/catalogue size judged against the visible choice, missing visible choice inconclusive).
- `tests/cartwitness.spec.ts` — original shop-level settled, bug and fixed assertions.
- `tests/demo-smoke.spec.ts` — isolated-context headless smoke test of the real console + iframe demo (pending, mismatch, release, fixed replay, no off-loopback requests), independent Playwright capture of the real POST `/api/cart` variant IDs, a real `page.waitForEvent('download')` export checked against the preview and observed IDs, a failed cart transport case that stays unconfirmed and never passes, a regression that clicks Add on a settled M and switches to L in the same JS task, and a 390px narrow-UI overflow check.
- `tests/prints.spec.ts` — independent print-shop evidence against a private reference catalogue (`710` → `Ink A4`, `720` → `Ink A3`, `810` → `Clay A4`): the visible choice is read from the UI, the outgoing sku from the actual Playwright-captured POST body, and the receipt from the actual response.
- `tests/guided.spec.ts` — one-click guided demo for M and L, a real held `/api/variants/M` request while the controls are asserted disabled (no sleeps), the 375px phone layout, a regression that intercepts the second `/api/cart` POST and returns wrong XS to verify no green success and a fix-failed warning, and a failed cart transport case.
- `tests/adoption.spec.ts` — `witnessCart()` against the real local print fixture (Clay A3 → 810 mismatch, Ink A3 → 720 match), the `/check.html` form with user-defined valid, mismatch, missing, unknown and duplicate values with zero requests and no storage, plus the reconstructed sample, historical links and mobile overflow check.

## Historical sources

- [Vaishnavi-enterprise PR #2](https://github.com/NityanandMishra/Vaishnavi-enterprise/pull/2) — historical report of choosing 900 mm Pearl White while 1200 mm Pearl White reached the cart. The sample on `/check.html` is a reconstructed example with illustrative IDs; it is not original data and not a store audit. Nothing in this project tests that merchant or its code.
- [Shopify Dawn PR #3495](https://github.com/Shopify/dawn/pull/3495) — historical report describing a wrong cart after rapid option switching. This project does not test Shopify and makes no claim about Shopify stores.

These sources are historical context only. CartWitness contains no borrowed code from them and does not claim to reproduce either production incident exactly.

## Limitations

- Local fixture only: fixed products, XS/M/L sizes and Ink/Clay A-format prints with in-memory carts; no payments, persistence, auth or real storefronts.
- Both defects are reproduced locally (a held variant response in the first shop, a silent sku substitution in the print shop); neither is a live production audit.
- The console labels the outgoing variant ID as **shop-reported intent**: it comes from the shop iframe's `cart-request` message, not from an independent network capture inside the app. The returned item is the **observed network receipt** parsed from the local `/api/cart` fetch response. The smoke test separately listens to real Playwright requests to verify the outgoing IDs, and the print-shop and adoption tests capture the outgoing id and receipt directly from the real Playwright request and response.
- Verdicts depend on the evidence supplied to `compare()`; missing or incomplete evidence returns `inconclusive`, never `match`. Received size and the catalogue size of the returned variant ID are both judged against the visible choice, independently of the outgoing request.
- The visible choice is a validated click-time snapshot taken inside the shop's Add handler (`selected-size` text must agree with the checked radio, otherwise it is recorded as missing); the console consumes only that snapshot and never re-reads the DOM later. If no valid choice is present it yields `inconclusive` rather than defaulting to XS.
- A failed cart transport is recorded as `cartTransport: "failed"` with an `unconfirmed` receipt and `inconclusive` overall outcome; it is never reported as a pass. The guided panel labels the outgoing id as an attempted request and does not claim a verified sent or received item when the receipt is unconfirmed.
- `/check.html` is a manual evidence checker: it trusts the values you type, builds its catalogue only from the IDs and labels you enter, and cannot verify that a real store emitted them. Unknown, missing, duplicate or ambiguous values stay inconclusive.
- Export uses a browser blob download; it is redacted fixture data only. The console does not capture raw network traffic, headers, cookies or real customer data.
- No analytics, unverified statistics, merchant claims or production-store connections are included.

## Credits

- Historical inspiration: [Vaishnavi-enterprise PR #2](https://github.com/NityanandMishra/Vaishnavi-enterprise/pull/2) and [Shopify Dawn PR #3495](https://github.com/Shopify/dawn/pull/3495). This project is an independent local simulation and contains no borrowed code from those repositories; nothing here tests those merchants or their code.
- Implementation: OpenCode via Fireworks Nexus Auto (open weights only).
- Planning, orchestration and review: Codex and Devin.
