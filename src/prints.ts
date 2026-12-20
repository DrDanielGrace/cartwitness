type Mode = 'bug' | 'fixed';
type BagLine = { sku: number; colour: string; format: string };
type BagResponse = { line: BagLine };

const SKUS: Record<string, number> = {
  'Ink A4': 710,
  'Ink A3': 720,
  'Clay A4': 810,
};

const mode: Mode =
  new URLSearchParams(window.location.search).get('mode') === 'fixed' ? 'fixed' : 'bug';

const colourSelect = document.getElementById('colour') as HTMLSelectElement;
const formatSelect = document.getElementById('format') as HTMLSelectElement;
const choiceEl = document.getElementById('choice') as HTMLElement;
const availabilityEl = document.getElementById('availability') as HTMLElement;
const buyButton = document.getElementById('buy') as HTMLButtonElement;
const receiptEl = document.getElementById('receipt') as HTMLElement;
const modeLabelEl = document.querySelector<HTMLElement>('[data-mode-label]');

document.body.dataset.mode = mode;
if (modeLabelEl) {
  modeLabelEl.textContent = mode === 'fixed' ? 'Fixed build' : 'Buggy build';
}

function skuFor(colour: string, format: string): number | null {
  const key = `${colour} ${format}`;
  return Object.hasOwn(SKUS, key) ? SKUS[key] : null;
}

function render(): void {
  const colour = colourSelect.value;
  const format = formatSelect.value;
  choiceEl.textContent = `${colour} ${format}`;
  const available = skuFor(colour, format) !== null;
  availabilityEl.textContent = available ? 'Available' : 'Unavailable';
  availabilityEl.dataset.state = available ? 'available' : 'unavailable';
  buyButton.disabled = mode === 'fixed' && !available;
}

async function addToBag(sku: number): Promise<void> {
  try {
    const response = await fetch('/api/prints/bag', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sku }),
    });
    if (!response.ok) {
      throw new Error(`Bag request failed with ${response.status}`);
    }
    const body = (await response.json()) as BagResponse;
    receiptEl.textContent = `${body.line.colour} ${body.line.format} · sku ${body.line.sku}`;
  } catch (error) {
    receiptEl.textContent = 'Bag error';
    console.error(error);
  }
}

buyButton.addEventListener('click', () => {
  if (buyButton.disabled) {
    return;
  }
  const colour = colourSelect.value;
  const format = formatSelect.value;
  let sku = skuFor(colour, format);
  if (sku === null && mode === 'bug' && colour === 'Clay' && format === 'A3') {
    sku = SKUS['Clay A4'];
  }
  if (sku === null) {
    return;
  }
  void addToBag(sku);
});

colourSelect.addEventListener('change', render);
formatSelect.addEventListener('change', render);

render();

export {};
