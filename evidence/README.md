# The button worked. It added the wrong item.

In January 2025, Bold Commerce [fixed a bug in its Adobe Commerce extension](https://github.com/bold-commerce/adobe-commerce-bold-checkout-payment-booster/pull/167). On a product page, the shopper could click the mini-cart and end up with the product they were looking at instead of just the items in their cart.

We ran the original JavaScript before and after that fix. We gave the items different sizes to make the error obvious: the cart held a **medium (101)** and the product page showed an **extra small (202)**. These are our test products, not merchant data.

## What changed?

There are **40 interactions for one historical bug**: 20 before the fix and 20 after it. Each revision ran at 390 and 1440 pixels wide. At each width, the matrix contained two isolated controls. For the mixed page, it combined two initialization orders × two clicked buttons × two timings: sequential and overlapping initialization.

The mixed rows below combine the two timings because they behaved the same way.

| Buttons initialized | Shopper clicked | Rows per revision | Before the fix | After the fix |
| --- | --- | ---: | --- | --- |
| Product only | Product | 2 | Added XS as requested | Added XS as requested |
| Mini-cart only | Mini-cart | 2 | Cart stayed M | Cart stayed M |
| Product, then mini-cart | Product | 4 | Added XS as requested | Added XS as requested |
| Product, then mini-cart | Mini-cart | 4 | **Unexpectedly added XS** | **Cart stayed M** |
| Mini-cart, then product | Mini-cart | 4 | Cart stayed M | Cart stayed M |
| Mini-cart, then product | Product | 4 | **Failed to add XS** | **Added XS as requested** |

The reported product-first pattern failed in all four relevant pre-fix rows: clicking the mini-cart sent `product=202` and added XS. Reversing the initialization order exposed the mirror image in four more rows: clicking the product button sent no add request, so XS was not added. That reversed-order failure is an additional observation of the same shared-client mechanism, **not another reported bug**.

The other 12 pre-fix control rows behaved correctly. After the fix, all 20 rows behaved as intended: **10 matching adds** and **10 verified unchanged mini-cart clicks**.

Testing either button in isolation missed the defect. On the old revision, the two buttons shared a client that remembered the first initialized location. With the product button first, the mini-cart click went to the product handler. With the mini-cart first, the product click went to the mini-cart handler. The fixed code uses the location for the button that was actually clicked.

[Inspect all 40 interactions](bold-167.json) · [Before](https://github.com/bold-commerce/adobe-commerce-bold-checkout-payment-booster/tree/3735f875a56f035de386988aa61983e7e918bb1d) · [After](https://github.com/bold-commerce/adobe-commerce-bold-checkout-payment-booster/tree/29bf488f141e7ec80a9f7b69dc226242e1aee771) · [Upstream changes](https://github.com/bold-commerce/adobe-commerce-bold-checkout-payment-booster/pull/167/files)

## What the JSON records

Each row records the revision, width, initialization order, timing, clicked button, visible choice, routed handler, outgoing form data, HTTP result, final cart and verdict. An unchanged verdict is not just the absence of a response: the mini-cart handler must finish, no add request may occur, and the cart must still contain only `101`.

The capture includes SHA-256 hashes so reviewers can see exactly what ran:

- `upstreamSha256`: the unmodified Bold JavaScript files at each pinned revision.
- `pinsSha256`: the revision and hash pins used to verify those upstream inputs.
- `adapterSha256`: the local browser adapter.
- `runnerSha256`: the replay runner.
- `checkerSha256`: the comparison logic.
- `htmlSha256`: the local test page.

This frozen capture, [bold-167.json](bold-167.json), has SHA-256 `db64fb5ffd8b6957983e2d03995b624c196be4587a984fd482e0bcc5d31edcc1`.

## What the adapter does — and does not prove

[Our browser adapter](../tools/bold-page.js) stands in for the page framework and payment SDK. For every click, the simulated SDK supplies the [simulated button payload](contract.md), with a `containerId` taken from the button that was actually clicked. That is a controlled test input, **not a verified payload from the real SDK**. No real Adobe Commerce installation, payment processor, merchant system, customer, payment or live store was involved.

The important observation is therefore inside the original extension code: even when the simulated click payload identifies the clicked button, the pre-fix shared client can route the action through the first initialized button's location.

## Run it yourself

From the repository root with Node.js 20.19+ and npm:

```sh
npm ci
npx playwright install chromium
npm run fetch:bold
npm run --silent replay:bold
```

The fetch step downloads four JavaScript files and the MIT license from **each pinned revision**. It verifies [SHA-256 hashes](../tools/bold-sources.mjs) before caching them under `node_modules`. The replay runs offline after setup, needs no account, and prints JSON to the terminal. The timestamp and browser version can vary.

## What this proves

- **Original code:** Bold's storefront component, shared client, click callback and add-to-cart action ran unmodified. [License: MIT, copyright 2024 Bold Commerce](https://github.com/bold-commerce/adobe-commerce-bold-checkout-payment-booster/blob/29bf488f141e7ec80a9f7b69dc226242e1aee771/LICENSE.md).
- **Verdicts:** The [runner](../tools/replay-bold.mjs) reads the clicked label, simulated container, routed handler, browser form data, local server response and final cart. The [same CartWitness checker](../src/checker.ts) compares the option labels using distinct catalogue entries when a request occurs.
- **Scope:** This is **one previously reported bug**, not 40 independent bugs, a full Magento installation, a score, or a test of a live shop. The result shows unwanted or missing add requests in a local cart, not what a customer was charged. The slow-connection demo on the homepage illustrates a different cause.
