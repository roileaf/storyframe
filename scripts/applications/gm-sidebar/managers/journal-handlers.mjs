/**
 * Journal Integration Handler for GM Sidebar
 * Handles journal check extraction, highlighting, and content monitoring
 */

import { extractParentElement } from '../../../utils/element-utils.mjs';
import { findJournalContent } from '../../../utils/dom-utils.mjs';
import * as SystemAdapter from '../../../system-adapter.mjs';
import {
  isStoryFrameCheckInsideNativeCheck,
  parseStoryFrameCheckElement,
} from '../../../check-enricher.mjs';

/**
 * Extract checks from parent journal content
 * Returns checks grouped by skill
 */
export function extractJournalChecks(sidebar) {
  if (!sidebar.parentInterface?.element) {
    return [];
  }

  const content = getJournalContent(sidebar);
  if (!content) {
    return [];
  }

  const checks = sidebar._parseChecksFromContent(content);
  const grouped = groupChecksBySkill(checks);
  return grouped;
}

/**
 * Extract checks from parent journal (ungrouped version for backward compat)
 */
export function extractJournalChecksFlat(sidebar) {
  const grouped = extractJournalChecks(sidebar);
  const flat = [];
  grouped.forEach((group) => flat.push(...group.checks));
  return flat;
}

/**
 * Get journal content element (helper)
 * Returns the container with all journal content for check parsing
 */
export function getJournalContent(sidebar) {
  if (!sidebar.parentInterface) return null;
  const element = extractParentElement(sidebar.parentInterface);
  if (!element || typeof element.querySelector !== 'function') return null;
  return findJournalContent(element);
}

/**
 * Group checks by skill (common logic)
 */
export function groupChecksBySkill(checks) {
  // Remove duplicates
  const unique = [];
  const seen = new Set();
  checks.forEach((check) => {
    const key = `${check.skillName}-${check.dc}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(check);
    }
  });

  // Group by skill type
  const grouped = {};
  unique.forEach((check) => {
    const skill = check.skillName;
    // Get full display name — saves and skills live in different lookup tables
    const isSave = check.checkType === 'save';
    let skillDisplay, skillSlug;
    if (isSave) {
      const saveData = SystemAdapter.getSaves()[skill.toLowerCase()];
      skillDisplay = saveData?.name || (skill.charAt(0).toUpperCase() + skill.slice(1));
      skillSlug = SystemAdapter.getSaveSlugFromName(skill) || skill.toLowerCase();
    } else {
      const skillData = SystemAdapter.getSkills()[skill.toLowerCase()];
      skillDisplay = skillData?.name || (skill.charAt(0).toUpperCase() + skill.slice(1));
      skillSlug = SystemAdapter.getSkillSlugFromName(skill) || skill.toLowerCase();
    }
    if (!grouped[skill]) {
      grouped[skill] = {
        skillName: skillDisplay,
        skillSlug: skillSlug,
        checks: [],
      };
    }
    grouped[skill].checks.push(check);
  });

  // Sort groups alphabetically by skill name (A-Z)
  return Object.values(grouped).sort((a, b) =>
    a.skillName.localeCompare(b.skillName)
  );
}

/**
 * Extract the normalised skill name (display name, lowercase) and DC string from an
 * inline-check element, supporting both PF2e and D&D 5e enricher formats.
 * Returns { skillName, dc } or null if the element can't be parsed.
 */
function _getCheckElementInfo(el) {
  // StoryFrame generated text check: span.sf-check[data-check]
  if (el.dataset.check) {
    const check = parseStoryFrameCheckElement(el);
    if (!check) return null;

    const entries = check.checkType === 'save'
      ? SystemAdapter.getSaves()
      : SystemAdapter.getSkills();
    const displayName = entries[check.skillName]?.name || check.skillName;
    return {
      skillName: displayName.toLowerCase(),
      dc: check.dc == null ? null : String(check.dc),
    };
  }

  // PF2e format: a.inline-check[data-pf2-check][data-pf2-dc]
  if (el.dataset.pf2Check) {
    return { skillName: el.dataset.pf2Check.toLowerCase(), dc: el.dataset.pf2Dc };
  }

  // PF2e action format: span[data-pf2-action]
  if (el.dataset.pf2Action) {
    // Map action → skill for highlighting
    const skills = SystemAdapter.getSkills();
    for (const [slug, skill] of Object.entries(skills)) {
      if (skill.actions?.some(a => a.slug === el.dataset.pf2Action)) {
        return { skillName: slug, dc: el.dataset.pf2Dc || null };
      }
    }
    // Unknown action — use action slug as skill name
    return { skillName: el.dataset.pf2Action, dc: el.dataset.pf2Dc || null };
  }

  // D&D 5e format: span.roll-link-group[data-type][data-skill/data-ability][data-dc]
  const isSave = el.dataset.type === 'save';
  const rawSlug = isSave
    ? el.dataset.ability
    : (el.dataset.skill || el.dataset.ability);
  const dc = el.dataset.dc;
  if (!rawSlug || !dc) return null;

  // Use the first slug for pipe-separated groups (e.g., "acr|ath")
  const firstSlug = rawSlug.split('|')[0].trim().toLowerCase();

  // Convert slug → display name so it matches what the sidebar buttons use as data-skill
  const entries = isSave ? SystemAdapter.getSaves() : SystemAdapter.getSkills();
  const entry = entries[firstSlug];
  const displayName = entry?.name || (firstSlug.charAt(0).toUpperCase() + firstSlug.slice(1));

  return { skillName: displayName.toLowerCase(), dc };
}

/**
 * Setup IntersectionObserver to highlight journal check buttons when checks are in view
 */
export function setupJournalCheckHighlighting(sidebar) {
  // The sidebar re-renders on every state change but the journal usually hasn't changed: keep the
  // observer and just re-apply the highlights to the freshly rendered buttons.
  if (sidebar._checkObserver && sidebar.parentInterface?.element) {
    const container = _findScrollContainer(extractParentElement(sidebar.parentInterface));
    if (container && container === sidebar._checkObserverRoot &&
        sidebar._checkObserverVersion === (sidebar._journalContentVersion ?? 0)) {
      sidebar._applyCheckHighlights?.();
      return;
    }
  }

  // Clean up existing observer and scroll listener
  if (sidebar._checkObserver) {
    sidebar._checkObserver.disconnect();
    sidebar._checkObserver = null;
  }
  if (sidebar._scrollCheckTimeout) {
    clearTimeout(sidebar._scrollCheckTimeout);
    sidebar._scrollCheckTimeout = null;
  }

  if (!sidebar.parentInterface?.element) return;

  // Get the journal's scrollable container
  const parentElement = extractParentElement(sidebar.parentInterface);

  // Find the scrollable content area (the part that actually scrolls)
  const scrollContainer = _findScrollContainer(parentElement);

  if (!scrollContainer) return;

  // Get all inline check elements — support PF2e checks, PF2e actions, and D&D 5e enrichers
  const pf2eElements = scrollContainer.querySelectorAll('a.inline-check[data-pf2-check][data-pf2-dc]');
  const pf2eActionElements = scrollContainer.querySelectorAll('span[data-pf2-action]');
  const dnd5eElements = scrollContainer.querySelectorAll(
    'span.roll-link-group[data-type="check"], span.roll-link-group[data-type="skill"], span.roll-link-group[data-type="save"]',
  );
  const storyFrameElements = [...scrollContainer.querySelectorAll('.sf-check[data-check]')]
    .filter((el) => !isStoryFrameCheckInsideNativeCheck(el));
  const checkElements = [...storyFrameElements, ...pf2eElements, ...pf2eActionElements, ...dnd5eElements];
  if (checkElements.length === 0) return;

  // Initialize visible checks Map on instance (persists across callbacks)
  sidebar._visibleChecksMap = new Map(); // skill -> Set of DCs

  // Helper to update button highlights
  const updateButtonHighlights = () => {
    if (!sidebar.element) return;

    // Store for popup highlighting
    sidebar._visibleChecks = new Map(sidebar._visibleChecksMap);

    // Update button highlight state for both skill and save buttons
    const buttons = sidebar.element.querySelectorAll('.journal-skill-btn, .journal-save-btn');
    buttons.forEach((btn) => {
      const checkName = (btn.dataset.skill || btn.dataset.save)?.toLowerCase();
      if (checkName && sidebar._visibleChecksMap.has(checkName)) {
        btn.classList.add('in-view');
      } else {
        btn.classList.remove('in-view');
      }
    });
  };

  // Create observer with a small buffer to reduce edge flickering
  sidebar._checkObserver = new IntersectionObserver(
    (entries) => {
      let changed = false;

      entries.forEach((entry) => {
        const info = _getCheckElementInfo(entry.target);
        if (!info) return;
        const { skillName: normalizedSkill, dc } = info;

        if (entry.isIntersecting) {
          // Add skill and DC to visible set
          if (!sidebar._visibleChecksMap.has(normalizedSkill)) {
            sidebar._visibleChecksMap.set(normalizedSkill, new Set());
          }
          if (!sidebar._visibleChecksMap.get(normalizedSkill).has(dc)) {
            sidebar._visibleChecksMap.get(normalizedSkill).add(dc);
            changed = true;
          }
        } else {
          // Remove DC from visible set
          if (sidebar._visibleChecksMap.has(normalizedSkill)) {
            sidebar._visibleChecksMap.get(normalizedSkill).delete(dc);
            if (sidebar._visibleChecksMap.get(normalizedSkill).size === 0) {
              sidebar._visibleChecksMap.delete(normalizedSkill);
            }
            changed = true;
          }
        }
      });

      // Update button highlights if anything changed
      if (changed) {
        updateButtonHighlights();
      }
    },
    {
      root: scrollContainer,
      // Small buffer to reduce flickering at viewport edges
      rootMargin: '10px 0px',
      threshold: [0, 0.1, 0.5, 1.0],
    }
  );

  // Observe all check elements
  checkElements.forEach((el) => sidebar._checkObserver.observe(el));
  sidebar._checkObserverRoot = scrollContainer;
  sidebar._checkObserverVersion = sidebar._journalContentVersion ?? 0;
  sidebar._applyCheckHighlights = updateButtonHighlights;

  // Force an initial highlight update after a short delay to ensure DOM is stable
  // This catches cases where the observer's initial callback fires before layout is complete
  sidebar._scrollCheckTimeout = setTimeout(() => {
    forceCheckVisibility(sidebar, scrollContainer, checkElements, updateButtonHighlights);
  }, 100);
}

/** The journal's scrolling content area; tries the selectors of the supported journal sheets. */
function _findScrollContainer(parentElement) {
  if (!parentElement?.querySelector) return null;
  return parentElement.querySelector('.journal-entry-pages') ||
    parentElement.querySelector('.journal-entry-content') ||
    parentElement.querySelector('.enhanced-journal .content > section') ||
    parentElement.querySelector('.scrollable') ||
    parentElement.querySelector('.journal-page-content')?.parentElement ||
    null;
}

/**
 * Force a manual visibility check as a fallback when IntersectionObserver might miss updates
 */
export function forceCheckVisibility(sidebar, scrollContainer, checkElements, updateCallback) {
  if (!scrollContainer || !checkElements || !sidebar._visibleChecksMap) return;

  const containerRect = scrollContainer.getBoundingClientRect();

  checkElements.forEach((el) => {
    const info = _getCheckElementInfo(el);
    if (!info) return;
    const { skillName: normalizedSkill, dc } = info;

    const elRect = el.getBoundingClientRect();

    // Check if element is visible within the scroll container (with small buffer)
    const isVisible = elRect.top < containerRect.bottom + 10 &&
      elRect.bottom > containerRect.top - 10 &&
      elRect.left < containerRect.right &&
      elRect.right > containerRect.left;

    if (isVisible) {
      if (!sidebar._visibleChecksMap.has(normalizedSkill)) {
        sidebar._visibleChecksMap.set(normalizedSkill, new Set());
      }
      sidebar._visibleChecksMap.get(normalizedSkill).add(dc);
    } else {
      if (sidebar._visibleChecksMap.has(normalizedSkill)) {
        sidebar._visibleChecksMap.get(normalizedSkill).delete(dc);
        if (sidebar._visibleChecksMap.get(normalizedSkill).size === 0) {
          sidebar._visibleChecksMap.delete(normalizedSkill);
        }
      }
    }
  });

  // Always call updateCallback on force check - this ensures buttons are updated
  // even if the IntersectionObserver already populated the map
  updateCallback();
}

/**
 * Setup MutationObserver to detect when journal page content changes
 * (page navigation, lazy loading, content editing) and update sidebar checks.
 */
export function setupJournalContentObserver(sidebar) {
  // Already watching this journal's pages: nothing to rebuild on a sidebar re-render.
  if (sidebar._journalContentObserver && sidebar.parentInterface?.element) {
    const current = extractParentElement(sidebar.parentInterface);
    const container = current?.querySelector?.('.journal-entry-pages') ||
      current?.querySelector?.('.journal-entry-content') ||
      current?.querySelector?.('.enhanced-journal .content > section') ||
      current;
    if (container && container === sidebar._journalContentObserverTarget) return;
  }

  // Clean up existing observer
  if (sidebar._journalContentObserver) {
    sidebar._journalContentObserver.disconnect();
    sidebar._journalContentObserver = null;
  }
  if (sidebar._journalContentDebounce) {
    clearTimeout(sidebar._journalContentDebounce);
    sidebar._journalContentDebounce = null;
  }

  if (!sidebar.parentInterface?.element) return;

  const parentElement = extractParentElement(sidebar.parentInterface);

  // Watch the journal pages container for content changes
  const pagesContainer = parentElement.querySelector('.journal-entry-pages') ||
    parentElement.querySelector('.journal-entry-content') ||
    parentElement.querySelector('.enhanced-journal .content > section') ||
    parentElement;

  if (!pagesContainer) return;

  // MEJ renders content async into .content > section — any element addition is new content
  const isMEJ = !!parentElement.querySelector('.enhanced-journal');

  // Snapshot current content signature to detect actual changes
  let lastSignature = _getContentSignature(pagesContainer);

  sidebar._journalContentObserver = new MutationObserver((mutations) => {
    let hasRelevantChange = false;

    for (const mutation of mutations) {
      if (mutation.type === 'childList' && (mutation.addedNodes.length > 0 || mutation.removedNodes.length > 0)) {
        for (const node of [...mutation.addedNodes, ...mutation.removedNodes]) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            if (isMEJ ||
              node.classList?.contains('journal-page-content') ||
              node.classList?.contains('journal-entry-page') ||
              node.querySelector?.('.journal-page-content')) {
              hasRelevantChange = true;
              break;
            }
          }
        }
      }
      // Detect page visibility toggles (class changes like active/hidden)
      if (mutation.type === 'attributes' && mutation.attributeName === 'class') {
        const target = mutation.target;
        if (target.classList?.contains('journal-entry-page') ||
            target.classList?.contains('journal-page-content')) {
          hasRelevantChange = true;
        }
      }
      if (hasRelevantChange) break;
    }

    // Verify the content actually changed by comparing signatures
    if (hasRelevantChange) {
      const newSignature = _getContentSignature(pagesContainer);
      if (newSignature === lastSignature) return;
      lastSignature = newSignature;

      // Debounce to avoid multiple rapid updates
      if (sidebar._journalContentDebounce) {
        clearTimeout(sidebar._journalContentDebounce);
      }
      sidebar._journalContentDebounce = setTimeout(() => {
        sidebar.updateJournalChecks();
      }, 150);
    }
  });

  sidebar._journalContentObserverTarget = pagesContainer;
  sidebar._journalContentObserver.observe(pagesContainer, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class'],
  });
}

/**
 * Build a lightweight signature of the current journal content for change detection.
 * Uses the count and IDs/classes of page elements rather than full innerHTML.
 * @private
 */
function _getContentSignature(container) {
  const pages = container.querySelectorAll('.journal-entry-page, .journal-page-content');
  const parts = [];
  for (const page of pages) {
    const visible = !page.classList.contains('hidden') && page.offsetParent !== null;
    parts.push(`${page.dataset.pageId || page.className}:${visible}`);
  }
  return parts.join('|');
}

/**
 * Cleanup journal observers
 */
export function cleanupJournalObservers(sidebar) {
  // Clean up IntersectionObserver and timeout
  if (sidebar._checkObserver) {
    sidebar._checkObserver.disconnect();
    sidebar._checkObserver = null;
  }
  if (sidebar._scrollCheckTimeout) {
    clearTimeout(sidebar._scrollCheckTimeout);
    sidebar._scrollCheckTimeout = null;
  }
  sidebar._visibleChecksMap = null;

  // Clean up journal content observer
  if (sidebar._journalContentObserver) {
    sidebar._journalContentObserver.disconnect();
    sidebar._journalContentObserver = null;
  }
  if (sidebar._journalContentDebounce) {
    clearTimeout(sidebar._journalContentDebounce);
    sidebar._journalContentDebounce = null;
  }
}
