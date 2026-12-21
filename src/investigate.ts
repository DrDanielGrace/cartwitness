import { runCase } from './case-runner.js';
import type { Plan, Run } from './case-runner.js';
import { exportTest } from './case-export.js';

type ExampleSource = 'recorded' | 'local';
type PlanSource = ExampleSource | 'live';
type RunOutcome = Run['outcome'];

type ExampleEntry = {
  complaint: string;
  plan: Plan;
  source: ExampleSource;
  model?: string;
};

type ExamplesPayload = {
  examples: ExampleEntry[];
  live: boolean;
};

type PlanPayload = {
  plan: Plan;
  source: PlanSource;
  model?: string;
};

type RunPair = {
  before: Run;
  after: Run;
};

type AssessmentKind = 'fixed-match' | 'verified-block' | 'not-reproduced' | 'incomplete';

type Assessment = {
  kind: AssessmentKind;
  chip: string;
  outcome: RunOutcome | 'idle';
  title: string;
  detail: string;
  adviceAllowed: boolean;
};

const MAX_COMPLAINT = 320;
const SAMPLE_COMPLAINT = 'I picked medium and tapped Add right away. My cart showed XS.';

const SOURCE_LABELS: Record<PlanSource, string> = {
  recorded: 'Recorded Nexus plan · live browser run',
  live: 'Live Nexus plan',
  local: 'Local rules · no AI call',
};

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Missing investigation element: #${id}`);
  }
  return element as T;
}

const form = byId<HTMLFormElement>('complaint-form');
const complaintInput = byId<HTMLTextAreaElement>('complaint');
const complaintCount = byId<HTMLSpanElement>('complaint-count');
const examplesStatus = byId<HTMLSpanElement>('examples-status');
const presetList = byId<HTMLDivElement>('preset-list');
const investigateButton = byId<HTMLButtonElement>('investigate');
const liveNote = byId<HTMLParagraphElement>('live-note');
const planSourceChip = byId<HTMLSpanElement>('plan-source');
const planModel = byId<HTMLSpanElement>('plan-model');
const planHypothesis = byId<HTMLParagraphElement>('plan-hypothesis');
const planParameters = byId<HTMLParagraphElement>('plan-parameters');
const resultHypothesis = byId<HTMLParagraphElement>('result-hypothesis');
const frameWrap = document.querySelector<HTMLElement>('.inv-frame-wrap');
const caseFrame = byId<HTMLIFrameElement>('case-shop');
const progressList = byId<HTMLOListElement>('case-progress');
const caseResult = byId<HTMLElement>('case-result');
const resultVerdict = byId<HTMLSpanElement>('result-verdict');
const resultSummary = byId<HTMLParagraphElement>('result-summary');
const evidenceGrid = byId<HTMLDivElement>('evidence-grid');
const beforeRunCard = byId<HTMLElement>('before-run');
const afterRunCard = byId<HTMLElement>('after-run');
const adviceBox = byId<HTMLElement>('advice-box');
const adviceText = byId<HTMLParagraphElement>('advice-text');
const staleNote = byId<HTMLParagraphElement>('stale-note');
const exportNote = byId<HTMLParagraphElement>('export-note');
const exportEvidenceButton = byId<HTMLButtonElement>('export-evidence');
const exportTestButton = byId<HTMLButtonElement>('export-test');

let liveEnabled: boolean | null = null;
let running = false;
let submittedComplaint: string | null = null;
let currentPlan: Plan | null = null;
let currentSource: PlanSource | null = null;
let currentModel: string | undefined;
let currentRuns: RunPair | null = null;
let currentAssessment: Assessment | null = null;
let runSequence = 0;
let progressSteps: string[] = [];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const cleaned = value.trim().replace(/\s+/g, ' ');
  return cleaned.length > 0 ? cleaned : null;
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

const shops = ['shirt', 'print'] as const;
const choices = ['M', 'L', 'Clay A3', 'Clay A4', 'Ink A3', 'Ink A4'] as const;
const timings = ['pending', 'settled'] as const;

function readPlan(value: unknown): Plan | null {
  if (!isObject(value)) {
    return null;
  }
  if (!isOneOf(value.shop, shops) || !isOneOf(value.choice, choices) || !isOneOf(value.timing, timings)) {
    return null;
  }
  if (typeof value.hypothesis !== 'string' || typeof value.advice !== 'string') {
    return null;
  }
  return {
    shop: value.shop,
    choice: value.choice,
    timing: value.timing,
    hypothesis: value.hypothesis,
    advice: value.advice,
  };
}

function readExamplesPayload(value: unknown): ExamplesPayload {
  if (!isObject(value) || !Array.isArray(value.examples)) {
    throw new Error('Examples response was not in the expected shape.');
  }
  const examples: ExampleEntry[] = [];
  for (const item of value.examples) {
    if (!isObject(item)) {
      continue;
    }
    const complaint = cleanString(item.complaint);
    const plan = readPlan(item.plan);
    const model = cleanString(item.model) ?? undefined;
    if (
      complaint !== null &&
      complaint.length <= MAX_COMPLAINT &&
      plan !== null &&
      isOneOf(item.source, ['recorded', 'local'] as const)
    ) {
      examples.push({ complaint, plan, source: item.source, model });
    }
  }
  return { examples, live: value.live === true };
}

function readPlanPayload(value: unknown): PlanPayload {
  if (!isObject(value)) {
    throw new Error('Planner response was not in the expected shape.');
  }
  const plan = readPlan(value.plan);
  if (plan === null || !isOneOf(value.source, ['recorded', 'live', 'local'] as const)) {
    throw new Error('Planner response did not contain a valid plan and source.');
  }
  const model = cleanString(value.model) ?? undefined;
  return { plan, source: value.source, model };
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

function updateComplaintCount(): void {
  complaintCount.textContent = `${complaintInput.value.length}/${MAX_COMPLAINT}`;
}

function inputIsStale(): boolean {
  return submittedComplaint !== null && complaintInput.value !== submittedComplaint;
}

function updateExportButtons(): void {
  const stale = inputIsStale();
  const canExport = !running && !stale && currentPlan !== null && currentRuns !== null;
  exportEvidenceButton.disabled = !canExport;
  exportTestButton.disabled = !canExport;
  staleNote.hidden = !stale;
}

function updateInvestigateButton(): void {
  investigateButton.disabled = running || complaintInput.value.trim().length === 0;
  investigateButton.textContent = running ? 'Investigating…' : 'Investigate complaint';
}

function handleComplaintInput(): void {
  updateComplaintCount();
  updateInvestigateButton();
  updateExportButtons();
  exportNote.textContent = '';
}

function renderLiveNote(): void {
  liveNote.dataset.live = liveEnabled === true ? 'true' : 'false';
  if (liveEnabled === true) {
    liveNote.textContent =
      'Live Nexus is enabled. Pressing Investigate sends this complaint to the local planner, which may make a live AI call.';
    return;
  }
  if (liveEnabled === false) {
    liveNote.textContent =
      'The planner reports live Nexus is off. Pressing Investigate may use a recorded example or local rules with no AI call.';
    return;
  }
  liveNote.textContent = 'Planner mode is not confirmed yet. No complaint is sent while you type or choose a preset.';
}

function resetProgress(): void {
  progressSteps = [];
  progressList.replaceChildren();
}

function addProgress(step: string): void {
  const cleaned = cleanString(step);
  if (!cleaned) {
    return;
  }
  progressSteps.push(cleaned);
  const item = document.createElement('li');
  item.textContent = cleaned;
  progressList.append(item);
  progressList.scrollTop = progressList.scrollHeight;
}

function sourceLabel(source: PlanSource): string {
  return SOURCE_LABELS[source];
}

function renderPlan(payload: PlanPayload): void {
  currentPlan = payload.plan;
  currentSource = payload.source;
  currentModel = payload.model;
  planSourceChip.dataset.outcome = payload.source === 'local' ? 'blocked' : 'match';
  planSourceChip.textContent = sourceLabel(payload.source);
  planModel.textContent = payload.model ? `Model: ${payload.model}` : '';
  planHypothesis.textContent = payload.plan.hypothesis || 'No hypothesis was supplied.';
  planParameters.textContent = `${payload.plan.shop} shop · choose ${payload.plan.choice} · ${payload.plan.timing} timing`;
  resultHypothesis.textContent = payload.plan.hypothesis || 'No hypothesis was supplied.';
}

function setRunField(card: HTMLElement, field: string, value: string): void {
  const element = card.querySelector<HTMLElement>(`[data-field="${field}"]`);
  if (element) {
    element.textContent = value;
  }
}

function outcomeLabel(outcome: RunOutcome | 'idle'): string {
  switch (outcome) {
    case 'match':
      return 'MATCH';
    case 'mismatch':
      return 'MISMATCH';
    case 'blocked':
      return 'SAFE BLOCK';
    case 'inconclusive':
      return 'UNKNOWN';
    default:
      return 'WAITING';
  }
}

function runExplanation(run: Run): string {
  if (run.outcome === 'match') {
    return 'Measured evidence matched the selected choice.';
  }
  if (run.outcome === 'mismatch') {
    return 'Measured evidence did not match the selected choice.';
  }
  if (run.outcome === 'blocked') {
    return 'Safe block: the runner reports a controlled stop, not missing evidence.';
  }
  return 'Unknown: evidence is missing or ambiguous, so this is never counted as a pass.';
}

function renderRun(card: HTMLElement, run: Run): void {
  const blocked = run.outcome === 'blocked';
  card.dataset.outcome = run.outcome;
  setRunField(card, 'choice', run.choice || '—');
  setRunField(card, 'sent', run.sent ?? (blocked ? 'No add request · safe block' : 'Not observed'));
  setRunField(card, 'received', run.received ?? (blocked ? 'No item added' : 'Not observed'));
  setRunField(card, 'receivedId', run.receivedId ?? (blocked ? 'No received ID' : 'Unknown'));
  setRunField(
    card,
    'status',
    typeof run.status === 'number' ? `HTTP ${run.status}` : blocked ? 'No HTTP add request' : 'Unknown',
  );
  setRunField(card, 'outcome', outcomeLabel(run.outcome));
  const outcomeChip = card.querySelector<HTMLElement>('[data-field="outcome"]');
  if (outcomeChip) {
    outcomeChip.dataset.outcome = run.outcome;
  }
  setRunField(card, 'explanation', runExplanation(run));
}

function resetRunCard(card: HTMLElement): void {
  card.dataset.outcome = 'idle';
  for (const field of ['choice', 'sent', 'received', 'receivedId', 'status']) {
    setRunField(card, field, '—');
  }
  setRunField(card, 'outcome', 'WAITING');
  const outcomeChip = card.querySelector<HTMLElement>('[data-field="outcome"]');
  if (outcomeChip) {
    outcomeChip.dataset.outcome = 'idle';
  }
  setRunField(card, 'explanation', 'Waiting for measurement.');
}

function resetResultForRun(): void {
  caseResult.dataset.state = 'running';
  resultVerdict.dataset.outcome = 'idle';
  resultVerdict.textContent = 'RUNNING';
  resultSummary.textContent = 'The browser run is in progress. No verdict is claimed yet.';
  resultHypothesis.textContent = currentPlan?.hypothesis || 'No hypothesis selected yet.';
  evidenceGrid.hidden = false;
  resetRunCard(beforeRunCard);
  resetRunCard(afterRunCard);
  adviceBox.hidden = true;
  adviceText.textContent = '';
}

function verifiedSafeBlock(run: Run): boolean {
  return (
    run.outcome === 'blocked' &&
    run.sent === null &&
    run.received === null &&
    run.receivedId === null &&
    run.status === null
  );
}

function assessRuns(before: Run, after: Run): Assessment {
  const sameChoice = before.choice.length > 0 && before.choice === after.choice;
  if (sameChoice && before.outcome === 'mismatch' && after.outcome === 'match') {
    return {
      kind: 'fixed-match',
      chip: 'FIXED · MISMATCH → MATCH',
      outcome: 'match',
      title: 'Complaint reproduced. The same choice matched after the fix.',
      detail:
        'The before and after runs measured the identical selected choice. Evidence moved from mismatch to match, so this is the only mismatch-to-match result treated as fixed.',
      adviceAllowed: true,
    };
  }
  if (
    before.outcome === 'mismatch' &&
    before.choice === 'Clay A3' &&
    after.choice === 'Clay A3' &&
    verifiedSafeBlock(after)
  ) {
    return {
      kind: 'verified-block',
      chip: 'VERIFIED SAFE BLOCK',
      outcome: 'blocked',
      title: 'Complaint reproduced. The fixed path safely blocked the bad add.',
      detail:
        'Both runs measured Clay A3. The after run produced no add request, no received item or ID, and no HTTP status, so this is a verified safe block rather than unknown evidence.',
      adviceAllowed: true,
    };
  }
  if (sameChoice && before.outcome === 'match' && after.outcome === 'match') {
    return {
      kind: 'not-reproduced',
      chip: 'HEALTHY CONTROL · NOT REPRODUCED',
      outcome: 'inconclusive',
      title: 'Complaint not reproduced in the before run.',
      detail:
        'Before and after both matched the identical selected choice, so no defect is claimed. A healthy control is evidence too, but it is not a reproduction.',
      adviceAllowed: false,
    };
  }
  return {
    kind: 'incomplete',
    chip: 'INCOMPLETE · NO PASS',
    outcome: 'inconclusive',
    title: 'Incomplete evidence. No pass is claimed.',
    detail:
      'The same choice did not move from measured mismatch to measured match, and the evidence is not a verified Clay A3 safe block. A healthy control also requires match before and after; every other result is incomplete.',
    adviceAllowed: before.outcome === 'mismatch',
  };
}

function renderResults(runs: RunPair): void {
  if (!currentPlan) {
    return;
  }
  currentRuns = runs;
  const assessment = assessRuns(runs.before, runs.after);
  currentAssessment = assessment;
  caseResult.dataset.state = assessment.kind;
  resultVerdict.dataset.outcome = assessment.outcome;
  resultVerdict.textContent = assessment.chip;
  resultSummary.textContent = `${assessment.title} ${assessment.detail}`;
  renderRun(beforeRunCard, runs.before);
  renderRun(afterRunCard, runs.after);

  const advice = currentPlan.advice.trim();
  if (assessment.adviceAllowed && advice) {
    adviceText.textContent = advice;
    adviceBox.hidden = false;
  } else {
    adviceText.textContent = '';
    adviceBox.hidden = true;
  }
  updateExportButtons();
}

function showInvestigationError(message: string): void {
  caseResult.dataset.state = 'incomplete';
  resultVerdict.dataset.outcome = 'inconclusive';
  resultVerdict.textContent = 'INCOMPLETE · NO PASS';
  resultSummary.textContent = `${message} Incomplete or unavailable evidence is never counted as a pass.`;
  evidenceGrid.hidden = false;
  resetRunCard(beforeRunCard);
  resetRunCard(afterRunCard);
  adviceBox.hidden = true;
  adviceText.textContent = '';
}

async function responseError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as unknown;
    if (isObject(body) && cleanString(body.error)) {
      return cleanString(body.error) as string;
    }
  } catch {
    // Fall through to the status-only message.
  }
  return `Planner returned HTTP ${response.status}.`;
}

async function requestPlan(complaint: string): Promise<PlanPayload> {
  let response: Response;
  try {
    response = await fetch('./api/plan', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ complaint }),
    });
  } catch (error) {
    throw new Error(`Could not reach the local planner: ${errorMessage(error, 'network request failed')}`);
  }
  if (!response.ok) {
    throw new Error(await responseError(response));
  }
  return readPlanPayload((await response.json()) as unknown);
}

function downloadText(filename: string, text: string, type: string): void {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function evidenceExportPayload(): string {
  if (!currentPlan || !currentRuns || !currentAssessment) {
    throw new Error('No completed evidence is available to export.');
  }
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      complaintExcluded: true,
      source: currentSource,
      model: currentModel ?? null,
      plan: currentPlan,
      runs: currentRuns,
      assessment: {
        kind: currentAssessment.kind,
        verdict: currentAssessment.chip,
        title: currentAssessment.title,
      },
      progress: [...progressSteps],
    },
    null,
    2,
  );
}

async function investigateComplaint(): Promise<void> {
  if (running) {
    return;
  }
  const complaint = complaintInput.value.trim();
  if (!complaint) {
    resultSummary.textContent = 'Enter a complaint before investigating.';
    complaintInput.focus();
    return;
  }
  if (complaint.length > MAX_COMPLAINT) {
    resultSummary.textContent = `Complaints are limited to ${MAX_COMPLAINT} characters.`;
    complaintInput.focus();
    return;
  }

  complaintInput.value = complaint;
  handleComplaintInput();
  const sequence = ++runSequence;
  running = true;
  submittedComplaint = complaint;
  currentPlan = null;
  currentSource = null;
  currentModel = undefined;
  currentRuns = null;
  currentAssessment = null;
  exportNote.textContent = '';
  updateInvestigateButton();
  updateExportButtons();
  resetProgress();
  resetResultForRun();
  if (frameWrap) {
    frameWrap.hidden = false;
  }
  addProgress('Complaint submitted to the local planner.');

  try {
    const payload = await requestPlan(complaint);
    if (sequence !== runSequence) {
      return;
    }
    renderPlan(payload);
    addProgress(`${sourceLabel(payload.source)} received. Starting the browser run.`);

    const runs = await runCase(payload.plan, caseFrame, (step: string) => {
      if (sequence === runSequence) {
        addProgress(step);
      }
    });
    if (sequence !== runSequence) {
      return;
    }
    addProgress('Browser run complete. Rendering measured evidence.');
    renderResults(runs);
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    caseResult.scrollIntoView({ block: 'nearest', behavior: reducedMotion ? 'auto' : 'smooth' });
  } catch (error) {
    if (sequence !== runSequence) {
      return;
    }
    showInvestigationError(errorMessage(error, 'The investigation could not be completed.'));
    addProgress('Investigation stopped before a complete verdict.');
  } finally {
    if (sequence === runSequence) {
      running = false;
      if (frameWrap) {
        frameWrap.hidden = true;
      }
      updateInvestigateButton();
      updateExportButtons();
    }
  }
}

function presetCaseLabel(example: ExampleEntry): string {
  if (example.plan.shop === 'print') {
    return `${example.plan.choice} · print`;
  }
  return `${example.plan.choice} · ${example.plan.timing === 'pending' ? 'slow' : 'waited'}`;
}

function renderPresetExamples(examples: ExampleEntry[]): void {
  presetList.replaceChildren();
  for (const [index, example] of examples.entries()) {
    const holder = document.createElement('div');
    holder.className = 'inv-preset';
    const button = document.createElement('button');
    button.type = 'button';
    const text = document.createElement('span');
    text.className = 'inv-preset-complaint';
    text.textContent = example.complaint;
    const meta = document.createElement('span');
    meta.className = 'inv-preset-meta';
    const source = example.source === 'recorded' ? 'Recorded Nexus plan' : 'Local rules · no AI call';
    meta.textContent = `${presetCaseLabel(example)} · ${source}`;
    const hypothesis = document.createElement('span');
    hypothesis.className = 'inv-preset-hypothesis';
    hypothesis.textContent = example.plan.hypothesis;
    button.append(text, meta, hypothesis);
    button.addEventListener('click', () => {
      complaintInput.value = example.complaint;
      handleComplaintInput();
      complaintInput.focus();
    });
    button.setAttribute(
      'aria-label',
      `Use preset example ${index + 1}: ${example.complaint}. ${meta.textContent}. Hypothesis: ${example.plan.hypothesis}`,
    );
    holder.append(button);
    presetList.append(holder);
  }
}

async function loadExamples(): Promise<void> {
  examplesStatus.textContent = 'Loading examples…';
  try {
    const response = await fetch('./api/examples', {
      headers: { accept: 'application/json' },
      cache: 'no-store',
    });
    if (!response.ok) {
      throw new Error(`Examples returned HTTP ${response.status}`);
    }
    const payload = readExamplesPayload((await response.json()) as unknown);
    liveEnabled = payload.live;
    renderPresetExamples(payload.examples);
    examplesStatus.textContent =
      payload.examples.length === 1 ? '1 preset available' : `${payload.examples.length} presets available`;
  } catch (error) {
    liveEnabled = null;
    presetList.replaceChildren();
    examplesStatus.textContent = 'Examples unavailable';
    liveNote.textContent = `Preset examples are unavailable: ${errorMessage(error, 'local examples request failed')}`;
    return;
  }
  renderLiveNote();
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  void investigateComplaint();
});

complaintInput.addEventListener('input', handleComplaintInput);

exportEvidenceButton.addEventListener('click', () => {
  if (exportEvidenceButton.disabled) {
    return;
  }
  try {
    downloadText('cartwitness-case-evidence.json', evidenceExportPayload(), 'application/json');
    exportNote.textContent = 'Evidence JSON prepared without the complaint text.';
  } catch (error) {
    exportNote.textContent = errorMessage(error, 'Evidence export failed.');
  }
});

exportTestButton.addEventListener('click', () => {
  if (exportTestButton.disabled || !currentPlan) {
    return;
  }
  try {
    downloadText('cartwitness-complaint.spec.ts', exportTest(currentPlan), 'text/plain');
    exportNote.textContent = 'Playwright test prepared from the current plan.';
  } catch (error) {
    exportNote.textContent = errorMessage(error, 'Playwright export failed.');
  }
});

complaintInput.value = SAMPLE_COMPLAINT;
handleComplaintInput();
updateExportButtons();
resetRunCard(beforeRunCard);
resetRunCard(afterRunCard);
void loadExamples();

export {};
