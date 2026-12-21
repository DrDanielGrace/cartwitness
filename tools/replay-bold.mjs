import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from '@playwright/test';
import { compare } from '../dist/checker.js';
import { revisions, sources } from './bold-sources.mjs';

const product = 'product-details';
const mini = 'mini-cart';
// Predeclare controls and expected outcomes. None is passed to the modules.
const cases = [
  { mount: [product], click: product, before: 'match', after: 'match' },
  { mount: [mini], click: mini, before: 'unchanged', after: 'unchanged' },
  ...[false, true].flatMap(concurrent => [
    { concurrent, mount: [product, mini], click: product, before: 'match', after: 'match' },
    { concurrent, mount: [product, mini], click: mini, before: 'mismatch', after: 'unchanged' },
    { concurrent, mount: [mini, product], click: mini, before: 'unchanged', after: 'unchanged' },
    { concurrent, mount: [mini, product], click: product, before: 'missing-add', after: 'match' },
  ]),
];
const catalogue = { '101': 'Medium', '202': 'Extra small' };
const stock = new Map([['101', 'Medium'], ['202', 'Extra small']]);
const adapter = await readFile(new URL('./bold-page.js', import.meta.url));
const html = `<!doctype html><title>Local cart check</title><link rel="icon" href="data:,">
  <form id="product_addtocart_form" action="/cart/add">
    <input type="hidden" name="product" value="202">
    <div hidden id="express-pay-buttons-product-details">
      <button type="button">Product: <span>Extra small</span></button>
    </div>
  </form>
  <div hidden id="express-pay-buttons-mini-cart">
    <button type="button">In my cart: <span>Medium</span></button>
  </div>
  <script src="/adapter.js"></script>
  <script src="/add-product-to-cart-action.js"></script>
  <script src="/on-click-payment-order-callback.js"></script>
  <script src="/spi.js"></script>
  <script src="/express-pay-storefront.js"></script>`;

// A fresh loopback origin per interaction. The cart knows nothing about
// the revision, the button clicked, or which outcome the test expects.
async function exercise(browser, modules, scenario, width) {
  const cart = ['101'];
  const posts = [];
  const errors = [];
  const scripts = { ...modules, 'adapter.js': adapter };
  const server = createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/') {
        res.setHeader('Content-Type', 'text/html');
        res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; connect-src 'self'; img-src data:; form-action 'none'");
        return res.end(html);
      }
      if (req.method === 'GET' && Object.hasOwn(scripts, req.url.slice(1))) {
        res.setHeader('Content-Type', 'text/javascript');
        return res.end(scripts[req.url.slice(1)]);
      }
      assert.equal(req.url, '/cart/add');
      assert.equal(req.method, 'POST');
      const form = await new Response(req, { headers: { 'Content-Type': req.headers['content-type'] } }).formData();
      const id = form.get('product');
      assert.equal(form.get('source'), 'expresspay');
      assert.ok(stock.has(id), 'Unknown product');
      posts.push(id);
      cart.push(id);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ variantId: id, size: stock.get(id) }));
    } catch (error) {
      errors.push(error.message);
      res.writeHead(400).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const context = await browser.newContext({ viewport: { width, height: 844 }, serviceWorkers: 'block' });
  try {
    await context.route('**/*', route => {
      if (new URL(route.request().url()).origin === origin) return route.continue();
      errors.push('Off-origin request');
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
    const requests = [];
    page.on('request', request => {
      if (request.method() === 'POST') requests.push(request);
    });
    await page.goto(origin);
    const concurrent = scenario.concurrent ?? false;
    await page.evaluate(config => window.mount(config), { sources: scenario.mount, concurrent });
    const button = page.locator(`#express-pay-buttons-${scenario.click} button`);
    const choice = await button.locator('span').innerText();
    assert.equal(choice, scenario.click === mini ? 'Medium' : 'Extra small');
    await button.click();
    const { routedTo, payload } = await page.evaluate(() => window.completedSource());
    assert.deepEqual(payload, { containerId: `express-pay-buttons-${scenario.click}` });
    assert.deepEqual(errors, []);
    assert.equal(requests.length, posts.length);
    assert.ok(posts.length <= 1);
    const row = { width, mount: scenario.mount, concurrent, clicked: scenario.click, choice,
      simulatedPayload: payload, routedTo, posts, cart };
    if (posts.length === 0) {
      // Absence alone is not success: require completion of the intended
      // mini-cart callback and verify the original line is still the only one.
      assert.equal(routedTo, mini);
      assert.deepEqual(cart, ['101']);
      if (scenario.click === product) return { ...row, outcome: 'missing-add' };
      assert.equal(catalogue[cart[0]], choice);
      return { ...row, outcome: 'unchanged' };
    }
    const [request] = requests;
    assert.equal(request.url(), `${origin}/cart/add`);
    const body = await new Response(request.postDataBuffer(), {
      headers: { 'Content-Type': request.headers()['content-type'] },
    }).formData();
    assert.deepEqual(body.getAll('product'), posts);
    const response = await request.response();
    assert.equal(response?.status(), 200);
    const receipt = await response.json();
    const report = compare({
      visibleSelectedSize: choice, catalogue,
      observedOutgoingVariantId: body.get('product'), returnedCartItem: receipt,
    });
    assert.equal(routedTo, product);
    assert.deepEqual(cart, ['101', '202']);
    assert.equal(receipt.variantId, posts[0]);
    assert.equal(receipt.size, catalogue[receipt.variantId]);
    return { ...row, form: Object.fromEntries(body), httpStatus: response.status(),
      receipt, report, outcome: report.overall };
  } finally {
    await context.close();
    server.close();
    server.closeAllConnections();
  }
}

const modules = { before: await sources('before'), after: await sources('after') };
const browser = await chromium.launch({ headless: true });
const runs = [];
try {
  for (const width of [1440, 390]) {
    for (const scenario of cases) {
      for (const version of Object.keys(revisions)) {
        const row = await exercise(browser, modules[version], scenario, width);
        runs.push({ version, ...row });
      }
    }
  }
  const sha = data => createHash('sha256').update(data).digest('hex');
  const checker = await readFile(new URL('../dist/checker.js', import.meta.url));
  console.log(JSON.stringify({
    recordedAt: new Date().toISOString(), chromium: browser.version(), revisions,
    checkerSha256: sha(checker), adapterSha256: sha(adapter),
    runnerSha256: sha(await readFile(new URL(import.meta.url))),
    pinsSha256: sha(await readFile(new URL('./bold-sources.mjs', import.meta.url))),
    htmlSha256: sha(html),
    upstreamSha256: Object.fromEntries(Object.entries(modules).map(([version, files]) =>
      [version, Object.fromEntries(Object.entries(files).map(([name, data]) => [name, sha(data)]))])),
    catalogue, runs,
  }, null, 2));
  for (const row of runs) {
    const scenario = cases.find(item => item.click === row.clicked &&
      Boolean(item.concurrent) === row.concurrent && item.mount.join() === row.mount.join());
    assert.equal(row.outcome, scenario[row.version], JSON.stringify(row));
  }
} finally {
  await browser.close();
}
