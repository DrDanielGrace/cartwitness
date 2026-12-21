import type { Page, Request, Response } from '@playwright/test';
import {
  compare,
  type Catalogue,
  type EvidenceReport,
  type ReturnedCartItem,
} from '../src/checker';

export type WitnessRequestExtractor = (
  request: Request,
) => string | null | undefined | Promise<string | null | undefined>;

export type WitnessReceiptExtractor = (
  response: Response,
) => ReturnedCartItem | null | undefined | Promise<ReturnedCartItem | null | undefined>;

export interface WitnessCartOptions {
  readChoice: () => string | null | undefined | Promise<string | null | undefined>;
  catalogue: Catalogue;
  cartPath: string;
  click: () => void | Promise<void>;
  extractRequest: WitnessRequestExtractor;
  extractReceipt: WitnessReceiptExtractor;
  timeoutMs?: number;
}

export type WitnessTransport = 'ok' | 'failed' | 'missing';

export interface WitnessCartEvidence {
  visibleChoiceAtClick: string | null;
  expectedId: string | null;
  outgoingRequestId: string | null;
  returnedCartItem: ReturnedCartItem | null;
  responseStatus: number | null;
  transport: WitnessTransport;
  receiptStatus: 'confirmed' | 'unconfirmed';
  requestObserved: boolean;
  responseObserved: boolean;
  report: EvidenceReport;
}

function normalizeText(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim().replace(/\s+/g, ' ');
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeReturnedItem(item: ReturnedCartItem | null | undefined): ReturnedCartItem | null {
  if (!item || typeof item !== 'object') {
    return null;
  }
  const size = normalizeText(item.size);
  const variantId = normalizeText(item.variantId);
  if (size === null && variantId === null) {
    return null;
  }
  return { size, variantId };
}

function expectedIdFor(catalogue: Catalogue, choice: string | null): string | null {
  if (!choice) {
    return null;
  }
  const matches: string[] = [];
  if (Array.isArray(catalogue)) {
    for (const entry of catalogue) {
      const id = normalizeText(entry?.id) ?? normalizeText(entry?.variantId);
      const size = normalizeText(entry?.size);
      if (id && size === choice) {
        matches.push(id);
      }
    }
  } else {
    for (const [id, value] of Object.entries(catalogue)) {
      const size =
        typeof value === 'string'
          ? normalizeText(value)
          : value && typeof value === 'object'
            ? normalizeText(value.size)
            : null;
      if (size === choice) {
        matches.push(id);
      }
    }
  }
  return matches.length === 1 ? matches[0] : null;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for ${label}`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export async function witnessCart(
  page: Page,
  opts: WitnessCartOptions,
): Promise<WitnessCartEvidence> {
  if (!opts.cartPath.startsWith('/') || opts.cartPath.includes('://')) {
    throw new Error('cartPath must be an exact same-origin path beginning with "/".');
  }
  const timeoutMs = opts.timeoutMs ?? 5000;
  const pageOrigin = new URL(page.url()).origin;
  const visibleChoiceAtClick = normalizeText(await opts.readChoice());

  let observedRequest: Request | null = null;
  let resolveRequest!: (request: Request | null) => void;
  const requestPromise = new Promise<Request | null>((resolve) => {
    resolveRequest = resolve;
  });

  const onRequest = (request: Request): void => {
    if (observedRequest) {
      return;
    }
    if (request.method() !== 'POST') {
      return;
    }
    let url: URL;
    try {
      url = new URL(request.url());
    } catch {
      return;
    }
    if (url.origin !== pageOrigin || url.pathname !== opts.cartPath) {
      return;
    }
    observedRequest = request;
    page.off('request', onRequest);
    resolveRequest(request);
  };

  page.on('request', onRequest);

  try {
    await opts.click();

    let request: Request | null = null;
    try {
      request = await withTimeout(requestPromise, timeoutMs, `POST ${opts.cartPath}`);
    } catch {
      request = null;
    }
    page.off('request', onRequest);

    let outgoingRequestId: string | null = null;
    let returnedCartItem: ReturnedCartItem | null = null;
    let responseStatus: number | null = null;
    let responseObserved = false;
    let transport: WitnessTransport = 'missing';

    if (request) {
      try {
        outgoingRequestId = normalizeText(
          await withTimeout(
            Promise.resolve(opts.extractRequest(request)),
            timeoutMs,
            'request extraction',
          ),
        );
      } catch {
        outgoingRequestId = null;
      }

      let response: Response | null = null;
      try {
        response = await withTimeout(request.response(), timeoutMs, 'cart response');
      } catch {
        response = null;
      }

      responseObserved = response !== null;
      responseStatus = response?.status() ?? null;
      if (response?.ok()) {
        transport = 'ok';
        try {
          const extracted = await withTimeout(
            Promise.resolve(opts.extractReceipt(response)),
            timeoutMs,
            'receipt extraction',
          );
          returnedCartItem = normalizeReturnedItem(extracted);
        } catch {
          returnedCartItem = null;
        }
      } else {
        transport = 'failed';
      }
    }

    const receiptStatus: 'confirmed' | 'unconfirmed' =
      responseObserved &&
      responseStatus !== null &&
      responseStatus >= 200 &&
      responseStatus < 300 &&
      Boolean(returnedCartItem?.variantId) &&
      Boolean(returnedCartItem?.size) &&
      returnedCartItem !== null
        ? 'confirmed'
        : 'unconfirmed';

    const report = compare({
      visibleSelectedSize: visibleChoiceAtClick,
      catalogue: opts.catalogue,
      observedOutgoingVariantId: outgoingRequestId,
      returnedCartItem,
    });

    return {
      visibleChoiceAtClick,
      expectedId: expectedIdFor(opts.catalogue, visibleChoiceAtClick),
      outgoingRequestId,
      returnedCartItem,
      responseStatus,
      transport,
      receiptStatus,
      requestObserved: request !== null,
      responseObserved,
      report,
    };
  } finally {
    page.off('request', onRequest);
  }
}
