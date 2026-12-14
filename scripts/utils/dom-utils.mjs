/**
 * DOM Utilities
 * Helper functions for finding and manipulating DOM elements
 */

import { SELECTORS } from '../constants.mjs';

/**
 * Find journal content element with multiple fallback selectors
 * @param {HTMLElement} element - The root element to search within
 * @returns {HTMLElement|null}
 */
export function findJournalContent(element) {
  if (!element) return null;

  // Try multiple selectors for different journal sheet types
  return (
    element.querySelector('.sheet-main .tab-panel.active') ||
    element.querySelector('.sheet-main') ||
    element.querySelector('.journal-entry-pages') ||
    element.querySelector('.journal-entry-content') ||
    element.querySelector('.enhanced-journal .content > section') ||
    element.querySelector('.scrollable') ||
    element.querySelector('.journal-page-content')?.parentElement ||
    element.querySelector(SELECTORS.JOURNAL_CONTENT) ||
    element.querySelector(SELECTORS.JOURNAL_CONTENT_ALT) ||
    element
  );
}

/**
 * Find close button with multiple fallback selectors
 * @param {HTMLElement} header - The header element to search within
 * @returns {HTMLElement|null}
 */
export function findCloseButton(header) {
  return (
    header.querySelector(SELECTORS.CLOSE_BTN) ||
    header.querySelector(SELECTORS.CLOSE_BTN_ALT) ||
    header.querySelector('.header-control[aria-label*="Close"]')
  );
}

/**
 * Remove a popup's document-level listeners whenever the popup is removed, however it closes.
 * Popups close by an outside click, Escape or one of their own buttons; each path used to remove
 * only its own listener, so the others piled up on `document` and ran on every click and key.
 * @param {HTMLElement} el - The popup (closed via el.remove())
 * @param {Array<[string, Function, (boolean|object)?]>} listeners - [type, handler, options]
 */
export function releaseOnRemove(el, listeners) {
  if (!el || typeof el.remove !== 'function') return;
  const release = () => {
    for (const [type, handler, options] of listeners) document.removeEventListener(type, handler, options);
  };
  const originalRemove = el.remove.bind(el);
  el.remove = () => {
    release();
    originalRemove();
  };
}
