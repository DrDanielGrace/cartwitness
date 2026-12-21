import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

// Bold Commerce PR #167: first parent and merge, not mutable branch names.
export const revisions = {
  before: '3735f875a56f035de386988aa61983e7e918bb1d',
  after: '29bf488f141e7ec80a9f7b69dc226242e1aee771',
};
const repo = 'bold-commerce/adobe-commerce-bold-checkout-payment-booster';
const shared = {
  'LICENSE.md': 'f109cb93bbdb3d23870118cdb366c7eb8720783b8e176e3b38a165f2f44f449a',
  'action/express-pay/add-product-to-cart-action.js':
    '0f0c8872fbd484f93e0f4561758b628de52d21923a7489f9e23987b951acf727',
  'model/spi/callbacks/on-click-payment-order-callback.js':
    '2f944803f8fb8fc6d26fe4de97fa4d0c3c898eaedd73ae55d1dd77a6d0638e12',
};
const pins = {
  before: {
    'model/spi.js': 'f5d8f8c966a0546c65c12ce1e3b73d2cf40b17412e124f23f43739a4c38fa822',
    'express-pay-storefront.js': '3ad750687c975ff33967f4d9a871c27c42421d79e79f9e1b0a5eb58dd9793b91',
  },
  after: {
    'model/spi.js': 'cddbeb191a8266eb0c901cac0e16bd96690f6843a2cdf23090f0f31ea7143641',
    'express-pay-storefront.js': '974a64da87c1d476ed61923523595a0f2db045b51d9fdc27eed448a64de4642b',
  },
};

export async function sources(version, download = false) {
  const revision = revisions[version];
  const dir = new URL(`../node_modules/.cartwitness-bold-167/${revision}/`, import.meta.url);
  if (download) await mkdir(dir, { recursive: true });
  const modules = {};
  for (const [path, hash] of Object.entries({ ...shared, ...pins[version] })) {
    const file = new URL(basename(path), dir);
    const upstream = path === 'LICENSE.md' ? path : `view/frontend/web/js/${path}`;
    let bytes;
    if (download) {
      const response = await fetch(`https://raw.githubusercontent.com/${repo}/${revision}/${upstream}`, {
        redirect: 'error', signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) throw new Error(`GitHub returned ${response.status} for ${path}`);
      bytes = Buffer.from(await response.arrayBuffer());
    } else {
      bytes = await readFile(file);
    }
    if (createHash('sha256').update(bytes).digest('hex') !== hash) {
      throw new Error(`Source verification failed: ${revision}/${path}`);
    }
    if (download) await writeFile(file, bytes);
    if (path.endsWith('.js')) modules[basename(path)] = bytes;
  }
  return modules;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const version of Object.keys(revisions)) {
    await sources(version, true);
    console.log(`Verified ${repo}@${revisions[version]} (MIT)`);
  }
}
