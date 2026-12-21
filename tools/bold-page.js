// Browser-only test adapter. No revision flag, expected results, or payment SDK.
const modules = new Map();
const callbacks = [];
const rendered = new Map();
const moduleRoot = 'Bold_CheckoutPaymentBooster/js/';
const nameOf = path => path.split('/').pop().replace(/\.js$/, '');

// Only the upstream callbacks decide whether to submit the product form.
// Retain the inner Promise: the SDK-facing wrapper doesn't await it.
window.define = (dependencies, factory) => {
  const name = nameOf(document.currentScript.src);
  const args = dependencies.map(path => {
    if (path === 'jquery') return () => ({ validation: () => true });
    if (path === 'uiComponent') return { extend: definition => definition };
    if (path === 'underscore') return { each: (values, fn) => values.forEach(fn) };
    if (path === moduleRoot + 'model/fastlane') return { getFastlaneInstance: async () => null };
    if (path.startsWith(moduleRoot) && modules.has(nameOf(path))) return modules.get(nameOf(path));
    return undefined; // No unrelated Magento actions or payment callbacks.
  });
  const impl = factory(...args);
  if (name === 'on-click-payment-order-callback') {
    modules.set(name, source => {
      const done = impl(source);
      callbacks.push({ source, done });
      return done;
    });
  } else {
    modules.set(name, impl);
  }
};

window.checkoutConfig = { bold: { countries: [] }, quoteData: { entity_id: 'local-cart' } };
window.require = Object.assign((names, ready) => {
  if (names.length !== 1 || names[0] !== 'bold_payments_sdk') throw Error('Unexpected module');
  ready();
}, { config() {} });

window.bold = {
  Payments: class {
    paymentGateways = [];
    initialize = Promise.resolve();
    constructor({ callbacks }) {
      this.click = callbacks.onClickPaymentOrder;
    }
    renderWalletPayments(containerId) {
      const button = document.querySelector(`#${containerId} button`);
      button.onclick = () => {
        // Synthetic SDK contract, not a captured payment payload.
        window.payload = { containerId: button.parentElement.id };
        window.completed = this.click('local', window.payload);
      };
      rendered.get(containerId)();
    }
  },
};

window.mount = async ({ sources, concurrent }) => {
  const start = source => {
    const containerId = `express-pay-buttons-${source}`;
    document.getElementById(containerId).hidden = false;
    const component = Object.create(modules.get('express-pay-storefront'));
    Object.assign(component, { pageSource: source, containerId, _super() {} });
    // initialize() starts rendering but does not await it.
    const ready = new Promise(resolve => rendered.set(containerId, resolve));
    return Promise.all([component.initialize(), ready]);
  };
  const done = (async () => {
    if (concurrent) return Promise.all(sources.map(start));
    for (const source of sources) await start(source);
  })();
  let timeout;
  try {
    await Promise.race([done, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(Error('Button did not render')), 4000);
    })]);
  } finally {
    clearTimeout(timeout);
  }
};

window.completedSource = async () => {
  if (!window.completed) throw Error('No SDK click');
  await window.completed;
  if (callbacks.length !== 1) throw Error(`Expected one upstream callback, got ${callbacks.length}`);
  await callbacks[0].done;
  return { routedTo: callbacks[0].source, payload: window.payload };
};
