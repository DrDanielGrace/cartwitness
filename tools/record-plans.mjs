import { generatePlans } from '../nexus-client.mjs';

// One opt-in provider call. Only fictional examples, never visitor input.
const complaints = [
  'I picked medium and tapped Add right away. My cart showed XS.',
  'I chose Clay A3 but got Clay A4.',
  'I chose large, waited for the size lookup, then added it.',
  'I switched to a large shirt on a slow connection. I tapped Add while it was loading and got extra small.',
];
const { plans, model, tokens } = await generatePlans(complaints);
const examples = complaints.map((complaint, i) => ({
  complaint, plan: plans[i], source: 'recorded', model,
}));
console.log(JSON.stringify({
  recordedAt: new Date().toISOString(),
  provider: 'Fireworks Nexus Auto',
  routing: 'fireworks',
  tokens,
  examples,
}, null, 2));
