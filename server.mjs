import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getExamples, isLiveAllowed, planComplaint, PlannerError } from './planner.mjs';

const HOST = '127.0.0.1';
const PORT = 4173;
const ROOT = path.dirname(fileURLToPath(import.meta.url));

const VARIANTS = { XS: 'variant-xs', M: 'variant-m', L: 'variant-l' };
const ITEMS = {
  'variant-xs': { size: 'XS', variantId: 'variant-xs' },
  'variant-m': { size: 'M', variantId: 'variant-m' },
  'variant-l': { size: 'L', variantId: 'variant-l' },
};
const BY_VARIANT = { 'variant-xs': 'XS', 'variant-m': 'M', 'variant-l': 'L' };

const PRINTS_ITEMS = {
  710: { sku: 710, colour: 'Ink', format: 'A4' },
  720: { sku: 720, colour: 'Ink', format: 'A3' },
  810: { sku: 810, colour: 'Clay', format: 'A4' },
};

const STATIC = new Map([
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
  ['/favicon-32.png', ['favicon-32.png', 'image/png']],
  ['/apple-touch-icon.png', ['apple-touch-icon.png', 'image/png']],
  ['/cartwitness-share.png', ['cartwitness-share.png', 'image/png']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['dist/app.js', 'text/javascript; charset=utf-8']],
  ['/console.js', ['dist/console.js', 'text/javascript; charset=utf-8']],
  ['/checker.js', ['dist/checker.js', 'text/javascript; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/console.html', ['console.html', 'text/html; charset=utf-8']],
  ['/prints.css', ['prints.css', 'text/css; charset=utf-8']],
  ['/prints.js', ['dist/prints.js', 'text/javascript; charset=utf-8']],
  ['/prints.html', ['prints.html', 'text/html; charset=utf-8']],
  ['/check.html', ['check.html', 'text/html; charset=utf-8']],
  ['/check.js', ['dist/check.js', 'text/javascript; charset=utf-8']],
  ['/check.css', ['check.css', 'text/css; charset=utf-8']],
  ['/investigate.html', ['investigate.html', 'text/html; charset=utf-8']],
  ['/investigate.css', ['investigate.css', 'text/css; charset=utf-8']],
  ['/investigate.js', ['dist/investigate.js', 'text/javascript; charset=utf-8']],
  ['/case-runner.js', ['dist/case-runner.js', 'text/javascript; charset=utf-8']],
  ['/case-export.js', ['dist/case-export.js', 'text/javascript; charset=utf-8']],
]);

const SECURITY_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
};

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendFile(res, file, contentType) {
  fs.readFile(path.join(ROOT, file), (error, data) => {
    if (error) {
      sendJson(res, 500, { error: 'asset unavailable' });
      return;
    }
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'content-type': contentType,
      'content-length': data.length,
    });
    res.end(data);
  });
}

function readJsonBody(req, res, onBody) {
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  req.on('data', (chunk) => {
    size += chunk.length;
    if (size > 16 * 1024) {
      tooLarge = true;
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (tooLarge) {
      sendJson(res, 413, { error: 'payload too large' });
      return;
    }
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch {
      sendJson(res, 400, { error: 'invalid json' });
      return;
    }
    onBody(body);
  });
  req.on('error', () => {
    sendJson(res, 400, { error: 'bad request' });
  });
}

const server = http.createServer((req, res) => {
  const method = req.method ?? 'GET';
  let url;
  try {
    url = new URL(req.url ?? '/', `http://${HOST}:${PORT}`);
  } catch {
    sendJson(res, 400, { error: 'bad request' });
    return;
  }

  const readPage = method === 'GET' || method === 'HEAD';
  if (readPage && url.pathname === '/') {
    const file = url.searchParams.has('mode') ? 'index.html' : 'console.html';
    sendFile(res, file, 'text/html; charset=utf-8');
    return;
  }

  if (readPage && url.pathname === '/prints') {
    sendFile(res, 'prints.html', 'text/html; charset=utf-8');
    return;
  }

  if (readPage && STATIC.has(url.pathname)) {
    const [file, contentType] = STATIC.get(url.pathname);
    sendFile(res, file, contentType);
    return;
  }

  if (method === 'GET' && url.pathname === '/api/examples') {
    getExamples({ live: isLiveAllowed(req) }).then(
      (body) => sendJson(res, 200, body),
      () => sendJson(res, 500, { error: 'examples unavailable' }),
    );
    return;
  }

  if (method === 'POST' && url.pathname === '/api/plan') {
    readJsonBody(req, res, (body) => {
      planComplaint(body && typeof body === 'object' ? body.complaint : undefined, {
        live: isLiveAllowed(req, { requireOrigin: true }),
      }).then(
        (result) => sendJson(res, 200, result),
        (error) => {
          if (error instanceof PlannerError && Number.isInteger(error.status)) {
            sendJson(res, error.status, { error: error.message });
            return;
          }
          sendJson(res, 500, { error: 'planner unavailable' });
        },
      );
    });
    return;
  }

  if (method === 'GET' && url.pathname === '/api/catalogue') {
    sendJson(res, 200, { variants: VARIANTS, byVariant: BY_VARIANT });
    return;
  }

  if (method === 'GET' && url.pathname.startsWith('/api/variants/')) {
    let size = '';
    try {
      size = decodeURIComponent(url.pathname.slice('/api/variants/'.length));
    } catch {
      sendJson(res, 400, { error: 'bad size' });
      return;
    }
    if (!Object.hasOwn(VARIANTS, size)) {
      sendJson(res, 404, { error: 'unknown size' });
      return;
    }
    sendJson(res, 200, { variantId: VARIANTS[size] });
    return;
  }

  if (method === 'POST' && url.pathname === '/api/cart') {
    readJsonBody(req, res, (body) => {
      const variantId =
        body && typeof body === 'object' && typeof body.variantId === 'string' ? body.variantId : '';
      const item = Object.hasOwn(ITEMS, variantId) ? ITEMS[variantId] : null;
      sendJson(res, 200, { items: item ? [item] : [] });
    });
    return;
  }

  if (method === 'POST' && url.pathname === '/api/prints/bag') {
    readJsonBody(req, res, (body) => {
      const sku =
        body && typeof body === 'object' && typeof body.sku === 'number' && Number.isInteger(body.sku)
          ? body.sku
          : null;
      if (sku === null) {
        sendJson(res, 400, { error: 'invalid sku' });
        return;
      }
      const line = Object.hasOwn(PRINTS_ITEMS, sku) ? PRINTS_ITEMS[sku] : null;
      if (!line) {
        sendJson(res, 404, { error: 'unknown sku' });
        return;
      }
      sendJson(res, 200, { line });
    });
    return;
  }

  if (url.pathname === '/favicon.ico') {
    res.writeHead(204, SECURITY_HEADERS);
    res.end();
    return;
  }

  sendJson(res, 404, { error: 'not found' });
});

server.listen(PORT, HOST, () => {
  console.log(`CartWitness console: http://${HOST}:${PORT}`);
  console.log(`Fixture shops: http://${HOST}:${PORT}/?mode=bug and /?mode=fixed`);
  console.log(`Print shop: http://${HOST}:${PORT}/prints?mode=bug and /prints?mode=fixed`);
});
