import { compare, type Catalogue, type EvidenceOutcome, type EvidenceReport } from './checker.js';

type Outcome = EvidenceOutcome | 'idle';

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Missing check element: #${id}`);
  }
  return element as T;
}

const form = byId<HTMLFormElement>('check-form');
const choiceInput = byId<HTMLInputElement>('choice');
const expectedInput = byId<HTMLInputElement>('expected');
const sentInput = byId<HTMLInputElement>('sent');
const receivedInput = byId<HTMLInputElement>('received');
const labelInput = byId<HTMLInputElement>('label');
const altIdInput = byId<HTMLInputElement>('alt-id');
const altLabelInput = byId<HTMLInputElement>('alt-label');
const sampleBtn = byId<HTMLButtonElement>('load-sample');
const resultEl = byId<HTMLDivElement>('result');
const resultHeadEl = byId<HTMLParagraphElement>('result-head');
const resultDetailEl = byId<HTMLParagraphElement>('result-detail');
const panelChoice = byId<HTMLElement>('panel-choice');
const panelExpected = byId<HTMLElement>('panel-expected');
const panelSent = byId<HTMLElement>('panel-sent');
const panelReceived = byId<HTMLElement>('panel-received');
const panelLabel = byId<HTMLElement>('panel-label');
const panelRequest = byId<HTMLSpanElement>('panel-request');
const panelReceipt = byId<HTMLSpanElement>('panel-receipt');
const panelOverall = byId<HTMLSpanElement>('panel-overall');

const inputs = [choiceInput, expectedInput, sentInput, receivedInput, labelInput, altIdInput, altLabelInput];

const SAMPLE = {
  choice: '900 mm Pearl White',
  expected: 'pw-900',
  sent: 'pw-1200',
  received: 'pw-1200',
  label: '1200 mm Pearl White',
  altId: 'pw-1200',
  altLabel: '1200 mm Pearl White',
};

function normalize(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function setOutcome(element: HTMLElement, outcome: Outcome): void {
  element.dataset.outcome = outcome;
  element.textContent = outcome === 'idle' ? 'IDLE' : outcome.toUpperCase();
}

function updatePanelFields(): void {
  const values: Array<[HTMLElement, string]> = [
    [panelChoice, normalize(choiceInput.value)],
    [panelExpected, normalize(expectedInput.value)],
    [panelSent, normalize(sentInput.value)],
    [panelReceived, normalize(receivedInput.value)],
    [panelLabel, normalize(labelInput.value)],
  ];
  for (const [element, value] of values) {
    element.textContent = value || '—';
  }
}

function showResult(
  outcome: Outcome,
  headline: string,
  detail: string,
  report?: EvidenceReport,
): void {
  resultEl.dataset.outcome = outcome;
  resultHeadEl.textContent = headline;
  resultDetailEl.textContent = detail;
  if (report) {
    setOutcome(panelRequest, report.request);
    setOutcome(panelReceipt, report.receipt);
    setOutcome(panelOverall, report.overall);
  } else {
    setOutcome(panelRequest, 'inconclusive');
    setOutcome(panelReceipt, 'inconclusive');
    setOutcome(panelOverall, 'inconclusive');
  }
}

function markStale(): void {
  updatePanelFields();
  if (resultEl.dataset.outcome !== 'idle') {
    resultEl.dataset.outcome = 'idle';
    resultHeadEl.textContent = 'Details changed.';
    resultDetailEl.textContent = 'Press Check the receipt to check the new values.';
    setOutcome(panelRequest, 'idle');
    setOutcome(panelReceipt, 'idle');
    setOutcome(panelOverall, 'idle');
  }
}

function runCheck(): void {
  const choice = normalize(choiceInput.value);
  const expectedId = normalize(expectedInput.value);
  const sentId = normalize(sentInput.value);
  const receivedId = normalize(receivedInput.value);
  const label = normalize(labelInput.value);
  const altId = normalize(altIdInput.value);
  const altLabel = normalize(altLabelInput.value);
  updatePanelFields();

  const missing: string[] = [];
  if (!choice) missing.push('chosen option');
  if (!expectedId) missing.push('product ID for the chosen option');
  if (!sentId) missing.push('product ID sent to the cart');
  if (!receivedId) missing.push('product ID returned in the cart receipt');
  if (!label) missing.push('option name returned in the cart receipt');
  if (missing.length > 0) {
    showResult(
      'inconclusive',
      'Incomplete evidence.',
      `Missing: ${missing.join(', ')}. Enter every required field so the cart can be checked.`,
    );
    return;
  }

  if ((altId && !altLabel) || (!altId && altLabel)) {
    showResult(
      'inconclusive',
      'Incomplete alternate item.',
      'Fill in both the optional alternate product ID and its option name, or leave both empty. No assumption is made about the missing half.',
    );
    return;
  }

  if (altId && altId === expectedId) {
    showResult(
      'inconclusive',
      'Ambiguous product IDs.',
      `The alternate product ID “${altId}” duplicates the expected product ID. Use distinct IDs so the catalogue is unambiguous.`,
    );
    return;
  }

  if (altLabel && altLabel.toLowerCase() === choice.toLowerCase()) {
    showResult(
      'inconclusive',
      'Ambiguous option names.',
      `The alternate option name “${altLabel}” duplicates the chosen option. Use distinct option names so the catalogue is unambiguous.`,
    );
    return;
  }

  const catalogue: Record<string, string> = Object.create(null) as Record<string, string>;
  catalogue[expectedId] = choice;
  if (altId && altLabel) {
    catalogue[altId] = altLabel;
  }

  const unknown: string[] = [];
  if (!Object.hasOwn(catalogue, sentId)) {
    unknown.push(`the sent product ID “${sentId}”`);
  }
  if (!Object.hasOwn(catalogue, receivedId)) {
    unknown.push(`the returned product ID “${receivedId}”`);
  }
  if (unknown.length > 0) {
    showResult(
      'inconclusive',
      'Unknown product ID.',
      `Could not verify ${unknown.join(' or ')} because it is not in the catalogue built from the expected ID${altId ? ' and alternate ID' : ''}. Add the optional alternate item if it is a second stocked product, or correct the ID. Unrecognised IDs are never assumed.`,
    );
    return;
  }

  const report = compare({
    visibleSelectedSize: choice,
    catalogue: catalogue as Catalogue,
    observedOutgoingVariantId: sentId,
    returnedCartItem: { size: label, variantId: receivedId },
  });

  if (report.overall === 'match') {
    showResult(
      'match',
      'Match: the cart received the chosen option.',
      `You chose “${choice}” (${expectedId}). The shop sent ${sentId} and the cart returned ${receivedId} (${label}).`,
      report,
    );
    return;
  }

  if (report.overall === 'mismatch') {
    const problems: string[] = [];
    if (report.request === 'mismatch') {
      problems.push(
        `The shop sent ${sentId} (${catalogue[sentId]}), not the chosen ${expectedId} (${choice}).`,
      );
    }
    if (report.receipt === 'mismatch') {
      problems.push(
        `The cart returned ${receivedId} (${label}), not the chosen ${expectedId} (${choice}).`,
      );
    }
    showResult(
      'mismatch',
      'Mismatch: the cart did not match the chosen option.',
      problems.join(' ') || `Chosen “${choice}” (${expectedId}); sent ${sentId}; returned ${receivedId} (${label}).`,
      report,
    );
    return;
  }

  const missingProof: string[] = [];
  if (report.request === 'inconclusive') {
    missingProof.push('the sent ID could not be compared with the chosen option');
  }
  if (report.receipt === 'inconclusive') {
    missingProof.push('the returned item could not be compared with the chosen option');
  }
  showResult(
    'inconclusive',
    'Inconclusive: the evidence is incomplete.',
    `${missingProof.join('; ') || 'The evidence could not be compared'}. No pass is claimed.`,
    report,
  );
}

function loadSample(): void {
  choiceInput.value = SAMPLE.choice;
  expectedInput.value = SAMPLE.expected;
  sentInput.value = SAMPLE.sent;
  receivedInput.value = SAMPLE.received;
  labelInput.value = SAMPLE.label;
  altIdInput.value = SAMPLE.altId;
  altLabelInput.value = SAMPLE.altLabel;
  runCheck();
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  runCheck();
});

sampleBtn.addEventListener('click', loadSample);

for (const input of inputs) {
  input.addEventListener('input', markStale);
}

updatePanelFields();
