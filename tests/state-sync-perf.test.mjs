import assert from 'node:assert/strict';
import test from 'node:test';

const renders = { gm: 0, viewer: 0, sidebar: 0, cinematic: 0 };
const flagWrites = [];
const othersBroadcasts = [];
globalThis.game = {
  scenes: { current: { setFlag: async (_scope, _key, value) => flagWrites.push(structuredClone(value)) } },
  storyframe: {
    gmSidebar: { rendered: true, render: () => renders.gm++ },
    playerViewer: { rendered: true, render: () => renders.viewer++ },
    playerSidebar: { rendered: true, render: () => renders.sidebar++ },
    cinematicScene: { _onStateChange: () => renders.cinematic++ },
  },
};

const { scheduleStateViewRefresh, cancelStateViewRefresh, setStateViewRefresher, STATE_VIEW_REFRESH_MS } = await import('../scripts/utils/state-render.mjs');
const { RollTracker } = await import('../scripts/state/roll-tracker.mjs');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function reset() {
  cancelStateViewRefresh();
  setStateViewRefresher(null);
  for (const key of Object.keys(renders)) renders[key] = 0;
  flagWrites.length = 0;
  othersBroadcasts.length = 0;
}
function tracker(state) {
  return new RollTracker({ broadcastStateToOthers: () => othersBroadcasts.push(1) }, state);
}

test('a burst of state changes renders each open view once', async () => {
  reset();
  for (let i = 0; i < 20; i++) scheduleStateViewRefresh();
  assert.equal(renders.gm, 0, 'refresh is deferred');
  await wait(STATE_VIEW_REFRESH_MS + 20);
  assert.deepEqual(renders, { gm: 1, viewer: 1, sidebar: 1, cinematic: 1 });
});

test('the installed refresher replaces the default one', async () => {
  reset();
  let custom = 0;
  setStateViewRefresher(() => custom++);
  scheduleStateViewRefresh();
  scheduleStateViewRefresh();
  await wait(STATE_VIEW_REFRESH_MS + 20);
  assert.equal(custom, 1);
  assert.equal(renders.gm, 0);
});

test('adding a group of pending rolls is one scene write', async () => {
  reset();
  const state = { pendingRolls: [], rollHistory: [] };
  await tracker(state).addPendingRolls([{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }]);
  assert.equal(flagWrites.length, 1);
  assert.deepEqual(state.pendingRolls.map((r) => r.id), ['r1', 'r2', 'r3']);
  assert.equal(othersBroadcasts.length, 1);
});

test('a roll result is recorded and its request dropped in one write', async () => {
  reset();
  const state = { pendingRolls: [{ id: 'r1' }, { id: 'r2' }], rollHistory: [] };
  await tracker(state).resolvePendingRoll({ requestId: 'r1', total: 18 });
  assert.equal(flagWrites.length, 1);
  assert.deepEqual(state.pendingRolls.map((r) => r.id), ['r2']);
  assert.equal(state.rollHistory.length, 1);
});

test('removing rolls that are not pending, or clearing an empty list, writes nothing', async () => {
  reset();
  const state = { pendingRolls: [{ id: 'r1' }], rollHistory: [] };
  const rolls = tracker(state);
  await rolls.removePendingRolls(['nope']);
  await rolls.removePendingRolls(['r1']);
  await rolls.clearPendingRolls();
  assert.equal(flagWrites.length, 1);
  assert.equal(state.pendingRolls.length, 0);
});
