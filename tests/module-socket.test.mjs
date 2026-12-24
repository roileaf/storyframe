import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

let ids = 0;
globalThis.foundry = { utils: { randomID: () => `request${++ids}` } };
globalThis.Hooks = { on: () => {}, once: () => {}, callAll: () => {} };
const { ModuleSocket } = await import('../scripts/module-socket.mjs');
const { SocketManager } = await import('../scripts/socket-manager.mjs');

const CHANNEL = 'module.storyframe';
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

/** Stands in for Foundry's server: relays to everyone but the sender and names the sender itself. */
function connect(...users) {
  const clients = {};
  const online = () => users.filter(user => clients[user.id].online);
  for (const user of users) {
    const listeners = {}, disconnected = [];
    const client = { user, online: true, listeners, disconnected, sent: [] };
    clients[user.id] = client;
    client.game = {
      user,
      get users() {
        const gm = online().find(candidate => candidate.isGM);
        return {
          get: id => users.filter(candidate => candidate.id === id)
            .map(candidate => ({ ...candidate, active: clients[id].online }))[0],
          activeGM: gm ? { ...gm, isSelf: gm.id === user.id } : null,
        };
      },
      socket: {
        on: (channel, listener) => { listeners[channel] = listener; },
        emit: (channel, message) => {
          client.sent.push(message);
          for (const other of online()) {
            if (other.id !== user.id) clients[other.id].listeners[channel]?.(JSON.parse(JSON.stringify(message)), user.id);
          }
        },
      },
    };
    client.socket = new ModuleSocket('storyframe', {
      game: client.game,
      onUserConnected: callback => disconnected.push(callback),
    });
  }
  clients.leave = id => {
    clients[id].online = false;
    for (const user of online()) for (const callback of clients[user.id].disconnected) callback({ id }, false);
  };
  return clients;
}

const gm = { id: 'gm', name: 'GM', isGM: true };
const gm2 = { id: 'gm2', name: 'GM2', isGM: true };
const alice = { id: 'alice', name: 'Alice', isGM: false };
const bob = { id: 'bob', name: 'Bob', isGM: false };
const registerOn = (at, name, handler) => {
  for (const id of ['gm', 'gm2', 'alice', 'bob']) at[id]?.socket.register(name, (...args) => handler(id, ...args));
};
const quiet = async (context, run) => {
  context.mock.method(console, 'error', () => {});
  await run();
};

test("a player's request runs once, on the active GM, and returns the answer", async () => {
  const at = connect(gm, gm2, alice, bob), ran = [];
  registerOn(at, 'double', async (id, value) => { ran.push(id); return value * 2; });
  assert.equal(await at.alice.socket.executeAsGM('double', 21), 42);
  assert.deepEqual(ran, ['gm']);
});

test('a GM handles their own request without the network', async () => {
  const at = connect(gm, gm2);
  registerOn(at, 'who', id => id);
  assert.equal(await at.gm2.socket.executeAsGM('who'), 'gm2');
  assert.deepEqual(at.gm2.sent, []);
});

test('a request fails when no GM is connected, the handler throws, or the GM lacks it', async context => quiet(context, async () => {
  const alone = connect(alice);
  registerOn(alone, 'who', id => id);
  await assert.rejects(alone.alice.socket.executeAsGM('who'), /no GM is connected/i);
  const at = connect(gm, alice);
  registerOn(at, 'broken', () => { throw new Error('boom'); });
  await assert.rejects(at.alice.socket.executeAsGM('broken'), /broken/);
  at.alice.socket.register('newer', () => {});
  await assert.rejects(at.alice.socket.executeAsGM('newer'), /newer/);
}));

test('a request fails when the GM it went to disconnects, even if another GM remains', async () => {
  const at = connect(gm, gm2, alice, bob);
  registerOn(at, 'slow', () => new Promise(() => {}));
  const outcome = assert.rejects(at.alice.socket.executeAsGM('slow'), /disconnected/);
  await settle();
  at.leave('bob');
  at.leave('gm');
  await outcome;
});

test('a request to one user runs only there and returns their answer', async () => {
  const at = connect(gm, alice, bob), ran = [];
  registerOn(at, 'prompt', (id, skill) => { ran.push(id); return `${id}:${skill}`; });
  assert.equal(await at.gm.socket.executeAsUser('prompt', 'bob', 'stealth'), 'bob:stealth');
  assert.deepEqual(ran, ['bob']);
  assert.equal(await at.gm.socket.executeAsUser('prompt', 'gm', 'arcana'), 'gm:arcana');
  assert.equal(at.gm.sent.length, 1);
});

test('a request to a user who is offline, unknown, or leaves fails', async () => {
  const at = connect(gm, alice, bob);
  registerOn(at, 'prompt', () => new Promise(() => {}));
  const outcome = assert.rejects(at.gm.socket.executeAsUser('prompt', 'alice'), /disconnected/);
  await settle();
  at.leave('alice');
  await outcome;
  await assert.rejects(at.gm.socket.executeAsUser('prompt', 'alice'), /not connected/);
  await assert.rejects(at.gm.socket.executeAsUser('prompt', 'nobody'), /not connected/);
});

test('only the one asked can answer', async () => {
  const at = connect(gm, alice, bob);
  let answer;
  registerOn(at, 'slow', () => new Promise(resolve => { answer = resolve; }));
  const forge = (from, id) => at[from].game.socket.emit(CHANNEL, { id, type: 3, result: 'forged' });

  const toGM = at.alice.socket.executeAsGM('slow');
  await settle();
  forge('bob', at.alice.sent[0].id);
  answer('real');
  assert.equal(await toGM, 'real');

  const toAlice = at.gm.socket.executeAsUser('slow', 'alice');
  await settle();
  forge('bob', at.gm.sent.at(-1).id);
  answer('real');
  assert.equal(await toAlice, 'real');
});

test('a message for everyone runs here too; one for others does not', async () => {
  const at = connect(gm, alice, bob), ran = [];
  registerOn(at, 'refresh', (id, value) => ran.push(`${id}:${value}`));
  await at.gm.socket.executeForEveryone('refresh', 1);
  assert.deepEqual(ran.sort(), ['alice:1', 'bob:1', 'gm:1']);
  ran.length = 0;
  await at.gm.socket.executeForOthers('refresh', 2);
  assert.deepEqual(ran.sort(), ['alice:2', 'bob:2']);
});

test("a failure in our own copy of a message for everyone is logged, not thrown", async context => quiet(context, async () => {
  const at = connect(gm, alice);
  at.alice.socket.register('refresh', () => {});
  at.gm.socket.register('refresh', () => { throw new Error('boom'); });
  await at.gm.socket.executeForEveryone('refresh');
  assert.equal(console.error.mock.callCount(), 1);
}));

test('a handler learns the sender from the server', async () => {
  const at = connect(gm, alice), senders = [];
  at.gm.socket.register('who', function () { senders.push(this.socketdata.userId); });
  await at.alice.socket.executeAsGM('who', { userId: 'gm' });
  await at.gm.socket.executeAsGM('who');
  assert.deepEqual(senders, ['alice', 'gm']);
});

test('messages keep the format socketlib used, so clients not yet reloaded still understand them', async () => {
  const at = connect(gm, alice);
  registerOn(at, 'ask', () => 'yes');
  await at.alice.socket.executeAsGM('ask', 1);
  await at.gm.socket.executeAsUser('ask', 'alice', 2);
  await at.gm.socket.executeForEveryone('ask', 3);
  await at.gm.socket.executeForOthers('ask', 4);
  const [toGM, answer] = at.alice.sent, [reply, toAlice, everyone, others] = at.gm.sent;
  assert.deepEqual(toGM, { handlerName: 'ask', args: [1], recipient: 0, id: toGM.id, type: 1 });
  assert.deepEqual(reply, { id: toGM.id, result: 'yes', type: 3 });
  assert.deepEqual(toAlice, { handlerName: 'ask', args: [2], recipient: ['alice'], id: toAlice.id, type: 1 });
  assert.deepEqual(answer, { id: toAlice.id, result: 'yes', type: 3 });
  assert.deepEqual(everyone, { handlerName: 'ask', args: [3], recipient: 2, type: 0 });
  assert.deepEqual(others, { handlerName: 'ask', args: [4], recipient: 2, type: 0 });
});

test('malformed messages are ignored', async () => {
  const at = connect(gm, alice), ran = [];
  registerOn(at, 'note', id => ran.push(id));
  for (const message of [null, {}, { type: 0, handlerName: 'note', recipient: 2 }, { type: 0, handlerName: 'nope', args: [], recipient: 2 }]) {
    at.alice.game.socket.emit(CHANNEL, message);
  }
  await settle();
  assert.deepEqual(ran, []);
});

/** A GM's SocketManager, with `send` delivering a message as a given user. */
function gmManager({ allowPlayerSpeakers = true } = {}) {
  let listener;
  const calls = [], hooks = {}, speaker = { id: 's1', userId: 'alice' };
  const users = [gm, alice, bob].map(user => ({ ...user, active: true, isSelf: user.id === 'gm' }));
  globalThis.Hooks = { on: (name, fn) => { (hooks[name] ??= []).push(fn); }, once: () => {}, callAll: () => {} };
  const record = name => async (...args) => { calls.push([name, ...args]); };
  globalThis.game = {
    user: users[0],
    users: Object.assign(users, { get: id => users.find(user => user.id === id), activeGM: users[0] }),
    socket: { on: (_channel, fn) => { listener = fn; }, emit: () => {} },
    settings: { get: (_module, key) => (key === 'allowPlayerSpeakers' ? allowPlayerSpeakers : false) },
    i18n: { format: key => key, localize: key => key },
    storyframe: {
      cinematicScene: { rendered: true },
      stateManager: {
        getState: () => ({ speakers: [speaker, { id: 's2', userId: 'bob' }], secondarySpeaker: 's1' }),
        addPlayerSpeaker: record('add'), removePlayerSpeaker: record('remove'),
        addSpeakerRequest: record('request'), setSecondarySpeaker: record('secondary'),
      },
    },
  };
  globalThis.fromUuidSync = () => ({ testUserPermission: user => user.id === 'bob' });
  const manager = new SocketManager();
  manager._updateBroadcastUI = () => {};
  const send = (from, handlerName, ...args) => listener({ handlerName, args, recipient: 0, id: 'r', type: 1 }, from);
  return { manager, send, calls, hooks };
}

test("a player can't add, remove or raise a hand for a speaker as someone else", async () => {
  const { send, calls } = gmManager();
  await send('bob', 'addPlayerSpeaker', { actorUuid: 'Actor.x', label: 'X', userId: 'alice' });
  await send('bob', 'removePlayerSpeaker', { speakerId: 's1', userId: 'alice' });
  await send('bob', 'requestSpeakerFloor', { speakerId: 's2', userId: 'alice' });
  assert.equal(calls[0][1].userId, 'bob');
  assert.deepEqual(calls[1], ['remove', 's1', 'bob']);
  assert.equal(calls[2][1].userId, 'bob');
});

test("a player can't take the floor away from someone else", async () => {
  const { send, calls } = gmManager();
  await send('bob', 'clearSpeakerFloor', { speakerId: 's1', userId: 'alice' });
  assert.deepEqual(calls, []);
  await send('alice', 'clearSpeakerFloor', { speakerId: 's1', userId: 'alice' });
  assert.deepEqual(calls, [['secondary', null]]);
});

test("a player's cinematic report counts for them alone", async () => {
  const { manager, send } = gmManager();
  await send('bob', 'reportCinematicStatus', 'alice', true);
  assert.deepEqual([...manager._gmBroadcastState.playerCinematicStatus], [['bob', true]]);
});

test('a GM can still act for a player', async () => {
  const { manager, calls } = gmManager();
  await manager.requestRemovePlayerSpeaker('s1', 'alice');
  assert.deepEqual(calls, [['remove', 's1', 'alice']]);
});

test('nothing shipped asks for socketlib', () => {
  const files = execSync('git ls-files --cached --others --exclude-standard scripts storyframe.mjs module.json README.md ARCHITECTURE.md eslint.config.mjs', { encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(files.filter(file => file !== 'scripts/module-socket.mjs' && /socketlib/i.test(readFileSync(file, 'utf8'))), []);
});
