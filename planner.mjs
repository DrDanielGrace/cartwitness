import { readFile } from 'node:fs/promises';

const EXAMPLES_FILE = new URL('./nexus-examples.json', import.meta.url);
const COMPLAINT_LIMIT = 320;
const PLAN_TEXT_LIMIT = 280;
const MODEL_TEXT_LIMIT = 120;

const SHIRT_CHOICES = new Set(['M', 'L']);
const PRINT_CHOICES = new Set(['Clay A3', 'Clay A4', 'Ink A3', 'Ink A4']);
const SHOPS = new Set(['shirt', 'print']);
const TIMINGS = new Set(['pending', 'settled']);
const PLAN_KEYS = ['shop', 'choice', 'timing', 'hypothesis', 'advice'];

const ACTIONABLE_SUPPORT =
  'Describe one supported choice: medium or large shirt, or Ink/Clay with A3/A4. For a shirt, say whether you tapped right away or waited for the size lookup.';
const PRIVACY_ERROR =
  'Remove links, contact details, passwords, tokens, payment numbers and other private details; describe only the product choice and timing.';

export class PlannerError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'PlannerError';
    this.status = status;
  }
}

function planFor(shop, choice, timing) {
  if (shop === 'shirt') {
    const pending = timing === 'pending';
    return {
      shop,
      choice,
      timing,
      hypothesis: pending
        ? `If Add is clicked before the ${choice} size lookup finishes, the cart may receive the previous size.`
        : `After the ${choice} size lookup settles, the add action should send ${choice}.`,
      advice: `Run the shirt browser check with choice ${choice} and timing ${timing}, then compare the request and cart receipt.`,
    };
  }
  return {
    shop,
    choice,
    timing,
    hypothesis: `The browser check should show whether the print shop preserves ${choice} or substitutes another print.`,
    advice: `Run the print browser check with choice ${choice}, then compare the outgoing SKU and returned cart line.`,
  };
}

function localExamples() {
  return [
    {
      complaint: 'I picked medium and tapped Add right away. My cart showed XS.',
      plan: planFor('shirt', 'M', 'pending'),
      source: 'local',
    },
    {
      complaint: 'I chose Clay A3 but got Clay A4.',
      plan: planFor('print', 'Clay A3', 'settled'),
      source: 'local',
    },
    {
      complaint: 'I chose large, waited for the size lookup, then added it.',
      plan: planFor('shirt', 'L', 'settled'),
      source: 'local',
    },
  ];
}

function validText(value, limit) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  if (!normalized || normalized.length > limit || /[\x00-\x1f\x7f]/.test(normalized)) return null;
  return normalized;
}

export function validatePlan(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('plan must be an object');
  }
  const keys = Object.keys(value);
  if (keys.length !== PLAN_KEYS.length || keys.some((key) => !PLAN_KEYS.includes(key))) {
    throw new TypeError('plan must contain exactly shop, choice, timing, hypothesis and advice');
  }
  if (!SHOPS.has(value.shop)) throw new TypeError('plan shop is unsupported');
  if (!TIMINGS.has(value.timing)) throw new TypeError('plan timing is unsupported');
  const choiceIsShirt = SHIRT_CHOICES.has(value.choice);
  const choiceIsPrint = PRINT_CHOICES.has(value.choice);
  if (!choiceIsShirt && !choiceIsPrint) throw new TypeError('plan choice is unsupported');
  if (value.shop === 'shirt' && !choiceIsShirt) throw new TypeError('shirt plans require M or L');
  if (value.shop === 'print' && !choiceIsPrint) {
    throw new TypeError('print plans require Ink or Clay with A3 or A4');
  }
  if (value.shop === 'print' && value.timing !== 'settled') {
    throw new TypeError('print plans must use settled timing');
  }
  const hypothesis = validText(value.hypothesis, PLAN_TEXT_LIMIT);
  const advice = validText(value.advice, PLAN_TEXT_LIMIT);
  if (!hypothesis || !advice) throw new TypeError('plan hypothesis and advice must be short text');
  return {
    shop: value.shop,
    choice: value.choice,
    timing: value.timing,
    hypothesis,
    advice,
  };
}

function validModel(value) {
  if (value === undefined) return undefined;
  const model = validText(value, MODEL_TEXT_LIMIT);
  if (!model) throw new TypeError('model must be short text');
  return model;
}

function looksPrivate(text) {
  const lower = text.toLowerCase();
  if (/https?:\/\//i.test(text)) return true;
  if (/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/.test(text)) return true;
  if (/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/.test(text)) return true;
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) return true;
  if (/\b(?:sk|pk)_(?:live|test)_[A-Za-z0-9]+\b/.test(text)) return true;
  if (/\b(?:sk|pk)-[A-Za-z0-9_-]{12,}\b/.test(text)) return true;
  if (/\b(?:ghp|gho|ghu|ghs|ghr|xox[baprs]|xapp)-[A-Za-z0-9-]{10,}\b/.test(text)) return true;
  if (/\bgithub_pat_[A-Za-z0-9_]{20,}\b/.test(text)) return true;
  if (/\bAKIA[0-9A-Z]{16}\b/.test(text)) return true;
  if (/\bAIza[0-9A-Za-z_-]{35}\b/.test(text)) return true;
  if (/\b[A-Za-z0-9_-]{40,}\b/.test(text)) return true;
  if (/\b\d(?:[\s-]?\d){12,18}\b/.test(text)) return true;
  if (/\b\+?\d(?:[\s().-]?\d){8,}\b/.test(text)) return true;
  return [
    'password',
    'passwd',
    'api key',
    'apikey',
    'access token',
    'auth token',
    'secret',
    'bearer ',
    'authorization',
    'cookie',
    'session id',
    'credential',
    'private key',
    'credit card',
    'debit card',
    'cvv',
    'social security',
    'passport number',
    'driver license',
    "driver's license",
  ].some((term) => lower.includes(term));
}

function normalizeComplaint(value) {
  if (typeof value !== 'string') {
    throw new PlannerError(422, 'Send the complaint as plain text, not structured data.');
  }
  if (value.length > COMPLAINT_LIMIT) {
    throw new PlannerError(422, `Keep the complaint under ${COMPLAINT_LIMIT} characters and remove extra details.`);
  }
  const complaint = value.trim();
  if (!complaint) {
    throw new PlannerError(422, `Describe the shopping problem. ${ACTIONABLE_SUPPORT}`);
  }
  if (looksPrivate(complaint)) throw new PlannerError(422, PRIVACY_ERROR);
  return complaint;
}

function choiceRegion(text) {
  const contrast = text.search(/\b(?:but|however|yet|instead|got|received|showed|came\s+as)\b/i);
  return contrast === -1 ? text : text.slice(0, contrast);
}

function standaloneSize(text, letter) {
  return new RegExp(`(?:^|[\\s(])["']?${letter}["']?(?=$|[\\s).,!?])`, 'i').test(text);
}

function extractShirtChoice(text) {
  const region = choiceRegion(text);
  const medium = /\bmedium\b/i.test(region) || standaloneSize(region, 'm');
  const large = /\blarge\b/i.test(region) || standaloneSize(region, 'l');
  if (medium && large) {
    throw new PlannerError(422, `Medium and large are both mentioned before the outcome. ${ACTIONABLE_SUPPORT}`);
  }
  if (!medium && !large) return null;
  return medium ? 'M' : 'L';
}

function printCombinations(text) {
  const expression =
    /\b(clay|ink)\b(?:(?:\s+in)?\s+|\s*[-,]\s*)\b(a3|a4)\b|\b(a3|a4)\b(?:(?:\s+in)?\s+|\s*[-,]\s*)\b(clay|ink)\b/gi;
  const combinations = [];
  for (const match of text.matchAll(expression)) {
    const colour = (match[1] ?? match[4]).toLowerCase();
    const format = (match[2] ?? match[3]).toUpperCase();
    combinations.push({ choice: `${colour === 'clay' ? 'Clay' : 'Ink'} ${format}` });
  }
  return combinations;
}

function extractPrintChoice(text) {
  const region = choiceRegion(text);
  const combinations = printCombinations(region);
  if (combinations.length > 1) {
    throw new PlannerError(422, `More than one print combination is mentioned before the outcome. ${ACTIONABLE_SUPPORT}`);
  }
  if (combinations.length === 1) return combinations[0].choice;
  const colourCount = ['clay', 'ink'].filter((colour) => new RegExp(`\\b${colour}\\b`, 'i').test(region)).length;
  const formatCount = ['a3', 'a4'].filter((format) => new RegExp(`\\b${format}\\b`, 'i').test(region)).length;
  if (colourCount || formatCount) {
    throw new PlannerError(422, `Name exactly one print combination, such as Clay A3 or Ink A4. ${ACTIONABLE_SUPPORT}`);
  }
  return null;
}

function shirtTiming(text) {
  const pending = [
    /\bright away\b/i,
    /\bstraight away\b/i,
    /\bimmediately\b/i,
    /\bat once\b/i,
    /\bas soon as\b/i,
    /\bwithout waiting\b/i,
    /\bdidn['’]t wait\b/i,
    /\bdid not wait\b/i,
    /\bbefore (?:the )?(?:(?:size )?lookup|it) (?:had )?(?:finished|settled|loaded|completed)\b/i,
    /\b(?:while|during)\b.{0,30}\b(?:(?:size )?lookup|it)\b.{0,20}\b(?:delayed|pending|loading|updating)\b/i,
    /\b(?:clicked|tapped|added)\b.{0,40}\bwhile\b.{0,30}\b(?:delayed|pending|loading|updating)\b/i,
    /\b(?:clicked|tapped|added)\b.{0,30}\b(?:early|quickly|fast)\b/i,
  ].some((pattern) => pattern.test(text));
  const settled = [
    /\bwaited\b/i,
    /\bafter (?:the )?(?:size )?lookup\b/i,
    /\bonce (?:the )?(?:size )?lookup\b/i,
    /\bwhen (?:the )?(?:size )?lookup\b/i,
    /\bafter it (?:finished|settled|loaded|completed)\b/i,
    /\bonce it (?:finished|settled|loaded|completed)\b/i,
    /\bwhen it (?:finished|settled|loaded|completed)\b/i,
    /\bgave it time\b/i,
    /\blet it (?:finish|settle|load)\b/i,
    /\bafter (?:a )?delay\b/i,
    /\b(?:delayed|paused|waited) before (?:tapping|clicking|adding)\b/i,
    /\bdelayed (?:tapping|clicking|adding)\b/i,
  ].some((pattern) => pattern.test(text));
  if (pending && settled) {
    throw new PlannerError(422, `The timing is ambiguous. Say either that you tapped right away or that you waited for the size lookup.`);
  }
  if (!pending && !settled) {
    throw new PlannerError(422, `Say whether you tapped right away or waited for the size lookup.`);
  }
  return pending ? 'pending' : 'settled';
}

function ruleBasedPlan(complaint) {
  const shirtChoice = extractShirtChoice(complaint);
  const printChoice = extractPrintChoice(complaint);
  if (shirtChoice && printChoice) {
    throw new PlannerError(422, `The complaint mentions both shirt and print choices. ${ACTIONABLE_SUPPORT}`);
  }
  if (shirtChoice) return planFor('shirt', shirtChoice, shirtTiming(complaint));
  if (printChoice) return planFor('print', printChoice, 'settled');
  throw new PlannerError(422, `This complaint does not identify one supported unambiguous browser check. ${ACTIONABLE_SUPPORT}`);
}

function validRecordedExample(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.source !== 'recorded') return null;
  const complaint = validText(value.complaint, COMPLAINT_LIMIT);
  if (!complaint || looksPrivate(complaint)) return null;
  try {
    const example = {
      complaint,
      plan: validatePlan(value.plan),
      source: 'recorded',
    };
    const model = validModel(value.model);
    if (model !== undefined) example.model = model;
    return example;
  } catch {
    return null;
  }
}

async function recordedExamples() {
  let raw;
  try {
    raw = await readFile(EXAMPLES_FILE, 'utf8');
  } catch {
    return [];
  }
  if (!raw.trim()) return [];
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.examples)) return [];
  const seen = new Set();
  const examples = [];
  for (const value of data.examples) {
    const example = validRecordedExample(value);
    if (example && !seen.has(example.complaint)) {
      seen.add(example.complaint);
      examples.push(example);
    }
  }
  return examples;
}

export async function getExamples({ live = false, readRecorded = recordedExamples } = {}) {
  const recorded = await readRecorded();
  if (!recorded.length) return { examples: localExamples(), live: live === true };
  const recordedComplaints = new Set(recorded.map((example) => example.complaint));
  const supplemental = localExamples().filter((example) => !recordedComplaints.has(example.complaint));
  return { examples: [...recorded, ...supplemental], live: live === true };
}

async function defaultProviderLoader() {
  const module = await import('./nexus-client.mjs');
  if (typeof module.generatePlan !== 'function') throw new TypeError('generatePlan export missing');
  return module.generatePlan;
}

function validLiveResponse(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('provider response must be an object');
  const keys = Object.keys(value);
  if (keys.length !== 2 || !Object.hasOwn(value, 'plan') || !Object.hasOwn(value, 'model')) {
    throw new TypeError('provider response must contain exactly plan and model');
  }
  return { plan: value.plan === null ? null : validatePlan(value.plan), model: validModel(value.model) };
}

export async function planComplaint(
  value,
  { live = false, loadProvider = defaultProviderLoader, readRecorded = recordedExamples } = {},
) {
  const complaint = normalizeComplaint(value);
  const recorded = await readRecorded();
  const recording = recorded.find((example) => example.complaint === complaint);
  if (recording) {
    const response = { plan: recording.plan, source: 'recorded' };
    if (recording.model !== undefined) response.model = recording.model;
    return response;
  }

  const localPreset = localExamples().find((example) => example.complaint === complaint);
  if (localPreset) return { plan: localPreset.plan, source: 'local' };

  if (live === true) {
    let response;
    try {
      const generatePlan = await loadProvider();
      if (typeof generatePlan !== 'function') throw new TypeError('generatePlan is not a function');
      response = validLiveResponse(await generatePlan(complaint));
    } catch {
      throw new PlannerError(502, 'Live planning is unavailable. Turn off live mode or use a supported local complaint.');
    }
    if (response.plan === null) {
      throw new PlannerError(422, `The live planner did not identify a supported unambiguous check. ${ACTIONABLE_SUPPORT}`);
    }
    return { plan: response.plan, source: 'live', model: response.model };
  }

  return { plan: ruleBasedPlan(complaint), source: 'local' };
}

const PROXY_HEADERS = new Set([
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-forwarded-port',
  'x-real-ip',
  'x-client-ip',
  'x-original-host',
  'x-original-url',
  'x-rewrite-url',
  'via',
  'cf-connecting-ip',
  'true-client-ip',
  'fastly-client-ip',
  'x-vercel-forwarded-for',
]);

function loopbackAddress(address) {
  if (typeof address !== 'string') return false;
  const normalized = address.toLowerCase();
  return normalized === '::1' || normalized.startsWith('127.') || normalized.startsWith('::ffff:127.');
}

function parseLoopbackHost(host) {
  if (typeof host !== 'string' || !host || host.length > 100 || /[\s/@\\]/.test(host)) return null;
  try {
    const url = new URL(`http://${host}`);
    const hostname = url.hostname.toLowerCase();
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(hostname)) return null;
    if (!url.port) return null;
    return url;
  } catch {
    return null;
  }
}

function validLoopbackOrigin(origin, hostUrl, required) {
  if (origin === undefined) return !required;
  if (typeof origin !== 'string' || origin.length > 120 || /[\s]/.test(origin) || origin === 'null') return false;
  try {
    const url = new URL(origin);
    return url.protocol === 'http:' && url.host === hostUrl.host && url.origin === origin;
  } catch {
    return false;
  }
}

export function isLiveAllowed(req, { env = process.env, requireOrigin = false } = {}) {
  if (env.CARTWITNESS_LIVE !== '1') return false;
  if (typeof env.NEXUS_API_KEY !== 'string' || !env.NEXUS_API_KEY.trim()) return false;
  const headers = req?.headers ?? {};
  if (Object.keys(headers).some((name) => PROXY_HEADERS.has(name.toLowerCase()))) return false;
  if (!loopbackAddress(req?.socket?.remoteAddress)) return false;
  const hostUrl = parseLoopbackHost(headers.host);
  if (!hostUrl) return false;
  return validLoopbackOrigin(headers.origin, hostUrl, requireOrigin);
}
