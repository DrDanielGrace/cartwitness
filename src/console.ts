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
  releaseBtn.disabled = held.size === 0;
  replayBtn.disabled = replaying || runs.bug === null;
  replayBtn.textContent = replaying ? 'Replaying…' : 'Replay on fixed';
  resetBtn.disabled = replaying;
  exportBtn.disabled = replaying || (runs.bug === null && runs.fixed === null);
  const shownMode = state?.mode ?? requestedMode;
  for (const button of modeButtons) {
    button.disabled = replaying;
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

async function replayFixed(): Promise<void> {
  if (replaying) {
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
    if (replaying) {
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
    releaseAllHeld();
    notice = 'Variant response released.';
    renderLive();
  });

  replayBtn.addEventListener('click', () => {
    void replayFixed();
  });

  resetBtn.addEventListener('click', () => {
    if (replaying) {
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
      if (replaying) {
        return;
      }
      const mode = button.dataset.mode as Mode;
      notice = `Loaded the ${mode} shop.`;
      loadShop(mode);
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
  } catch (error) {
    console.error(error);
    notice = 'Could not load the local fixture catalogue.';
  }
  loadShop('bug');
}

void init();
