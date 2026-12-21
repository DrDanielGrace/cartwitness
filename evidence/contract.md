# Synthetic payment-SDK payload contract

The pinned upstream consumer is [`model/spi.js` at `29bf488f141e7ec80a9f7b69dc226242e1aee771`, lines 155-162](https://github.com/bold-commerce/adobe-commerce-bold-checkout-payment-booster/blob/29bf488f141e7ec80a9f7b69dc226242e1aee771/view/frontend/web/js/model/spi.js#L155-L162). It expects `paymentPayload.containerId`, removes the `express-pay-buttons-` prefix, and uses the remainder as the click source.

The real Bold payment SDK payload was **not captured**. The local adapter synthesizes only the smallest payload needed by that upstream consumer:

- Clicking the product control produces `{"containerId":"express-pay-buttons-product-details"}`, so the upstream code derives `product-details`.
- Clicking the mini-cart control produces `{"containerId":"express-pay-buttons-mini-cart"}`, so the upstream code derives `mini-cart`.

If the real SDK omits `containerId`, or provides it in a different shape, the upstream `.replace()` call fails before the upstream `try` block. In this harness the click promise rejects or the upstream callback never completes, so the run fails. A missing or malformed field is therefore evidence of an unproven/failed integration assumption, not a successful “no add” result.

Accordingly, the replay verifies the upstream routing logic under this explicit synthetic contract. It does not prove that any particular production Bold SDK version supplies the same payload.
