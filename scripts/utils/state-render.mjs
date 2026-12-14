/**
 * One coalesced re-render of every StoryFrame view after state changes.
 *
 * A single state change reaches each client by up to three paths: the local manager's
 * _broadcast(), the socket `stateUpdate` broadcast and the `updateScene` flag hook. Each used to
 * render every open app itself, so one change rendered them two or three times, and a group roll
 * (many changes in a row) multiplied that. They now all call scheduleStateViewRefresh(), which
 * renders once per window with whatever the state is by then.
 */

export const STATE_VIEW_REFRESH_MS = 40;

let refresher = null;
let timer = null;

/** The default refresh: re-render whatever is already open. storyframe.mjs installs a fuller one. */
function renderOpenViews() {
  const sf = globalThis.game?.storyframe;
  if (!sf) return;
  if (sf.gmSidebar?.rendered) sf.gmSidebar.render();
  if (sf.playerViewer?.rendered) sf.playerViewer.render();
  if (sf.playerSidebar?.rendered) sf.playerSidebar.render();
  sf.cinematicScene?._onStateChange?.();
}

/** Install the function that refreshes the views (opening or closing them as the state requires). */
export function setStateViewRefresher(fn) {
  refresher = typeof fn === 'function' ? fn : null;
}

/** Ask for a view refresh; calls within the same window share one. */
export function scheduleStateViewRefresh() {
  if (timer !== null) return;
  timer = setTimeout(() => {
    timer = null;
    try {
      const result = (refresher ?? renderOpenViews)();
      if (result && typeof result.catch === 'function') {
        result.catch((error) => console.error('storyframe | State view refresh failed', error));
      }
    } catch (error) {
      console.error('storyframe | State view refresh failed', error);
    }
  }, STATE_VIEW_REFRESH_MS);
}

/** Drop a pending refresh (tests, teardown). */
export function cancelStateViewRefresh() {
  if (timer !== null) clearTimeout(timer);
  timer = null;
}
