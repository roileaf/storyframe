import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';

globalThis.Hooks = { on: () => {}, once: () => {}, callAll: () => {} };
globalThis.foundry = { utils: { randomID: () => 'id' } };
const { SocketManager } = await import('../scripts/socket-manager.mjs');
const { Persistence } = await import('../scripts/state/persistence.mjs');

// What a player's own screens ask the GM for. Everything else is for GMs.
const PLAYER_REQUESTS = [
  'addPlayerSpeaker', 'removePlayerSpeaker', 'requestSpeakerFloor', 'clearSpeakerFloor', 'clearSpeakerRequest',
  'removePendingRoll', 'removePendingRolls', 'submitRollResult', 'notifyBlindRoll', 'reportCinematicStatus',
];

const gm = { id: 'gm', name: 'GM', isGM: true, active: true };
const alice = { id: 'alice', name: 'Alice', isGM: false, active: true };
const bob = { id: 'bob', name: 'Bob', isGM: false, active: true };
const owners = { 'Actor.alice': 'alice', 'Actor.bob': 'bob' };
globalThis.fromUuidSync = uuid => (owners[uuid]
  ? { testUserPermission: (user, level) => level === 'OWNER' && (user.isGM || user.id === owners[uuid]) }
  : null);

let calls, manager, listener, replies;

/** Any stateManager method, recorded by name; getState returns the fixed state below. */
function recorder(state) {
  return new Proxy({}, {
    get: (_target, name) => (name === 'getState' ? () => state : async (...args) => { calls.push([name, ...args]); }),
  });
}

function connectAs(user) {
  const users = [gm, alice, bob].map(entry => ({ ...entry, isSelf: entry.id === user.id }));
  globalThis.game = {
    user: users.find(entry => entry.id === user.id),
    users: Object.assign(users, { get: id => users.find(entry => entry.id === id), activeGM: users[0] }),
    socket: { on: (_channel, fn) => { listener = fn; }, emit: (_channel, message) => replies.push(message) },
    settings: { get: (_module, key) => key === 'allowPlayerSpeakers' },
    storyframe: {
      cinematicScene: { rendered: true, showImagePreview: src => calls.push(['image', src]) },
      stateManager: recorder({
        speakers: [{ id: 'npc', userId: null }, { id: 'sa', userId: 'alice' }, { id: 'sb', userId: 'bob' }],
        speakerRequests: [{ speakerId: 'sa', userId: 'alice' }],
        pendingRolls: [
          { id: 'ra', userId: 'alice', actorUuid: 'Actor.alice' },
          { id: 'ra2', userId: 'alice', actorUuid: 'Actor.alice' },
          { id: 'rb', userId: 'bob', actorUuid: 'Actor.bob' },
        ],
      }),
    },
  };
  manager = new SocketManager();
  manager._updateBroadcastUI = () => {};
}
const send = (from, handlerName, ...args) => listener({ handlerName, args, recipient: 0, id: 'r', type: 1 }, from);
const broadcast = (from, handlerName, ...args) => listener({ handlerName, args, recipient: 2, type: 0 }, from);

beforeEach(() => {
  calls = [];
  replies = [];
  connectAs(gm);
});

test("everything outside a player's own screens is refused when a player asks", async context => {
  context.mock.method(console, 'error', () => {});
  for (const name of manager.socket.handlers.keys()) {
    if (PLAYER_REQUESTS.includes(name)) continue;
    await send('bob', name, {});
    assert.equal(replies.at(-1).type, 4, `${name} was not refused`);
  }
  assert.deepEqual(calls, []);
});

test('a GM can still ask for them, from another client or their own', async () => {
  await send('gm', 'setActiveSpeaker', 'npc');
  await manager.requestAddChallenge({ id: 'c' });
  assert.deepEqual(calls, [['setActiveSpeaker', 'npc'], ['addActiveChallenge', { id: 'c' }]]);
});

test("a player's screen obeys the GM but not another player", async context => {
  context.mock.method(console, 'error', () => {});
  connectAs(alice);
  await broadcast('bob', 'showImagePreview', 'rude.webp');
  assert.deepEqual(calls, []);
  await broadcast('gm', 'showImagePreview', 'map.webp');
  assert.deepEqual(calls, [['image', 'map.webp']]);
});

test('a player can drop only their own pending rolls', async () => {
  await send('alice', 'removePendingRoll', 'rb');
  await send('alice', 'notifyBlindRoll', { requestId: 'rb' });
  assert.deepEqual(calls, []);
  await send('alice', 'removePendingRoll', 'ra');
  await send('alice', 'removePendingRolls', ['ra', 'ra2', 'rb']);
  await send('alice', 'notifyBlindRoll', { requestId: 'ra2' });
  assert.deepEqual(calls, [
    ['removePendingRoll', 'ra'], ['removePendingRolls', ['ra', 'ra2']], ['removePendingRoll', 'ra2'],
  ]);
});

test('a player can answer only their own roll requests', async () => {
  await send('alice', 'submitRollResult', { requestId: 'rb', actorUuid: 'Actor.bob', total: 1 });
  await send('alice', 'submitRollResult', { requestId: 'rb', actorUuid: 'Actor.alice', total: 1 });
  await send('alice', 'submitRollResult', { requestId: 'ra', actorUuid: 'Actor.bob', total: 1 });
  assert.deepEqual(calls, []);
  const mine = { requestId: 'ra', actorUuid: 'Actor.alice', total: 20 };
  await send('alice', 'submitRollResult', mine);
  assert.deepEqual(calls, [['resolvePendingRoll', mine]]);
});

test('a result still counts when its request was cleared while the player was rolling', async () => {
  const late = { requestId: 'gone', actorUuid: 'Actor.alice', total: 20 };
  await send('bob', 'submitRollResult', late);
  assert.deepEqual(calls, []);
  await send('alice', 'submitRollResult', late);
  assert.deepEqual(calls, [['resolvePendingRoll', late]]);
});

test('a player can raise and lower a hand only for their own speaker', async () => {
  await send('bob', 'requestSpeakerFloor', { speakerId: 'npc', userId: 'bob' });
  await send('bob', 'requestSpeakerFloor', { speakerId: 'sa', userId: 'bob' });
  await send('bob', 'clearSpeakerRequest', 'sa');
  assert.deepEqual(calls, []);
  await send('bob', 'requestSpeakerFloor', { speakerId: 'sb', userId: 'bob' });
  assert.equal(calls[0][1].speakerId, 'sb');
  await send('alice', 'clearSpeakerRequest', 'sa');
  assert.deepEqual(calls[1], ['clearSpeakerRequest', 'sa']);
});

test('a player can join only with an actor they own', async () => {
  await send('bob', 'addPlayerSpeaker', { actorUuid: 'Actor.alice', label: 'Alice' });
  await send('bob', 'addPlayerSpeaker', { imagePath: 'rude.webp', label: 'GM' });
  assert.deepEqual(calls, []);
  await send('bob', 'addPlayerSpeaker', { actorUuid: 'Actor.bob', label: 'Bob' });
  assert.equal(calls[0][1].userId, 'bob');
});

function sceneFor(user, flag) {
  const writes = [];
  globalThis.game = {
    user,
    scenes: { current: {
      getFlag: () => flag,
      setFlag: async (_module, _key, data) => {
        if (!user.isGM) throw new Error('User lacks permission to update Scene');
        writes.push(data);
      },
    } },
  };
  return writes;
}

test('a player who loads a scene before the GM starts from an empty state', async () => {
  sceneFor(alice, undefined);
  const state = await Persistence.load();
  assert.deepEqual([state.speakers, state.pendingRolls, state.activeChallenges], [[], [], []]);
});

test('a player reads an old scene upgraded, leaving the saving to a GM', async () => {
  sceneFor(alice, { version: 5, speakers: [{ id: 'npc' }] });
  const state = await Persistence.load();
  assert.deepEqual(state.speakerRequests, []);
  assert.equal(state.speakers[0].userId, null);
});

test('a GM still saves new and upgraded scenes', async () => {
  const fresh = sceneFor(gm, undefined);
  await Persistence.load();
  assert.equal(fresh.length, 1);
  const old = sceneFor(gm, { version: 5, speakers: [] });
  await Persistence.load();
  assert.equal(old.length, 1);
});

test('the player requests listed here are the ones player screens send', () => {
  const screens = ['player-viewer.mjs', 'player-sidebar.mjs', 'cinematic/cinematic-player-app.mjs']
    .map(file => readFileSync(new URL(`../scripts/applications/${file}`, import.meta.url), 'utf8')).join('\n');
  const source = readFileSync(new URL('../scripts/socket-manager.mjs', import.meta.url), 'utf8');
  for (const [, method] of screens.matchAll(/socketManager\.(request\w+|notify\w+)\(/g)) {
    const handler = source.match(new RegExp(`async ${method}\\([^]*?executeAsGM\\('(\\w+)'`))[1];
    assert.ok(PLAYER_REQUESTS.includes(handler), `${method} sends ${handler}`);
  }
});
