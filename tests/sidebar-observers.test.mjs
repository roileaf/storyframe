import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.HTMLElement = class {};
let created = 0;
globalThis.MutationObserver = class {
  constructor() {
    created++;
  }
  observe() {}
  disconnect() {}
};

const { setupJournalContentObserver } = await import(
  '../scripts/applications/gm-sidebar/managers/journal-handlers.mjs'
);

const journalElement = (pages) =>
  Object.assign(new HTMLElement(), {
    classList: { contains: () => true },
    querySelector: (selector) => (selector === '.journal-entry-pages' ? pages : null),
    querySelectorAll: () => [],
  });

test('sidebar re-renders keep the journal content observer while the journal is the same', () => {
  const pages = { querySelectorAll: () => [] };
  const sidebar = { parentInterface: { element: journalElement(pages) } };

  setupJournalContentObserver(sidebar);
  setupJournalContentObserver(sidebar);
  setupJournalContentObserver(sidebar);
  assert.equal(created, 1);

  sidebar.parentInterface = { element: journalElement({ querySelectorAll: () => [] }) };
  setupJournalContentObserver(sidebar);
  assert.equal(created, 2);
});
