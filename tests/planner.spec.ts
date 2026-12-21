import { test, expect } from '@playwright/test';

let getExamples;
let isLiveAllowed;
let planComplaint;
let validatePlan;

test.beforeAll(async () => {
  ({ getExamples, isLiveAllowed, planComplaint, validatePlan } = await import('../planner.mjs'));
});

const noRecordings = async () => [];
const offline = { readRecorded: noRecordings };

const validPlan = (): Record<string, string> => ({
  shop: 'shirt',
  choice: 'M',
  timing: 'pending',
  hypothesis: 'The early add may use the previous size.',
  advice: 'Run the shirt browser check and compare the request with the receipt.',
});

test('planner local rules extract shirt medium pending and large settled', async () => {
  const pending = await planComplaint('I picked medium and tapped Add right away. My cart showed XS.', offline);
  expect(pending.source).toBe('local');
  expect(pending.model).toBeUndefined();
  expect(Object.keys(pending.plan)).toEqual(['shop', 'choice', 'timing', 'hypothesis', 'advice']);
  expect(pending.plan).toMatchObject({ shop: 'shirt', choice: 'M', timing: 'pending' });

  const settled = await planComplaint('I chose large, waited for the size lookup, then added it.', offline);
  expect(settled.source).toBe('local');
  expect(settled.plan).toMatchObject({ shop: 'shirt', choice: 'L', timing: 'settled' });

  const didNotWait = await planComplaint("Medium shirt, tapped Add immediately and didn't wait.", offline);
  expect(didNotWait.plan).toMatchObject({ shop: 'shirt', choice: 'M', timing: 'pending' });
});

test('planner local rules extract every supported print combination as settled', async () => {
  const cases = [
    ['Clay A3', 'Clay A4'],
    ['Clay A4', 'Ink A4'],
    ['Ink A3', 'Ink A4'],
    ['Ink A4', 'Ink A3'],
  ];
  for (const [wanted, received] of cases) {
    const result = await planComplaint(`I chose ${wanted} but got ${received}.`, offline);
    expect(result.source).toBe('local');
    expect(result.plan).toMatchObject({ shop: 'print', choice: wanted, timing: 'settled' });
  }
});

test('planner local examples are available when recordings are absent', async () => {
  const result = await getExamples({ live: false, readRecorded: noRecordings });
  expect(result.live).toBe(false);
  expect(result.examples.map((example) => example.complaint)).toEqual([
    'I picked medium and tapped Add right away. My cart showed XS.',
    'I chose Clay A3 but got Clay A4.',
    'I chose large, waited for the size lookup, then added it.',
  ]);
  expect(result.examples.every((example) => example.source === 'local')).toBe(true);
});

test('planner supplements valid recordings with only nonduplicate local examples', async () => {
  const recorded = [
    {
      complaint: 'I picked medium and tapped Add right away. My cart showed XS.',
      plan: validPlan(),
      source: 'recorded',
      model: 'recorded-model',
    },
    {
      complaint: 'I chose large, waited for the size lookup, then added it.',
      plan: { ...validPlan(), choice: 'L', timing: 'settled' },
      source: 'recorded',
      model: 'recorded-model',
    },
    {
      complaint: 'A custom recorded shirt complaint',
      plan: validPlan(),
      source: 'recorded',
      model: 'recorded-model',
    },
  ];
  const result = await getExamples({ live: false, readRecorded: async () => recorded });
  expect(result.examples).toHaveLength(4);
  expect(result.examples.slice(0, 3).every((example) => example.source === 'recorded')).toBe(true);
  expect(result.examples[3]).toMatchObject({
    complaint: 'I chose Clay A3 but got Clay A4.',
    source: 'local',
    plan: { shop: 'print', choice: 'Clay A3', timing: 'settled' },
  });
});

test('planner uses exact trimmed recorded complaints before any live provider', async () => {
  const recording = {
    complaint: 'A recorded complaint',
    plan: validPlan(),
    source: 'recorded',
    model: 'recorded-model',
  };
  const result = await planComplaint('  A recorded complaint  ', {
    live: true,
    readRecorded: async () => [recording],
    loadProvider: async () => {
      throw new Error('provider must not be called');
    },
  });
  expect(result).toEqual({ plan: validPlan(), source: 'recorded', model: 'recorded-model' });
});

test('planner exact local presets bypass the live provider', async () => {
  const result = await planComplaint('  I chose Clay A3 but got Clay A4.  ', {
    live: true,
    readRecorded: noRecordings,
    loadProvider: async () => {
      throw new Error('provider must not be called');
    },
  });
  expect(result.source).toBe('local');
  expect(result.model).toBeUndefined();
  expect(result.plan).toMatchObject({ shop: 'print', choice: 'Clay A3', timing: 'settled' });
});

test('planner rejects unsupported, ambiguous, invalid and private-looking input with actionable 422 errors', async () => {
  const rejected = [
    'The checkout felt wrong.',
    'I picked medium but got large.',
    'I picked medium and large right away.',
    'I chose Clay but got the wrong print.',
    'Email me at person@example.com about medium.',
    'My password is in this complaint about medium.',
    'See https://shop.example/order then complain about medium.',
    'x'.repeat(321),
  ];
  for (const complaint of rejected) {
    await expect(planComplaint(complaint, offline)).rejects.toMatchObject({ status: 422 });
  }
  await expect(planComplaint(42, offline)).rejects.toMatchObject({ status: 422 });
  await expect(planComplaint(null, offline)).rejects.toMatchObject({ status: 422 });
});

test('validatePlan returns normalized exact plans and rejects invalid combinations', async () => {
  const plan = validPlan();
  plan.hypothesis = '  A short hypothesis.  ';
  plan.advice = '  A short piece of advice.  ';
  expect(validatePlan(plan)).toEqual({
    shop: 'shirt',
    choice: 'M',
    timing: 'pending',
    hypothesis: 'A short hypothesis.',
    advice: 'A short piece of advice.',
  });

  expect(() => validatePlan({ ...validPlan(), shop: 'print', choice: 'Clay A3', timing: 'pending' })).toThrow();
  expect(() => validatePlan({ ...validPlan(), choice: 'Clay A3' })).toThrow();
  expect(() => validatePlan({ ...validPlan(), shop: 'print' })).toThrow();
});

test('validatePlan rejects missing, extra, wrong-type and oversized fields', async () => {
  expect(() => validatePlan(null)).toThrow();
  expect(() => validatePlan({ ...validPlan(), extra: true })).toThrow();
  expect(() => validatePlan({ ...validPlan(), timing: 'later' })).toThrow();
  expect(() => validatePlan({ ...validPlan(), choice: 'S' })).toThrow();
  expect(() => validatePlan({ ...validPlan(), hypothesis: '' })).toThrow();
  expect(() => validatePlan({ ...validPlan(), hypothesis: 'x'.repeat(281) })).toThrow();
  expect(() => validatePlan({ ...validPlan(), advice: 42 })).toThrow();
  const missing: Record<string, unknown> = validPlan();
  delete missing.advice;
  expect(() => validatePlan(missing)).toThrow();
});

test('planner fails closed with 502 when the live provider is missing or invalid', async () => {
  const complaint = 'A custom complaint about a medium shirt that is not a preset.';
  await expect(
    planComplaint(complaint, {
      ...offline,
      live: true,
      loadProvider: async () => {
        throw new Error('missing provider');
      },
    }),
  ).rejects.toMatchObject({ status: 502, message: expect.stringContaining('Live planning is unavailable') });

  await expect(
    planComplaint(complaint, {
      ...offline,
      live: true,
      loadProvider: async () => async () => ({ plan: { ...validPlan(), extra: true }, model: 'model' }),
    }),
  ).rejects.toMatchObject({ status: 502 });

  await expect(
    planComplaint(complaint, {
      ...offline,
      live: true,
      loadProvider: async () => async () => ({ plan: null, model: 'model' }),
    }),
  ).rejects.toMatchObject({ status: 422, message: expect.stringContaining('did not identify') });
});

test('live mode requires configuration, direct loopback host and origin, and no proxy headers', async () => {
  const env = { CARTWITNESS_LIVE: '1', NEXUS_API_KEY: 'dummy' };
  const request = (headers: Record<string, string>, remoteAddress = '127.0.0.1') => ({
    headers,
    socket: { remoteAddress },
  });
  const direct = request({
    host: '127.0.0.1:4173',
    origin: 'http://127.0.0.1:4173',
  });

  expect(isLiveAllowed(direct, { env, requireOrigin: true })).toBe(true);
  expect(isLiveAllowed(direct, { env: { ...env, CARTWITNESS_LIVE: 'true' }, requireOrigin: true })).toBe(false);
  expect(isLiveAllowed(direct, { env: { ...env, NEXUS_API_KEY: '' }, requireOrigin: true })).toBe(false);
  expect(isLiveAllowed(request({ host: '127.0.0.1:4173' }), { env, requireOrigin: true })).toBe(false);
  expect(
    isLiveAllowed(
      request({ host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173', 'x-forwarded-for': '1.2.3.4' }),
      { env, requireOrigin: true },
    ),
  ).toBe(false);
  expect(
    isLiveAllowed(request({ host: 'shop.example:4173', origin: 'http://shop.example:4173' }), {
      env,
      requireOrigin: true,
    }),
  ).toBe(false);
  expect(
    isLiveAllowed(request({ host: '127.0.0.1:4173', origin: 'http://localhost:4173' }), {
      env,
      requireOrigin: true,
    }),
  ).toBe(false);
  expect(
    isLiveAllowed(
      request({ host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173' }, '192.0.2.10'),
      { env, requireOrigin: true },
    ),
  ).toBe(false);
});
