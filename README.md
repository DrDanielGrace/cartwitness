# CartWitness

CartWitness is a local-only cart integrity demo. It shows a test shop where a held variant lookup can let "Add to cart" send the previous size (the buggy build), then replays the same choice on a fixed build. A reusable checker computes request, receipt and overall verdicts from observed evidence — nothing is hardcoded.

## Setup

Requires Node.js and an already-installed local Playwright Chromium. No external services, credentials or network access are used.

```sh
npm ci        # only if node_modules is missing (or: npm install)
npm run build
```

## Demo

```sh
npm run dev
```

Open `http://127.0.0.1:4173/` for the developer console. Direct fixture shops are at `http://127.0.0.1:4173/?mode=bug` and `http://127.0.0.1:4173/?mode=fixed`.

1. Click **Hold variant response**.
2. Pick **M** in the shop iframe. Lookup shows `Checking M`; Add stays enabled on the buggy build.
3. Click **Add to cart**. The request sends `variant-xs` while `M` is visible, so Request, Receipt and Overall show `MISMATCH`.
4. Click **Release variant** to clear the pending lookup.
5. Click **Replay on fixed**. The same `M` choice is held, Add is disabled while pending, and the result is `MATCH`.

**Export JSON** downloads the redacted evidence record.

## Second storefront — the print shop

A second, fully independent local storefront lives at `http://127.0.0.1:4173/prints?mode=bug` and `http://127.0.0.1:4173/prints?mode=fixed` (also reachable from the **Print shop fixture** link in the console header). It shares no shop logic, `postMessage` wiring or checker code with the first shop.

- Two selects, `#colour` (Ink, Clay) and `#format` (A4, A3), drive `#choice`, `#availability`, the `#buy` button and `#receipt`.
- The server-side inventory is Ink A4 = sku 710, Ink A3 = 720, Clay A4 = 810; Clay A3 is unavailable. Add posts `{ "sku": <number> }` to `/api/prints/bag`, and the receipt line is built from the server inventory, never the browser.

Reproducing the simulated print-shop defect:

1. Open `/prints?mode=bug`, choose **Clay A3**. Availability says `Unavailable`, but the buggy build leaves **Add to bag** enabled.
2. Click **Add to bag**. The shop silently posts sku `810` (Clay A4). The visible choice still reads `Clay A3`, while the receipt shows the substituted `Clay A4` line.
3. Open `/prints?mode=fixed` and choose **Clay A3**. **Add to bag** is disabled; no bag request is possible. Choosing **Clay A4** re-enables it and the round trip matches.

This defect is disclosed on the page itself and is a local simulation only.

## Tests

```sh
npm test
```

This builds with `tsc` and runs Playwright headless, single-worker, against loopback `127.0.0.1` only. Coverage includes:

- `tests/checker.spec.ts` — reusable `compare()` outcomes (match, request mismatch, receipt mismatch, catalogue change, missing response, received size/catalogue size judged against the visible choice, missing visible choice inconclusive).
- `tests/cartwitness.spec.ts` — original shop-level settled, bug and fixed assertions.
- `tests/demo-smoke.spec.ts` — isolated-context headless smoke test of the real console + iframe demo (pending, mismatch, release, fixed replay, no off-loopback requests), independent Playwright capture of the real POST `/api/cart` variant IDs, a real `page.waitForEvent('download')` export checked against the preview and observed IDs, a failed cart transport case that stays unconfirmed and never passes, a regression that clicks Add on a settled M and switches to L in the same JS task (the validated click-time snapshot must still record M while the UI shows L), and a 390px narrow-UI overflow check.
- `tests/prints.spec.ts` — independent print-shop evidence against a private reference catalogue (`710` → `Ink A4`, `720` → `Ink A3`, `810` → `Clay A4`): the visible choice is read from the UI, the outgoing sku from the actual Playwright-captured POST body, and the receipt from the actual response. The buggy Clay A3 substitution must mismatch on request and receipt; valid Ink A3 must match; the fixed build must disable Add for the unavailable combination with zero bag requests, then match on Clay A4 recovery.

## Limitations

- Local fixture only: fixed products, XS/M/L sizes and Ink/Clay A-format prints with in-memory carts; no payments, persistence, auth or real storefronts.
- Both defects are reproduced locally (a held variant response in the first shop, a silent sku substitution in the print shop); neither is a live production audit.
- The console labels the outgoing variant ID as **shop-reported intent**: it comes from the shop iframe's `cart-request` message, not from an independent network capture inside the app. The returned item is the **observed network receipt** parsed from the local `/api/cart` fetch response. The smoke test separately listens to real Playwright requests to verify the outgoing IDs, and the print-shop tests capture the outgoing sku and receipt directly from the real Playwright request and response.
- Verdicts depend on the evidence supplied to `compare()`; missing or incomplete evidence returns `inconclusive`, never `match`. Received size and the catalogue size of the returned variant ID are both judged against the visible choice, independently of the outgoing request.
- The visible choice is a validated click-time snapshot taken inside the shop's Add handler (`selected-size` text must agree with the checked radio, otherwise it is recorded as missing); the console consumes only that snapshot and never re-reads the DOM later. If no valid choice is present it yields `inconclusive` rather than defaulting to XS.
- A failed cart transport is recorded as `cartTransport: "failed"` with an `unconfirmed` receipt and `inconclusive` overall outcome; it is never reported as a pass.
- Export uses a browser blob download; it is redacted fixture data only. The console does not capture raw network traffic, headers, cookies or real customer data.

## Adapting to another shop

1. Replace the fixture data in `server.mjs` (`VARIANTS`, `ITEMS`, `BY_VARIANT`) or point `/api/catalogue`, `/api/variants/:size` and `/api/cart` at a local adapter for your shop. Keep responses local and redacted.
2. Keep the evidence contract: visible selected size, catalogue variant mapping, outgoing cart request variant id, and returned cart item. `src/checker.ts` is shop-agnostic and can be reused directly; add cases to `tests/checker.spec.ts`.
3. Update `index.html`/`src/app.ts` size choices and `console.html`/`src/console.ts` messages if your shop uses different events, then update the expected fixture values in the smoke test.

## Credits

- Historical inspiration: [Vaishnavi-enterprise PR #2](https://github.com/NityanandMishra/Vaishnavi-enterprise/pull/2). This project is an independent local simulation and contains no borrowed code from that repository; nothing here tests that merchant or its code.
- Implementation: OpenCode via Fireworks Nexus Auto (open weights only).
- Planning, orchestration and review: Codex and Devin.
