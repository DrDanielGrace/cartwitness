import { compare, type Catalogue, type EvidenceOutcome, type EvidenceReport } from './checker.js';

type Size = 'XS' | 'M' | 'L';
type Mode = 'bug' | 'fixed';
type CartItem = { size: Size; variantId: string };
type CartResponse = { items: CartItem[] };

type ShopState = {
  mode: Mode;
  selectedSize: Size;
  lookup: string;
  addDisabled: boolean;
  cart: string;
  lookupPending: boolean;
  cartPending: boolean;
};

type CataloguePayload = {
  variants: Record<Size, string>;
  byVariant: Record<string, Size>;
};

type HeldInfo = {
  size: Size;
  addDisabledWhileHeld: boolean | null;
  lookupWhileHeld: string | null;
  released: boolean;
};

type TransportStatus = 'ok' | 'failed';
type ReceiptConfirmation = 'confirmed' | 'unconfirmed';

type PendingCart = {
  mode: Mode;
  visibleSizeAtClick: Size | null;
  variantId: string;
  hold: HeldInfo | null;
};

type RunEvidence = {
  id: string;
  mode: Mode;
  selectedSizeAtClick: Size | null;
  expectedVariantId: string | null;
  shopReportedIntent: { variantId: string; source: 'shop-reported-intent' };
  outgoingCartRequest: { variantId: string };
  observedNetworkReceipt: CartItem | null;
  returnedCartItem: CartItem | null;
  cartTransport: TransportStatus;
  receiptStatus: ReceiptConfirmation;
  evidenceSources: { outgoing: 'shop-reported-intent'; receipt: 'observed-network-receipt' };
  checker: EvidenceReport;
  holdObservation: HeldInfo | null;
};

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Missing console element: #${id}`);
  }
  return element as T;
}

const frameEl = byId<HTMLIFrameElement>('shop-frame');
const modeCaption = byId<HTMLSpanElement>('mode-caption');
const holdToggle = byId<HTMLButtonElement>('hold-toggle');
const releaseBtn = byId<HTMLButtonElement>('release-variant');
const replayBtn = byId<HTMLButtonElement>('replay-fixed');
const resetBtn = byId<HTMLButtonElement>('reset-run');
const exportBtn = byId<HTMLButtonElement>('export-evidence');
const liveStatus = byId<HTMLParagraphElement>('live-status');
const noticeEl = byId<HTMLParagraphElement>('run-notice');
const runLabel = byId<HTMLSpanElement>('run-label');
const fieldVisible = byId<HTMLElement>('field-visible');
const fieldExpected = byId<HTMLElement>('field-expected');
const fieldSent = byId<HTMLElement>('field-sent');
const fieldReturned = byId<HTMLElement>('field-returned');
const verdictRequest = byId<HTMLSpanElement>('verdict-request');
const verdictReceipt = byId<HTMLSpanElement>('verdict-receipt');
const verdictOverall = byId<HTMLSpanElement>('verdict-overall');
const ledgerEl = byId<HTMLDivElement>('ledger');
const jsonPreview = byId<HTMLPreElement>('json-preview');
const modeButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.cw-mode button[data-mode]'));
const runDemoBtn = byId<HTMLButtonElement>('run-demo');
const demoProgressEl = byId<HTMLParagraphElement>('demo-progress');
const demoResultEl = byId<HTMLParagraphElement>('demo-result');
const pickedSizeEl = byId<HTMLSpanElement>('picked-size');
const cartGotSizeEl = byId<HTMLSpanElement>('cart-got-size');
const beforePanel = byId<HTMLElement>('before');
const beforeStatusEl = byId<HTMLParagraphElement>('before-status');
const beforePickedEl = byId<HTMLElement>('before-picked');
const beforeSentEl = byId<HTMLElement>('before-sent');
const beforeGotEl = byId<HTMLElement>('before-got');
const beforeWhyEl = byId<HTMLParagraphElement>('before-why');
const beforeVerdictEl = byId<HTMLSpanElement>('before-verdict');
const afterPanel = byId<HTMLElement>('after');
const afterStatusEl = byId<HTMLParagraphElement>('after-status');
const afterPickedEl = byId<HTMLElement>('after-picked');
const afterSentEl = byId<HTMLElement>('after-sent');
const afterGotEl = byId<HTMLElement>('after-got');
const afterWhyEl = byId<HTMLParagraphElement>('after-why');
const afterVerdictEl = byId<HTMLSpanElement>('after-verdict');
const demoSizeInputs = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="demo-size"]'));
const frameWrap = frameEl.parentElement;
const heroEl = document.querySelector<HTMLElement>('.cw-hero');
const illPickedLabels = Array.from(document.querySelectorAll<SVGTextElement>('[data-ill-picked]'));
const illFixedLabels = Array.from(document.querySelectorAll<SVGTextElement>('[data-ill-fixed]'));
const illFixedStamps = Array.from(document.querySelectorAll<SVGTextElement>('[data-ill-fixed-stamp]'));

const catalogue: CataloguePayload = {
  variants: { XS: 'variant-xs', M: 'variant-m', L: 'variant-l' },
  byVariant: { 'variant-xs': 'XS', 'variant-m': 'M', 'variant-l': 'L' },
};

let requestedMode: Mode = 'bug';
let state: ShopState | null = null;
let holdArmed = false;
let held = new Map<number, Size>();
let heldInfo: HeldInfo | null = null;
let pendingCart: PendingCart | null = null;
let runs: Record<Mode, RunEvidence | null> = { bug: null, fixed: null };
let currentRun: RunEvidence | null = null;
let runSeq = 0;
let replaying = false;
let replayToken = 0;
let notice = '';
let guidedRunning = false;
let catalogueReady = false;

const waiters: Array<() => void> = [];

function notifyWaiters(): void {
  for (const waiter of [...waiters]) {
    waiter();
  }
}

function waitUntil(predicate: () => boolean): Promise<void> {
  if (predicate()) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    let timer = 0;
    const check = (): void => {
      if (!predicate()) {
        return;
      }
      window.clearTimeout(timer);
      const index = waiters.indexOf(check);
      if (index >= 0) {
        waiters.splice(index, 1);
      }
      resolve();
    };
    timer = window.setTimeout(() => {
      const index = waiters.indexOf(check);
      if (index >= 0) {
        waiters.splice(index, 1);
      }
      reject(new Error('Timed out waiting for the local shop to respond.'));
    }, 10000);
    waiters.push(check);
  });
}

function sendRelease(requestId: number): void {
  frameEl.contentWindow?.postMessage(
    { source: 'cartwitness-console', type: 'variant-release', requestId },
    window.location.origin,
  );
}

function sendCommand(command: string, payload: Record<string, unknown> = {}): void {
  frameEl.contentWindow?.postMessage(
    { source: 'cartwitness-console', type: 'command', command, ...payload },
    window.location.origin,
  );
}

function releaseAllHeld(): void {
  if (held.size === 0) {
    return;
  }
  for (const requestId of [...held.keys()]) {
    held.delete(requestId);
    sendRelease(requestId);
  }
  if (heldInfo) {
    heldInfo = { ...heldInfo, released: true };
  }
  renderLive();
  notifyWaiters();
}

function liveStatusText(): string {
  if (replaying) {
    if (held.size > 0) {
      const heldSize = heldInfo?.size ?? state?.selectedSize ?? '';
      return `Replay: holding the ${heldSize} lookup · Add ${state?.addDisabled ? 'disabled' : 'enabled'}.`;
    }
    return `Replay: driving the fixed shop with the ${runs.bug?.selectedSizeAtClick ?? 'same'} choice…`;
  }
  if (!state) {
    return 'Loading local shop…';
  }
  const add = state.addDisabled ? 'disabled' : 'enabled';
  if (held.size > 0) {
    const heldSize = heldInfo?.size ?? state.selectedSize;
    return `Holding variant response for ${heldSize} · lookup "${state.lookup}" · Add ${add}.`;
  }
  if (state.cartPending) {
    return 'Cart request in flight…';
  }
  if (state.lookupPending) {
    return `Variant lookup pending for ${state.selectedSize} · Add ${add}.`;
  }
  return `Selected ${state.selectedSize} · lookup ${state.lookup} · Add ${add}.`;
}

function renderControls(): void {
  holdToggle.setAttribute('aria-pressed', String(holdArmed));
  holdToggle.textContent = replaying
    ? 'Hold: automatic replay'
    : holdArmed
      ? 'Hold armed — click to disarm'
      : 'Hold variant response';
  holdToggle.disabled = guidedRunning;
  releaseBtn.disabled = held.size === 0 || guidedRunning;
  replayBtn.disabled = replaying || guidedRunning || runs.bug === null;
  replayBtn.textContent = replaying ? 'Replaying…' : 'Replay on fixed';
  runDemoBtn.disabled = guidedRunning || replaying;
  resetBtn.disabled = replaying || guidedRunning;
  exportBtn.disabled = replaying || guidedRunning || (runs.bug === null && runs.fixed === null);
  const shownMode = state?.mode ?? requestedMode;
  for (const button of modeButtons) {
    button.disabled = replaying || guidedRunning;
    button.setAttribute('aria-pressed', String(button.dataset.mode === shownMode));
  }
}

function renderLive(): void {
  const mode = state?.mode ?? requestedMode;
  modeCaption.textContent = `LIVE SHOP · /?mode=${mode}`;
  liveStatus.textContent = liveStatusText();
  noticeEl.textContent = notice;
  renderControls();
}

function setOutcome(element: HTMLElement, outcome: EvidenceOutcome | 'idle'): void {
  element.dataset.outcome = outcome;
  element.textContent = outcome.toUpperCase();
}

function ledgerRow(mode: Mode, run: RunEvidence | null): HTMLElement {
  const row = document.createElement('div');
  row.className = 'cw-ledger-row';
  row.setAttribute('data-testid', `ledger-${mode}`);

  const modeEl = document.createElement('span');
  modeEl.className = 'cw-ledger-mode';
  modeEl.textContent = mode.toUpperCase();

  const summary = document.createElement('span');
  summary.className = 'cw-ledger-summary';

  const chip = document.createElement('span');
  chip.className = 'cw-chip';
  chip.setAttribute('data-testid', `ledger-verdict-${mode}`);

  if (run) {
    const visible = run.selectedSizeAtClick ?? 'no visible choice';
    const returned = run.returnedCartItem
      ? `${run.returnedCartItem.size} / ${run.returnedCartItem.variantId}`
      : run.cartTransport === 'failed'
        ? 'transport failed (unconfirmed)'
        : 'nothing';
    summary.textContent = `${visible} visible → shop reported ${run.outgoingCartRequest.variantId} → got ${returned}`;
    setOutcome(chip, run.checker.overall);
  } else {
    summary.textContent = 'No witness recorded yet';
    setOutcome(chip, 'idle');
  }

  row.append(modeEl, summary, chip);
  return row;
}

function renderInspector(): void {
  const run = currentRun;
  if (!run) {
    runLabel.textContent = 'Awaiting first witness';
    fieldVisible.textContent = '—';
    fieldExpected.textContent = '—';
    fieldSent.textContent = '—';
    fieldReturned.textContent = '—';
    setOutcome(verdictRequest, 'idle');
    setOutcome(verdictReceipt, 'idle');
    setOutcome(verdictOverall, 'idle');
  } else {
    runLabel.textContent = `${run.mode === 'fixed' ? 'Fixed' : 'Buggy'} shop · ${run.id}`;
    fieldVisible.textContent = run.selectedSizeAtClick ?? '—';
    fieldExpected.textContent = run.expectedVariantId ?? '—';
    fieldSent.textContent = run.outgoingCartRequest.variantId;
    fieldReturned.textContent = run.returnedCartItem
      ? `${run.returnedCartItem.size} · ${run.returnedCartItem.variantId}`
      : run.cartTransport === 'failed'
        ? 'Unconfirmed · cart transport failed'
        : 'No item returned';
    setOutcome(verdictRequest, run.checker.request);
    setOutcome(verdictReceipt, run.checker.receipt);
    setOutcome(verdictOverall, run.checker.overall);
  }

  ledgerEl.replaceChildren(ledgerRow('bug', runs.bug), ledgerRow('fixed', runs.fixed));
}

function evidencePayload(): Record<string, unknown> {
  const recorded = (['bug', 'fixed'] as const)
    .map((mode) => runs[mode])
    .filter((run): run is RunEvidence => run !== null);
  return {
    schema: 'cartwitness.evidence.v1',
    product: 'CartWitness',
    generatedAt: new Date().toISOString(),
    redaction: 'Local fixture only. No live store, customer, payment or credential data.',
    fixture: {
      kind: 'local-only',
      catalogue: catalogue.variants,
    },
    runs: recorded,
  };
}

function renderJson(): void {
  jsonPreview.textContent = JSON.stringify(evidencePayload(), null, 2);
}

function renderAll(): void {
  renderLive();
  renderInspector();
  renderJson();
}

function loadShop(mode: Mode): void {
  replayToken += 1;
  requestedMode = mode;
  holdArmed = false;
  held.clear();
  heldInfo = null;
  pendingCart = null;
  state = null;
  frameEl.src = `/?mode=${mode}`;
  renderAll();
  notifyWaiters();
}

function onVariantRequest(requestId: number, size: Size): void {
  if (holdArmed) {
    for (const staleId of [...held.keys()]) {
      held.delete(staleId);
      sendRelease(staleId);
    }
    held.set(requestId, size);
    heldInfo = {
      size,
      addDisabledWhileHeld: state?.addDisabled ?? null,
      lookupWhileHeld: state?.lookup ?? null,
      released: false,
    };
    notice = `Holding the ${size} variant response while the shop shows "${state?.lookup ?? 'pending'}".`;
  } else {
    heldInfo = null;
    sendRelease(requestId);
    notice = `Variant lookup for ${size} resolved without a hold.`;
  }
  renderLive();
  notifyWaiters();
}

function asSize(value: unknown): Size | null {
  return value === 'XS' || value === 'M' || value === 'L' ? value : null;
}

function onCartRequest(variantId: string, visibleSize: Size | null): void {
  pendingCart = {
    mode: state?.mode ?? requestedMode,
    visibleSizeAtClick: visibleSize,
    variantId,
    hold: heldInfo ? { ...heldInfo } : null,
  };
  heldInfo = null;
  notice = visibleSize
    ? `Shop reported intent to send ${variantId} while ${visibleSize} was the validated choice at click time.`
    : `Shop reported intent to send ${variantId}, but the click-time choice snapshot was missing or disagreed with the DOM.`;
  renderLive();
  notifyWaiters();
}

function onCartResponse(response: CartResponse | null, transport: TransportStatus): void {
  const cart = pendingCart;
  pendingCart = null;
  if (!cart) {
    return;
  }
  const failed = transport === 'failed';
  const returned = failed ? null : response?.items?.[0] ?? null;
  const report = compare({
    visibleSelectedSize: cart.visibleSizeAtClick,
    catalogue: catalogue.byVariant as Catalogue,
    observedOutgoingVariantId: cart.variantId,
    returnedCartItem: returned,
  });
  const run: RunEvidence = {
    id: `${cart.mode}-${++runSeq}`,
    mode: cart.mode,
    selectedSizeAtClick: cart.visibleSizeAtClick,
    expectedVariantId: cart.visibleSizeAtClick
      ? catalogue.variants[cart.visibleSizeAtClick] ?? null
      : null,
    shopReportedIntent: { variantId: cart.variantId, source: 'shop-reported-intent' as 'shop-reported-intent' },
    outgoingCartRequest: { variantId: cart.variantId },
    observedNetworkReceipt: returned,
    returnedCartItem: returned,
    cartTransport: failed ? 'failed' : 'ok',
    receiptStatus: failed || !returned ? 'unconfirmed' : 'confirmed',
    evidenceSources: {
      outgoing: 'shop-reported-intent',
      receipt: 'observed-network-receipt',
    },
    checker: report,
    holdObservation: cart.hold,
  };
  runs[cart.mode] = run;
  currentRun = run;
  notice = failed
    ? `Cart transport failed for the ${cart.mode} shop; receipt unconfirmed and no pass can be claimed.`
    : `Witness recorded for the ${cart.mode} shop: ${cart.visibleSizeAtClick ?? 'no visible choice'} visible, shop reported ${cart.variantId} sent, overall ${report.overall}.`;
  renderAll();
  notifyWaiters();
}

async function replayFixed(fromGuided = false): Promise<void> {
  if (replaying || (guidedRunning && !fromGuided)) {
    return;
  }
  const size = runs.bug?.selectedSizeAtClick ?? state?.selectedSize ?? null;
  if (!size) {
    return;
  }

  replaying = true;
  runs.fixed = null;
  if (currentRun?.mode === 'fixed') {
    currentRun = runs.bug;
  }
  notice = `Replaying the ${size} choice on the fixed shop…`;
  loadShop('fixed');
  const token = replayToken;
  renderAll();

  try {
    await waitUntil(
      () =>
        token === replayToken &&
        state?.mode === 'fixed' &&
        state.lookup === 'Ready' &&
        state.addDisabled === false,
    );

    holdArmed = true;
    notice = `Hold armed automatically for the ${size} replay.`;
    renderLive();
    sendCommand('select-size', { size });

    await waitUntil(() => token === replayToken && held.size > 0 && heldInfo?.size === size);
    await waitUntil(
      () =>
        token === replayToken &&
        state?.mode === 'fixed' &&
        state.selectedSize === size &&
        state.addDisabled === true,
    );

    releaseAllHeld();
    notice = `Released the ${size} lookup; waiting for the fixed shop to settle.`;
    renderLive();

    await waitUntil(
      () =>
        token === replayToken &&
        state?.mode === 'fixed' &&
        state.selectedSize === size &&
        state.lookup === 'Ready' &&
        state.addDisabled === false,
    );

    sendCommand('click-add');
    await waitUntil(() => token === replayToken && runs.fixed !== null);
    notice = `Replay complete: the fixed shop answered for ${size}.`;
  } catch (error) {
    notice = error instanceof Error ? error.message : 'Replay failed.';
  } finally {
    if (token === replayToken) {
      replaying = false;
      holdArmed = false;
      releaseAllHeld();
      renderAll();
    }
  }
}

type GuidedSide = 'before' | 'after';

const guidedPanels = {
  before: {
    panel: beforePanel,
    status: beforeStatusEl,
    picked: beforePickedEl,
    sent: beforeSentEl,
    got: beforeGotEl,
    why: beforeWhyEl,
    verdict: beforeVerdictEl,
  },
  after: {
    panel: afterPanel,
    status: afterStatusEl,
    picked: afterPickedEl,
    sent: afterSentEl,
    got: afterGotEl,
    why: afterWhyEl,
    verdict: afterVerdictEl,
  },
};

function chosenDemoSize(): Size {
  const checked = demoSizeInputs.find((input) => input.checked);
  return checked && (checked.value === 'M' || checked.value === 'L') ? checked.value : 'M';
}

function renderIllustration(size: Size): void {
  for (const label of illPickedLabels) {
    label.textContent = size;
  }
  for (const label of illFixedLabels) {
    label.textContent = size;
  }
  for (const stamp of illFixedStamps) {
    stamp.textContent = `CART ${size}`;
  }
}

function setPanelWaiting(side: GuidedSide, status: string, picked: Size, why: string): void {
  const refs = guidedPanels[side];
  refs.panel.dataset.state = 'waiting';
  refs.status.textContent = status;
  refs.picked.textContent = picked;
  refs.sent.textContent = '—';
  refs.got.textContent = '—';
  refs.why.textContent = why;
  refs.verdict.dataset.outcome = 'idle';
  refs.verdict.textContent = 'WAITING';
}

function resetGuidedPanels(size: Size): void {
  setPanelWaiting(
    'before',
    'Waiting for a live run…',
    size,
    'The demo will press Add while the size lookup is still held.',
  );
  setPanelWaiting(
    'after',
    'Waiting for the fixed replay…',
    size,
    'The demo will replay the same choice on the fixed shop.',
  );
  demoResultEl.dataset.outcome = 'idle';
  demoResultEl.textContent = 'Waiting for both receipts.';
}

function renderGuidedPanel(side: GuidedSide, run: RunEvidence): void {
  const refs = guidedPanels[side];
  const picked = run.selectedSizeAtClick ?? 'no visible choice';
  const returned = run.returnedCartItem;
  const failed = run.cartTransport === 'failed' || !returned;
  refs.panel.dataset.state = 'recorded';
  refs.status.textContent =
    run.cartTransport === 'failed'
      ? `Recorded live · cart transport failed · ${run.id}`
      : `Recorded live · ${run.id}`;
  refs.picked.textContent = picked;
  refs.sent.textContent = run.cartTransport === 'failed'
    ? `attempted ${run.outgoingCartRequest.variantId} (unconfirmed)`
    : run.outgoingCartRequest.variantId;
  refs.got.textContent = returned
    ? `${returned.size} · ${returned.variantId}`
    : 'unconfirmed · no receipt';
  setOutcome(refs.verdict, run.checker.overall);
  if (failed) {
    refs.why.textContent =
      'The cart request could not be confirmed, so no conclusion is drawn from this receipt.';
  } else if (run.checker.receipt === 'mismatch') {
    refs.why.textContent = 'The shop was still updating your size when Add was pressed.';
  } else if (run.checker.receipt === 'match') {
    refs.why.textContent = 'Add waited for the selected size.';
  } else {
    refs.why.textContent = 'The receipt did not give a clear answer either way.';
  }
}

function renderGuidedResult(bugRun: RunEvidence, fixedRun: RunEvidence | null): void {
  if (!guidedRunning) {
    return;
  }
  const bothConfirmed =
    fixedRun !== null &&
    bugRun.receiptStatus === 'confirmed' &&
    fixedRun.receiptStatus === 'confirmed' &&
    bugRun.cartTransport === 'ok' &&
    fixedRun.cartTransport === 'ok' &&
    bugRun.returnedCartItem !== null &&
    fixedRun.returnedCartItem !== null;
  const sameSelection =
    bugRun.selectedSizeAtClick !== null &&
    fixedRun !== null &&
    fixedRun.selectedSizeAtClick === bugRun.selectedSizeAtClick;
  const verified =
    bothConfirmed &&
    sameSelection &&
    bugRun.checker.overall === 'mismatch' &&
    fixedRun.checker.overall === 'match';

  if (verified) {
    demoResultEl.dataset.outcome = 'match';
    demoResultEl.textContent = `Complete comparison, recorded live: you picked ${bugRun.selectedSizeAtClick}, the buggy shop sent ${bugRun.returnedCartItem!.size}; after the fix the same choice sent ${fixedRun!.returnedCartItem!.size}.`;
    return;
  }

  const fixedConfirmedMismatch =
    fixedRun !== null &&
    fixedRun.receiptStatus === 'confirmed' &&
    fixedRun.cartTransport === 'ok' &&
    fixedRun.checker.overall === 'mismatch';
  if (fixedConfirmedMismatch) {
    demoResultEl.dataset.outcome = 'mismatch';
    demoResultEl.textContent = `Fix failed: the same ${fixedRun!.selectedSizeAtClick ?? 'choice'} still mismatched after the fix. The fixed shop returned ${fixedRun!.returnedCartItem?.size ?? 'a different item'} instead of the chosen size.`;
    return;
  }

  demoResultEl.dataset.outcome = 'inconclusive';
  if (bothConfirmed && sameSelection && bugRun.checker.overall === 'match') {
    demoResultEl.textContent =
      'Not reproduced: the buggy shop matched the chosen size, so there is no mismatch to compare. Try again.';
  } else if (bothConfirmed && bugRun.checker.overall === 'mismatch' && fixedRun?.checker.overall === 'match' && !sameSelection) {
    demoResultEl.textContent =
      'Incomplete: the two runs did not use the same choice, so no result is claimed. Try again.';
  } else {
    demoResultEl.textContent =
      'Inconclusive: a cart receipt was not confirmed or could not be compared, so sent and received items are unverified. Try again.';
  }
}

async function runGuidedDemo(): Promise<void> {
  if (guidedRunning || replaying) {
    return;
  }
  const size = chosenDemoSize();
  guidedRunning = true;
  runDemoBtn.disabled = true;
  runDemoBtn.textContent = `Running ${size} demo…`;
  for (const input of demoSizeInputs) {
    input.disabled = true;
  }
  frameWrap?.classList.add('cw-locked');
  frameWrap?.setAttribute('inert', '');
  heroEl?.classList.add('cw-art-hidden');
  renderIllustration(size);
  resetGuidedPanels(size);
  demoProgressEl.textContent = `Starting the ${size} demo on the live example shop…`;
  try {
    await waitUntil(() => catalogueReady);
    demoProgressEl.textContent = 'Loaded the local catalogue. Resetting any earlier runs…';
    runs = { bug: null, fixed: null };
    currentRun = null;
    loadShop('bug');
    const token = replayToken;
    await waitUntil(
      () =>
        token === replayToken &&
        state?.mode === 'bug' &&
        state.selectedSize === 'XS' &&
        state.lookup === 'Ready' &&
        state.addDisabled === false,
    );
    holdArmed = true;
    renderLive();
    demoProgressEl.textContent = `Slowing the connection: holding the ${size} size lookup…`;
    sendCommand('select-size', { size });
    await waitUntil(
      () =>
        token === replayToken &&
        held.size > 0 &&
        heldInfo?.size === size &&
        state?.lookupPending === true,
    );
    demoProgressEl.textContent = `Pressing Add while ${size} is still being looked up…`;
    sendCommand('click-add');
    await waitUntil(() => token === replayToken && runs.bug !== null);
    const bugRun = runs.bug;
    if (!bugRun) {
      throw new Error('The buggy shop did not record a run.');
    }
    renderGuidedPanel('before', bugRun);
    cartGotSizeEl.textContent = bugRun.returnedCartItem ? bugRun.returnedCartItem.size : 'unknown';
    demoProgressEl.textContent = `Recorded the buggy shop's answer for ${size}. Releasing the held lookup…`;
    releaseAllHeld();
    await waitUntil(
      () =>
        token === replayToken &&
        held.size === 0 &&
        state?.mode === 'bug' &&
        state.lookup === 'Ready',
    );
    demoProgressEl.textContent = `Replaying the same ${size} choice on the fixed shop…`;
    await replayFixed(true);
    const fixedRun = runs.fixed;
    if (fixedRun) {
      renderGuidedPanel('after', fixedRun);
    }
    renderGuidedResult(bugRun, fixedRun);
    const outcome = demoResultEl.dataset.outcome;
    demoProgressEl.textContent =
      outcome === 'match'
        ? `Demo finished: the ${size} choice was checked on both builds.`
        : outcome === 'mismatch'
          ? `Demo finished: the fix did not match the ${size} choice.`
          : 'Demo finished, but the comparison is incomplete. Try again.';
  } catch (error) {
    demoResultEl.dataset.outcome = 'inconclusive';
    demoResultEl.textContent =
      'Inconclusive: the demo stopped before both receipts were confirmed, so no result is claimed. Try again.';
    demoProgressEl.textContent = `The demo stopped: ${
      error instanceof Error ? error.message : 'unknown error'
    } Controls restored — try again.`;
  } finally {
    guidedRunning = false;
    holdArmed = false;
    releaseAllHeld();
    runDemoBtn.disabled = false;
    runDemoBtn.textContent = 'Run live demo';
    for (const input of demoSizeInputs) {
      input.disabled = false;
    }
    frameWrap?.classList.remove('cw-locked');
    frameWrap?.removeAttribute('inert');
    renderAll();
  }
}

function attachListeners(): void {
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.origin !== window.location.origin || event.source !== frameEl.contentWindow) {
      return;
    }
    const data = event.data as Record<string, unknown> | null;
    if (!data || data.source !== 'cartwitness-shop') {
      return;
    }
    switch (data.type) {
      case 'state':
        state = data.state as ShopState;
        renderLive();
        notifyWaiters();
        break;
      case 'variant-request':
        onVariantRequest(Number(data.requestId), data.size as Size);
        break;
      case 'cart-request':
        onCartRequest(String(data.variantId), asSize(data.visibleSizeAtClick));
        break;
      case 'cart-response':
        onCartResponse(
          data.response as CartResponse | null,
          data.transport === 'failed' ? 'failed' : 'ok',
        );
        break;
      default:
        break;
    }
  });

  holdToggle.addEventListener('click', () => {
    if (replaying || guidedRunning) {
      return;
    }
    holdArmed = !holdArmed;
    if (holdArmed) {
      notice = 'Hold armed. Pick a size in the shop to pause its variant response.';
    } else {
      releaseAllHeld();
      notice = 'Hold off. Variant responses resolve immediately.';
    }
    renderLive();
  });

  releaseBtn.addEventListener('click', () => {
    if (guidedRunning) {
      return;
    }
    releaseAllHeld();
    notice = 'Variant response released.';
    renderLive();
  });

  replayBtn.addEventListener('click', () => {
    if (replaying || guidedRunning) {
      return;
    }
    void replayFixed();
  });

  resetBtn.addEventListener('click', () => {
    if (replaying || guidedRunning) {
      return;
    }
    runs = { bug: null, fixed: null };
    currentRun = null;
    notice = 'Cleared. Arm the hold, choose a size, then add to cart.';
    loadShop('bug');
  });

  exportBtn.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(evidencePayload(), null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'cartwitness-evidence.json';
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    notice = 'Exported redacted evidence JSON.';
    renderLive();
  });

  for (const button of modeButtons) {
    button.addEventListener('click', () => {
      if (replaying || guidedRunning) {
        return;
      }
      const mode = button.dataset.mode as Mode;
      notice = `Loaded the ${mode} shop.`;
      loadShop(mode);
    });
  }

  runDemoBtn.addEventListener('click', () => {
    void runGuidedDemo();
  });

  for (const input of demoSizeInputs) {
    input.addEventListener('change', () => {
      if (guidedRunning || replaying) {
        return;
      }
      const size = chosenDemoSize();
      pickedSizeEl.textContent = size;
      cartGotSizeEl.textContent = 'XS';
      renderIllustration(size);
      heroEl?.classList.remove('cw-art-hidden');
      runs = { bug: null, fixed: null };
      currentRun = null;
      notice = '';
      resetGuidedPanels(size);
      demoProgressEl.textContent = 'One click runs the whole check on the live example shop.';
      loadShop('bug');
    });
  }
}

async function init(): Promise<void> {
  attachListeners();
  try {
    const response = await fetch('/api/catalogue');
    if (!response.ok) {
      throw new Error(`Catalogue request failed with ${response.status}`);
    }
    const payload = (await response.json()) as CataloguePayload;
    catalogue.variants = payload.variants;
    catalogue.byVariant = payload.byVariant;
    catalogueReady = true;
  } catch (error) {
    console.error(error);
    notice = 'Could not load the local fixture catalogue.';
  }
  loadShop('bug');
}

void init();
