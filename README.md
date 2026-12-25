# CartWitness

![OSS Club · Winter ’27](./oss-club-light.svg)

You pick a medium shirt, tap **Add to cart**, and get an extra small. The shop was still looking up the new size when you tapped. A test that waits for the size lookup would miss the timing bug.

CartWitness helps store developers reproduce that moment and check whether their fix works.

[Try the live demo](https://hackathon.creativegrace.tech/fireworks/) · [Check a receipt](https://hackathon.creativegrace.tech/fireworks/check.html) · [Try the print shop](https://hackathon.creativegrace.tech/fireworks/prints)

## Turn a complaint into a test

Try the [complaint investigator](https://hackathon.creativegrace.tech/fireworks/investigate.html). Example: “I picked medium and tapped Add right away. My cart showed XS.”

The local planner turns one short fictional complaint into a strict plan: shop, choice, timing, hypothesis and advice. Your browser then runs the steps against both versions of the demo shop. The executed test is fixed CartWitness browser code generated from that validated plan, not arbitrary AI code. It compares the outgoing request with the cart receipt. No live merchant is visited.

After a run, download `cartwitness-complaint.spec.ts`, save it in `tests/`, then run:

```sh
npx playwright test tests/cartwitness-complaint.spec.ts
CARTWITNESS_MODE=bug npx playwright test tests/cartwitness-complaint.spec.ts
```

The first run uses the fixed shop. The second forces the buggy shop, so a targeted case shows the regression. Only the demo shirt and print shops, listed choices and timings are supported: no arbitrary URLs, selectors, steps or commands.

Plans have three separate sources:

- **Recorded examples:** used only when supplied in `nexus-examples.json` and the trimmed complaint matches exactly. The confirmed recording used **1 model call**, **4 fictional inputs**, produced **3 usable shirt plans**, and abstained with `null` on Clay A3. That print example uses local rules, not Nexus. The model was `deepseek-v4p1-flash-1214-ultrafast`; the provider reported **1870 total tokens**. There were no retries, and the token count is not a cost claim.
- **Local rules:** free offline extraction for clear shirt and print complaints. Unsupported, ambiguous or private-looking input is rejected instead of being sent to an unrelated test.
- **Live inference:** a local developer opt-in only. The server environment must explicitly have `CARTWITNESS_LIVE=1` and `NEXUS_API_KEY`, and the request must be direct loopback same-origin traffic without forwarding headers. Production proxy traffic cannot enable paid requests. Keys belong only in the server environment; never paste keys or personal data into the form. Live use may incur provider charges. A `null` live result means unsupported, never a match. AI suggests the plan; it does not decide the result. The browser evidence decides.

To regenerate recordings locally, export `NEXUS_API_KEY` in the server shell, then run `node tools/record-plans.mjs > /tmp/cartwitness-plans.json`. Review that new file before choosing to use it; do not overwrite the confirmed `nexus-examples.json`. A provider charge may apply.

## Proof beyond our demo

**Both buttons worked on their own.** We ran the original JavaScript from [Bold Commerce's checkout extension](https://github.com/bold-commerce/adobe-commerce-bold-checkout-payment-booster/pull/167) in **40 interactions for one historical bug**: 20 per revision, covering two isolated controls plus both mixed initialization orders, both clicked buttons and sequential or overlapping initialization at two widths.

- **Before:** In the reported product-first order, clicking the mini-cart added the extra-small shirt four times. Reversing the order made the product button fail to add four times—an extra sign of the same mechanism, not a second reported bug. The other 12 pre-fix controls were correct.
- **After:** All 20 interactions behaved as intended: 10 matching adds and 10 verified unchanged mini-cart clicks.

The extension code is real. The shop, cart and SDK are local stand-ins. The simulated SDK passes the clicked button's `containerId`, which is not a verified real SDK payload. No payment, order or live store was involved. The JSON records hashes of the upstream files and local harness. After [setting up the project](#run-locally), run:

```sh
npm run fetch:bold
npm run --silent replay:bold
```

[See how we tested it](evidence/README.md) · [Inspect all 40 interactions for this one bug](evidence/bold-167.json)

## Try it in one click

Leave **M** selected and press **Run live demo**. Watch the same choice go through two versions of the shop:

- **Before the fix:** The button works too early. You picked M, but the cart returns XS.
- **After the fix:** The button waits until the shop has the right size. The cart returns M.

Try **L** next. The browser makes real requests to simulated shops. No orders are placed, and CartWitness checks the fix rather than writing it.

The print shop shows a different mistake. Choose **Clay** and **A3**. That combination is unavailable, but the buggy shop adds A4 instead. Switch to **Fixed** and choose Clay A3 again. The button stays disabled until you pick an available print, such as Clay A4.

## Check your own shop

Already have a test receipt? Enter the shopper's choice, the expected product ID from your catalogue, what the shop sent and what the cart returned. The form checks your entries in your browser. It doesn't visit your store or upload the values.

For automated tests, use the [Playwright helper](tools/witness.ts) and [working example](tests/adoption.spec.ts). The demo shows what the shop says it tried to send. The helper captures the actual browser request and its response. It checks both against the shopper's choice. A missing receipt can't pass, even if an error response contains the right item.

## Run locally

With Node.js 20.19 or newer, run these commands from the project folder:

```sh
npm ci
npx playwright install chromium
npm test
npm run dev
```

Open [127.0.0.1:4173](http://127.0.0.1:4173/). The main test suite covers both shops, the guided demo and cases where the evidence is incomplete or contradictory. Those tests are separate from the 40 Bold replay interactions.

## Background

[Shopify Dawn #3495](https://github.com/Shopify/dawn/pull/3495) and [Vaishnavi Enterprise #2](https://github.com/NityanandMishra/Vaishnavi-enterprise/pull/2) describe similar bugs. These demos were built independently, without copying code or testing either store.

I used OpenCode with Fireworks Nexus Auto (open weights only) to build the shops, checker and tests. One fix was teaching the helper to reject redirects and server errors even when the response looked like a valid receipt. I used Devin to build the Bold Commerce replay and Devin SWE-2.1 to build the complaint-to-test planner. Codex and Devin helped with planning, coordination, review, styling, documentation and release.
