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

const embedded = window.parent !== window;
const mode: Mode =
  new URLSearchParams(window.location.search).get('mode') === 'fixed' ? 'fixed' : 'bug';

const sizeInputs = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="size"]'));
const selectedSizeEl = document.querySelector<HTMLElement>('[data-testid="selected-size"]')!;
const lookupEl = document.querySelector<HTMLElement>('[data-testid="lookup"]')!;
const addButton = document.querySelector<HTMLButtonElement>('[data-testid="add"]')!;
const cartEl = document.querySelector<HTMLElement>('[data-testid="cart"]')!;
const modeLabelEl = document.querySelector<HTMLElement>('[data-mode-label]');

document.body.dataset.mode = mode;
if (modeLabelEl) {
  modeLabelEl.textContent = mode === 'fixed' ? 'Fixed build' : 'Buggy build';
}

let selectedSize: Size = 'XS';
let activeVariantId: string | null = null;
let lookupPending = false;
let lookupSeq = 0;
let cartPending = false;
let holdSeq = 0;

function postToHost(message: Record<string, unknown>): void {
  if (!embedded) {
    return;
  }
  window.parent.postMessage({ source: 'cartwitness-shop', ...message }, window.location.origin);
}

function snapshot(): ShopState {
  return {
    mode,
    selectedSize,
    lookup: lookupEl.textContent ?? '',
    addDisabled: addButton.disabled,
    cart: cartEl.textContent ?? '',
    lookupPending,
    cartPending,
  };
}

function render(): void {
  selectedSizeEl.textContent = selectedSize;
  lookupEl.textContent = lookupPending
    ? `Checking ${selectedSize}`
    : activeVariantId
      ? 'Ready'
      : 'Unavailable';
  lookupEl.dataset.state = lookupPending
    ? 'pending'
    : activeVariantId
      ? 'ready'
      : 'unavailable';
  const waitingForLookup = lookupPending || activeVariantId === null;
  addButton.disabled =
    cartPending || (mode === 'fixed' ? waitingForLookup : activeVariantId === null);
  postToHost({ type: 'state', state: snapshot() });
}

async function holdVariantResponse(size: Size): Promise<void> {
  if (!embedded) {
    return;
  }
  const requestId = ++holdSeq;
  postToHost({ type: 'variant-request', requestId, size });
  await new Promise<void>((resolve) => {
    const onMessage = (event: MessageEvent): void => {
      if (event.origin !== window.location.origin) {
        return;
      }
      const data = event.data as { source?: string; type?: string; requestId?: number } | null;
      if (
        data?.source === 'cartwitness-console' &&
        data.type === 'variant-release' &&
        data.requestId === requestId
      ) {
        window.removeEventListener('message', onMessage);
        resolve();
      }
    };
    window.addEventListener('message', onMessage);
  });
}

async function lookupSize(size: Size): Promise<void> {
  const seq = ++lookupSeq;
  lookupPending = true;
  if (mode === 'fixed') {
    activeVariantId = null;
  }
  render();

  try {
    const response = await fetch(`/api/variants/${encodeURIComponent(size)}`);
    if (!response.ok) {
      throw new Error(`Variant lookup failed with ${response.status}`);
    }
    const body = (await response.json()) as { variantId: string };
    if (seq !== lookupSeq) {
      return;
    }
    if (embedded) {
      await holdVariantResponse(size);
      if (seq !== lookupSeq) {
        return;
      }
    }
    activeVariantId = body.variantId;
  } catch (error) {
    if (seq !== lookupSeq) {
      return;
    }
    if (mode === 'fixed') {
      activeVariantId = null;
    }
    console.error(error);
  } finally {
    if (seq === lookupSeq) {
      lookupPending = false;
      render();
    }
  }
}

async function submitCart(variantId: string, visibleSizeAtClick: Size | null): Promise<void> {
  postToHost({ type: 'cart-request', variantId, visibleSizeAtClick });
  try {
    const response = await fetch('/api/cart', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ variantId }),
    });
    if (!response.ok) {
      throw new Error(`Cart request failed with ${response.status}`);
    }
    const body = (await response.json()) as CartResponse;
    cartEl.textContent = body.items.map((item) => `${item.size}:${item.variantId}`).join(', ');
    postToHost({ type: 'cart-response', variantId, response: body, transport: 'ok' });
  } catch (error) {
    cartEl.textContent = 'Cart error';
    postToHost({ type: 'cart-response', variantId, response: null, transport: 'failed' });
    console.error(error);
  } finally {
    cartPending = false;
    render();
  }
}

function visibleSizeAtClick(): Size | null {
  const shown = (selectedSizeEl.textContent ?? '').trim();
  const checked = sizeInputs.find((input) => input.checked)?.value ?? null;
  if (!shown || shown !== checked) {
    return null;
  }
  return shown === 'XS' || shown === 'M' || shown === 'L' ? shown : null;
}

addButton.addEventListener('click', () => {
  if (addButton.disabled) {
    return;
  }
  const variantId = activeVariantId;
  if (!variantId) {
    return;
  }
  const visibleSize = visibleSizeAtClick();
  cartPending = true;
  render();
  void submitCart(variantId, visibleSize);
});

for (const input of sizeInputs) {
  input.addEventListener('change', () => {
    if (!input.checked) {
      return;
    }
    selectedSize = input.value as Size;
    void lookupSize(selectedSize);
  });
}

if (embedded) {
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.origin !== window.location.origin) {
      return;
    }
    const data = event.data as
      | { source?: string; type?: string; command?: string; size?: string }
      | null;
    if (data?.source !== 'cartwitness-console' || data.type !== 'command') {
      return;
    }
    if (data.command === 'select-size') {
      const input = sizeInputs.find((item) => item.value === data.size);
      if (input && !input.checked) {
        input.click();
      } else if (input) {
        selectedSize = input.value as Size;
        void lookupSize(selectedSize);
      }
    } else if (data.command === 'click-add') {
      addButton.click();
    }
  });
}

void lookupSize(selectedSize);
