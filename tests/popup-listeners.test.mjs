import assert from 'node:assert/strict';
import test from 'node:test';

const listeners = new Map();
globalThis.document = {
  addEventListener: (type, fn) => listeners.set(`${type}`, (listeners.get(type) ?? new Set()).add(fn)),
  removeEventListener: (type, fn) => listeners.get(type)?.delete(fn),
};

const { releaseOnRemove } = await import('../scripts/utils/dom-utils.mjs');

test('removing a popup drops every document listener it registered', () => {
  let removed = 0;
  const popup = { remove: () => removed++ };
  const onClick = () => {};
  const onKey = () => {};
  document.addEventListener('click', onClick);
  document.addEventListener('keydown', onKey);

  releaseOnRemove(popup, [['click', onClick], ['keydown', onKey]]);
  // Closed by a button inside it: neither the click nor the Escape path ran.
  popup.remove();

  assert.equal(removed, 1);
  assert.equal(listeners.get('click').size, 0);
  assert.equal(listeners.get('keydown').size, 0);
});
