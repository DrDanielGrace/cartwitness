import { test, expect } from '@playwright/test';
import { compare } from '../src/checker';

const CATALOGUE = {
  'variant-xs': 'XS',
  'variant-m': 'M',
  'variant-l': 'L',
} as const;

const happyEvidence = {
  visibleSelectedSize: 'M',
  catalogue: CATALOGUE,
  observedOutgoingVariantId: 'variant-m',
  returnedCartItem: { size: 'M', variantId: 'variant-m' },
} as const;

test('checker: happy path matches request, receipt and overall', () => {
  expect(compare(happyEvidence)).toEqual({
    request: 'match',
    receipt: 'match',
    overall: 'match',
  });
});

test('checker: wrong request is a mismatch and fails overall', () => {
  const report = compare({
    ...happyEvidence,
    observedOutgoingVariantId: 'variant-xs',
    returnedCartItem: { size: 'XS', variantId: 'variant-xs' },
  });

  expect(report.request).toBe('mismatch');
  expect(report.overall).toBe('mismatch');
});

test('checker: wrong receipt is a mismatch and fails overall', () => {
  const report = compare({
    ...happyEvidence,
    returnedCartItem: { size: 'L', variantId: 'variant-l' },
  });

  expect(report.request).toBe('match');
  expect(report.receipt).toBe('mismatch');
  expect(report.overall).toBe('mismatch');
});

test('checker: changed catalogue makes the request a mismatch', () => {
  const report = compare({
    ...happyEvidence,
    catalogue: {
      ...CATALOGUE,
      'variant-m': 'L',
    },
  });

  expect(report.request).toBe('mismatch');
  expect(report.overall).toBe('mismatch');
});

test('checker: missing response is inconclusive and never passes', () => {
  const report = compare({
    ...happyEvidence,
    returnedCartItem: null,
  });

  expect(report.request).toBe('match');
  expect(report.receipt).toBe('inconclusive');
  expect(report.overall).toBe('inconclusive');
  expect(report.overall).not.toBe('match');
});

test('checker: receipt is judged against the visible size, not the outgoing id', () => {
  const report = compare({
    visibleSelectedSize: 'M',
    catalogue: CATALOGUE,
    observedOutgoingVariantId: 'variant-xs',
    returnedCartItem: { size: 'M', variantId: 'variant-m' },
  });

  expect(report).toEqual({
    request: 'mismatch',
    receipt: 'match',
    overall: 'mismatch',
  });
});

test('checker: returned catalogue size disagrees with visible size', () => {
  const report = compare({
    visibleSelectedSize: 'M',
    catalogue: CATALOGUE,
    observedOutgoingVariantId: 'variant-m',
    returnedCartItem: { size: 'M', variantId: 'variant-l' },
  });

  expect(report).toEqual({
    request: 'match',
    receipt: 'mismatch',
    overall: 'mismatch',
  });
});

test('checker: missing visible selection is inconclusive and never passes', () => {
  const report = compare({
    visibleSelectedSize: null,
    catalogue: CATALOGUE,
    observedOutgoingVariantId: 'variant-m',
    returnedCartItem: { size: 'M', variantId: 'variant-m' },
  });

  expect(report).toEqual({
    request: 'inconclusive',
    receipt: 'inconclusive',
    overall: 'inconclusive',
  });
  expect(report.overall).not.toBe('match');
});

test('checker: a shared size cannot prove which colour was selected', () => {
  const input = {
    visibleSelectedSize: 'Medium',
    catalogue: { red: 'Medium', blue: 'Medium' },
    observedOutgoingVariantId: 'red',
    returnedCartItem: { variantId: 'red', size: 'Medium' },
  };
  expect(compare(input)).toEqual({ request: 'inconclusive', receipt: 'inconclusive', overall: 'inconclusive' });
});

test('checker: an ID swap fails even when the sizes agree', () => {
  expect(compare({
    visibleSelectedSize: 'Medium',
    catalogue: [{ id: 'red', size: 'Medium' }, { variantId: 'blue', size: 'Medium' }],
    observedOutgoingVariantId: 'red',
    returnedCartItem: { variantId: 'blue', size: 'Medium' },
  })).toEqual({ request: 'inconclusive', receipt: 'inconclusive', overall: 'mismatch' });
});

test('checker: a duplicate ID with conflicting labels cannot pass', () => {
  expect(compare({
    ...happyEvidence,
    catalogue: [{ id: 'variant-m', size: 'M' }, { id: 'variant-m', size: 'S' }],
  }).overall).toBe('inconclusive');
});
