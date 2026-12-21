import { compare } from './checker.js';

export type Plan={shop:'shirt'|'print',choice:'M'|'L'|'Clay A3'|'Clay A4'|'Ink A3'|'Ink A4',timing:'pending'|'settled',hypothesis:string,advice:string};
export type Run={choice:string,sent:string|null,received:string|null,receivedId:string|null,status:number|null,outcome:'match'|'mismatch'|'blocked'|'inconclusive'};

type Mode = 'bug' | 'fixed';
type FetchRecord = {
  requestBody: unknown;
  responseBody: unknown;
  status: number | null;
  redirected: boolean;
  failed: boolean;
  done: boolean;
  requestParseFailed: boolean;
  responseParseFailed: boolean;
};

type FetchObserver = {
  records: FetchRecord[];
  restore: () => void;
};

type Receipt = {
  label: string;
  id: string;
};

const SHIRT_CATALOGUE: Readonly<Record<string, string>> = {
  'variant-xs': 'XS',
  'variant-m': 'M',
  'variant-l': 'L',
};

const PRINT_CATALOGUE: Readonly<Record<string, string>> = {
  '710': 'Ink A4',
  '720': 'Ink A3',
  '810': 'Clay A4',
};

const normalize = (value: string | null | undefined): string =>
  (value ?? '').trim().replace(/\s+/g, ' ');

export function validatePlan(plan: Plan): void {
  if (!plan || typeof plan !== 'object') {
    throw new TypeError('A complaint plan object is required.');
  }
  if (plan.shop !== 'shirt' && plan.shop !== 'print') {
    throw new TypeError('Plan shop must be shirt or print.');
  }
  if (plan.timing !== 'pending' && plan.timing !== 'settled') {
    throw new TypeError('Plan timing must be pending or settled.');
  }
  if (typeof plan.hypothesis !== 'string' || typeof plan.advice !== 'string') {
    throw new TypeError('Plan hypothesis and advice must be inert strings.');
  }
  if (plan.shop === 'shirt' && plan.choice !== 'M' && plan.choice !== 'L') {
    throw new TypeError('Shirt plans only support M or L.');
  }
  if (
    plan.shop === 'print' &&
    plan.choice !== 'Clay A3' &&
    plan.choice !== 'Clay A4' &&
    plan.choice !== 'Ink A3' &&
    plan.choice !== 'Ink A4'
  ) {
    throw new TypeError('Print plans only support the four print fixture combinations.');
  }
  if (plan.shop === 'print' && plan.timing !== 'settled') {
    throw new TypeError('Print fixture plans only support settled timing.');
  }
}

function fixtureUrl(shop: Plan['shop'], mode: Mode): string {
  const url = shop === 'shirt'
    ? new URL('./', location.href)
    : new URL('./prints', location.href);
  url.searchParams.set('mode', mode);
  return url.href;
}

function emptyRun(choice: string, outcome: Run['outcome'] = 'inconclusive'): Run {
  return { choice, sent: null, received: null, receivedId: null, status: null, outcome };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

async function waitForDom<T>(
  check: () => T | false | null | undefined,
  description: string,
  timeoutMs = 5000,
): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) {
      return value;
    }
    if (performance.now() >= deadline) {
      throw new Error(`Timed out waiting for ${description}.`);
    }
    await delay(20);
  }
}

function sameOriginWindow(iframe: HTMLIFrameElement): Window {
  const win = iframe.contentWindow;
  if (!win) {
    throw new Error('The fixture iframe has no window.');
  }
  try {
    if (win.location.origin !== window.location.origin) {
      throw new Error('The fixture iframe is not same-origin.');
    }
  } catch {
    throw new Error('The fixture iframe is not same-origin.');
  }
  return win;
}

async function loadFixture(iframe: HTMLIFrameElement, url: string, timeoutMs = 6000): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = (): void => {
      window.clearTimeout(timer);
      iframe.removeEventListener('load', onLoad);
    };
    const finish = (error?: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };
    const onLoad = (): void => finish();
    const timer = window.setTimeout(() => finish(new Error('Timed out loading the demo fixture.')), timeoutMs);
    iframe.addEventListener('load', onLoad);
    try {
      iframe.src = url;
    } catch (error) {
      finish(error instanceof Error ? error : new Error('Unable to load the demo fixture.'));
    }
  });
  sameOriginWindow(iframe);
}

type VariantWaiter = {
  size: string;
  resolve: (requestId: number) => void;
  reject: (error: Error) => void;
  timer: number;
};

function createVariantHold(iframe: HTMLIFrameElement) {
  const requests = new Map<number, string>();
  const released = new Set<number>();
  const waiters: VariantWaiter[] = [];
  let closed = false;

  const removeWaiter = (waiter: VariantWaiter): void => {
    const index = waiters.indexOf(waiter);
    if (index >= 0) {
      waiters.splice(index, 1);
    }
  };

  const onMessage = (event: MessageEvent): void => {
    if (event.origin !== window.location.origin || event.source !== iframe.contentWindow) {
      return;
    }
    const data = event.data as {
      source?: string;
      type?: string;
      requestId?: number;
      size?: string;
    } | null;
    if (
      data?.source !== 'cartwitness-shop' ||
      data.type !== 'variant-request' ||
      typeof data.requestId !== 'number' ||
      typeof data.size !== 'string'
    ) {
      return;
    }
    requests.set(data.requestId, data.size);
    for (const waiter of [...waiters]) {
      if (waiter.size !== data.size) {
        continue;
      }
      window.clearTimeout(waiter.timer);
      removeWaiter(waiter);
      waiter.resolve(data.requestId);
    }
  };

  window.addEventListener('message', onMessage);

  const release = (requestId: number): void => {
    if (released.has(requestId)) {
      return;
    }
    released.add(requestId);
    iframe.contentWindow?.postMessage(
      { source: 'cartwitness-console', type: 'variant-release', requestId },
      window.location.origin,
    );
  };

  return {
    waitFor(size: string, timeoutMs = 5000): Promise<number> {
      for (const [requestId, seenSize] of requests) {
        if (seenSize === size) {
          return Promise.resolve(requestId);
        }
      }
      return new Promise<number>((resolve, reject) => {
        const waiter: VariantWaiter = {
          size,
          resolve,
          reject,
          timer: window.setTimeout(() => {
            removeWaiter(waiter);
            reject(new Error(`Timed out waiting for the ${size} variant hold.`));
          }, timeoutMs),
        };
        waiters.push(waiter);
      });
    },

    release,

    releaseAll(): void {
      for (const requestId of requests.keys()) {
        release(requestId);
      }
    },

    close(): void {
      if (closed) {
        return;
      }
      closed = true;
      window.removeEventListener('message', onMessage);
      for (const waiter of [...waiters]) {
        window.clearTimeout(waiter.timer);
        removeWaiter(waiter);
        waiter.reject(new Error('Variant hold listener closed.'));
      }
    },
  };
}

function requestUrl(input: RequestInfo | URL, win: Window): URL | null {
  try {
    if (input instanceof URL) {
      return new URL(input.href);
    }
    if (typeof input === 'string') {
      return new URL(input, win.location.href);
    }
    if (input && typeof input === 'object' && 'url' in input && typeof input.url === 'string') {
      return new URL(input.url, win.location.href);
    }
    return new URL(String(input), win.location.href);
  } catch {
    return null;
  }
}

function requestMethod(input: RequestInfo | URL, init: RequestInit | undefined): string {
  if (typeof init?.method === 'string') {
    return init.method.toUpperCase();
  }
  if (input && typeof input === 'object' && 'method' in input && typeof input.method === 'string') {
    return input.method.toUpperCase();
  }
  return 'GET';
}

async function readJsonRequestBody(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
): Promise<{ body: unknown; failed: boolean }> {
  if (typeof init?.body === 'string') {
    try {
      return { body: JSON.parse(init.body), failed: false };
    } catch {
      return { body: null, failed: true };
    }
  }
  try {
    const request = new Request(input as RequestInfo, init);
    return { body: await request.clone().json(), failed: false };
  } catch {
    return { body: null, failed: true };
  }
}

function installFetchObserver(win: Window, endpoint: string): FetchObserver {
  if (win.location.origin !== window.location.origin) {
    throw new Error('Refusing to wrap fetch on a cross-origin iframe.');
  }
  const original = win.fetch.bind(win);
  const records: FetchRecord[] = [];
  const expectedPath = new URL('.' + endpoint, window.location.href).pathname;
  const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = requestUrl(input, win);
    const target = url !== null &&
      url.origin === win.location.origin &&
      url.pathname === expectedPath &&
      requestMethod(input, init) === 'POST';
    if (!target) {
      return original(input, init);
    }

    const requestBody = await readJsonRequestBody(input, init);
    const record: FetchRecord = {
      requestBody: requestBody.body,
      responseBody: null,
      status: null,
      redirected: false,
      failed: false,
      done: false,
      requestParseFailed: requestBody.failed,
      responseParseFailed: false,
    };
    records.push(record);
    try {
      const response = await original(input, init);
      record.status = response.status;
      record.redirected = response.redirected;
      try {
        record.responseBody = await response.clone().json();
      } catch {
        record.responseParseFailed = true;
      }
      record.done = true;
      return response;
    } catch (error) {
      record.failed = true;
      record.done = true;
      throw error;
    }
  };

  win.fetch = wrapped as typeof win.fetch;
  return {
    records,
    restore() {
      if (win.fetch === wrapped) {
        win.fetch = original;
      }
    },
  };
}

async function waitForObservation(records: FetchRecord[]): Promise<FetchRecord | null> {
  const startDeadline = performance.now() + 500;
  while (records.length === 0 && performance.now() < startDeadline) {
    await delay(10);
  }
  if (records.length === 0) {
    return null;
  }
  return waitForDom(
    () => {
      const first = records[0];
      return first?.done ? first : null;
    },
    'the cart response',
    5000,
  );
}

function requestIdFor(shop: Plan['shop'], body: unknown): string | null {
  if (!body || typeof body !== 'object') {
    return null;
  }
  if (shop === 'shirt') {
    const variantId = (body as { variantId?: unknown }).variantId;
    return typeof variantId === 'string' && variantId.trim() ? variantId : null;
  }
  const sku = (body as { sku?: unknown }).sku;
  return typeof sku === 'number' && Number.isInteger(sku) ? String(sku) : null;
}

function receiptFor(shop: Plan['shop'], body: unknown): Receipt | null {
  if (!body || typeof body !== 'object') {
    return null;
  }
  if (shop === 'shirt') {
    const items = (body as { items?: unknown }).items;
    if (!Array.isArray(items) || items.length !== 1) {
      return null;
    }
    const item = items[0] as { size?: unknown; variantId?: unknown };
    if (typeof item?.size !== 'string' || typeof item.variantId !== 'string') {
      return null;
    }
    const label = normalize(item.size);
    const id = item.variantId.trim();
    return label && id ? { label, id } : null;
  }

  const line = (body as { line?: unknown }).line as {
    sku?: unknown;
    colour?: unknown;
    format?: unknown;
  } | null;
  if (
    !line ||
    typeof line.sku !== 'number' ||
    !Number.isInteger(line.sku) ||
    typeof line.colour !== 'string' ||
    typeof line.format !== 'string'
  ) {
    return null;
  }
  const label = normalize(`${line.colour} ${line.format}`);
  return label ? { label, id: String(line.sku) } : null;
}

function evaluateRecords(
  shop: Plan['shop'],
  visibleChoice: string,
  records: FetchRecord[],
  forceInconclusive = false,
): Run {
  const first = records[0];
  if (!first) {
    return emptyRun(visibleChoice);
  }

  const sent = requestIdFor(shop, first.requestBody);
  const receipt = receiptFor(shop, first.responseBody);
  const run: Run = {
    choice: visibleChoice,
    sent,
    received: receipt?.label ?? null,
    receivedId: receipt?.id ?? null,
    status: first.status,
    outcome: 'inconclusive',
  };

  if (
    forceInconclusive ||
    records.length !== 1 ||
    first.failed ||
    !first.done ||
    first.redirected ||
    first.status !== 200 ||
    first.requestParseFailed ||
    first.responseParseFailed ||
    !sent ||
    !receipt
  ) {
    return run;
  }

  const report = compare({
    visibleSelectedSize: visibleChoice,
    catalogue: shop === 'shirt' ? SHIRT_CATALOGUE : PRINT_CATALOGUE,
    observedOutgoingVariantId: sent,
    returnedCartItem: { size: receipt.label, variantId: receipt.id },
  });
  run.outcome = report.overall;
  return run;
}

function shirtControls(doc: Document) {
  const selected = doc.querySelector<HTMLElement>('[data-testid="selected-size"]');
  const lookup = doc.querySelector<HTMLElement>('[data-testid="lookup"]');
  const add = doc.querySelector<HTMLButtonElement>('[data-testid="add"]');
  const inputs = Array.from(doc.querySelectorAll<HTMLInputElement>('input[name="size"]'));
  if (!selected || !lookup || !add || inputs.length === 0) {
    throw new Error('The shirt fixture controls are missing.');
  }
  return { selected, lookup, add, inputs };
}

function visibleShirtChoice(doc: Document): string | null {
  const { selected, inputs } = shirtControls(doc);
  const shown = normalize(selected.textContent);
  const checked = inputs.find((input) => input.checked)?.value ?? '';
  return shown && shown === checked ? shown : null;
}

async function runShirt(
  plan: Plan & { shop: 'shirt' },
  mode: Mode,
  iframe: HTMLIFrameElement,
  onProgress: (step: string) => void,
): Promise<Run> {
  const holds = createVariantHold(iframe);
  let observer: FetchObserver | null = null;
  let targetRequestId: number | null = null;
  try {
    onProgress(`${mode}: loading shirt fixture`);
    await loadFixture(iframe, fixtureUrl('shirt', mode));
    const win = sameOriginWindow(iframe);
    const doc = win.document;
    if (doc.body.dataset.mode !== mode) {
      throw new Error(`The shirt fixture did not load the requested ${mode} mode.`);
    }

    const initialRequestId = await holds.waitFor('XS');
    onProgress(`${mode}: releasing initial XS lookup`);
    holds.release(initialRequestId);

    observer = installFetchObserver(win, '/api/cart');
    const controls = shirtControls(doc);
    await waitForDom(
      () => controls.lookup.dataset.state === 'ready' && !controls.add.disabled,
      `${mode} initial shirt lookup`,
    );

    const input = controls.inputs.find((item) => item.value === plan.choice);
    if (!input) {
      throw new Error(`The shirt fixture has no ${plan.choice} control.`);
    }
    onProgress(`${mode}: choosing ${plan.choice}`);
    input.click();
    targetRequestId = await holds.waitFor(plan.choice);

    if (plan.timing === 'settled') {
      onProgress(`${mode}: releasing settled ${plan.choice} lookup`);
      holds.release(targetRequestId);
      await waitForDom(
        () => controls.lookup.dataset.state === 'ready' && !controls.add.disabled,
        `${mode} settled shirt lookup`,
      );
    } else {
      await waitForDom(
        () => controls.lookup.dataset.state === 'pending',
        `${mode} pending shirt lookup`,
      );
      if (mode === 'fixed') {
        const visibleWhileHeld = visibleShirtChoice(doc);
        if (visibleWhileHeld !== plan.choice || !controls.add.disabled) {
          return emptyRun(visibleWhileHeld ?? '');
        }
        controls.add.click();
        await delay(150);
        if (observer.records.length !== 0) {
          return evaluateRecords('shirt', visibleWhileHeld, observer.records, true);
        }
        onProgress(`${mode}: fixed control blocked the pending Add`);
        holds.release(targetRequestId);
        await waitForDom(
          () => controls.lookup.dataset.state === 'ready' && !controls.add.disabled,
          `${mode} released shirt lookup`,
        );
      }
    }

    const visible = visibleShirtChoice(doc);
    if (visible !== plan.choice) {
      return emptyRun(visible ?? '');
    }
    onProgress(`${mode}: pressing Add`);
    controls.add.click();
    await waitForObservation(observer.records);
    const result = evaluateRecords('shirt', visible, observer.records);
    if (plan.timing === 'pending' && mode === 'bug') {
      holds.release(targetRequestId);
      await waitForDom(
        () => controls.lookup.dataset.state === 'ready',
        `${mode} cleanup shirt lookup`,
      );
    }
    return result;
  } finally {
    if (targetRequestId !== null) {
      holds.release(targetRequestId);
    }
    holds.releaseAll();
    observer?.restore();
    holds.close();
  }
}

function printControls(doc: Document) {
  const colour = doc.getElementById('colour') as HTMLSelectElement | null;
  const format = doc.getElementById('format') as HTMLSelectElement | null;
  const choice = doc.getElementById('choice') as HTMLElement | null;
  const availability = doc.getElementById('availability') as HTMLElement | null;
  const buy = doc.getElementById('buy') as HTMLButtonElement | null;
  if (!colour || !format || !choice || !availability || !buy) {
    throw new Error('The print fixture controls are missing.');
  }
  return { colour, format, choice, availability, buy };
}

function changeSelect(select: HTMLSelectElement, value: string): void {
  if (!Array.from(select.options).some((option) => option.value === value)) {
    throw new Error(`The print fixture has no ${value} option.`);
  }
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

function visiblePrintChoice(doc: Document): string | null {
  const visible = normalize(printControls(doc).choice.textContent);
  return visible || null;
}

async function runPrint(
  plan: Plan & { shop: 'print' },
  mode: Mode,
  iframe: HTMLIFrameElement,
  onProgress: (step: string) => void,
): Promise<Run> {
  let observer: FetchObserver | null = null;
  try {
    onProgress(`${mode}: loading print fixture`);
    await loadFixture(iframe, fixtureUrl('print', mode));
    const win = sameOriginWindow(iframe);
    const doc = win.document;
    if (doc.body.dataset.mode !== mode) {
      throw new Error(`The print fixture did not load the requested ${mode} mode.`);
    }
    observer = installFetchObserver(win, '/api/prints/bag');
    const controls = printControls(doc);
    const [colour, format] = plan.choice.split(' ');

    onProgress(`${mode}: choosing ${plan.choice}`);
    changeSelect(controls.colour, colour);
    changeSelect(controls.format, format);
    await waitForDom(
      () => visiblePrintChoice(doc) === plan.choice,
      `${mode} visible print choice`,
    );
    const visible = visiblePrintChoice(doc);
    if (visible !== plan.choice) {
      return emptyRun(visible ?? '');
    }

    if (plan.choice === 'Clay A3' && mode === 'fixed') {
      const unavailable = normalize(controls.availability.textContent) === 'Unavailable' &&
        controls.availability.dataset.state === 'unavailable';
      if (!unavailable || !controls.buy.disabled) {
        return emptyRun(visible);
      }
      controls.buy.click();
      await delay(150);
      if (observer.records.length === 0) {
        return emptyRun(visible, 'blocked');
      }
      return evaluateRecords('print', visible, observer.records, true);
    }

    onProgress(`${mode}: pressing Add to bag`);
    controls.buy.click();
    await waitForObservation(observer.records);
    return evaluateRecords('print', visible, observer.records);
  } finally {
    observer?.restore();
  }
}

export async function runCase(plan:Plan, iframe:HTMLIFrameElement, onProgress:(step:string)=>void):Promise<{before:Run,after:Run}> {
  validatePlan(plan);
  if (typeof onProgress !== 'function') {
    throw new TypeError('A progress callback is required.');
  }
  try {
    const before = plan.shop === 'shirt'
      ? await runShirt(plan as Plan & { shop: 'shirt' }, 'bug', iframe, onProgress)
      : await runPrint(plan as Plan & { shop: 'print' }, 'bug', iframe, onProgress);
    const after = plan.shop === 'shirt'
      ? await runShirt(plan as Plan & { shop: 'shirt' }, 'fixed', iframe, onProgress)
      : await runPrint(plan as Plan & { shop: 'print' }, 'fixed', iframe, onProgress);
    return { before, after };
  } finally {
    try {
      iframe.contentWindow?.stop();
    } catch {
      // The fixture may already be unloaded; blanking below is sufficient.
    }
    iframe.removeAttribute('srcdoc');
    iframe.src = 'about:blank';
  }
}
