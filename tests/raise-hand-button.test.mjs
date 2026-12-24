import assert from 'node:assert/strict';
import test from 'node:test';

const application = class {};
globalThis.window = { innerWidth: 1920, innerHeight: 1080 };
globalThis.HTMLElement ??= class {};
globalThis.foundry = {
  applications: {
    api: { ApplicationV2: application, DialogV2: application, HandlebarsApplicationMixin: (Base) => class extends Base {} },
  },
  utils: { escapeHTML: (text) => text },
};
globalThis.Hooks = { on() {}, once() {}, off() {} };
globalThis.game = { user: { id: 'alice', isGM: false }, i18n: { localize: (key) => key } };

const { CinematicPlayerApp } = await import('../scripts/applications/cinematic/cinematic-player-app.mjs');

const RAISE = { action: 'requestFloor', tooltip: 'STORYFRAME.CinematicScene.RequestToSpeak' };
const STEP_DOWN = { action: 'stepDown', tooltip: 'STORYFRAME.CinematicScene.StepDown' };

/** The parts of a `.player-speaker-btn` from player.hbs that the update reads or writes. */
function button(speakerId, { action, tooltip }, label = tooltip) {
  const classes = new Set(['player-speaker-btn', action === 'stepDown' ? 'stepdown-btn' : 'request-btn']);
  const span = { textContent: label };
  return {
    dataset: { action, speakerId, tooltip },
    classes,
    span,
    classList: {
      toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
    },
    querySelector: (selector) => (selector === 'span' ? span : null),
  };
}

function update(buttons, speakerRequests) {
  const container = {
    querySelector: () => null,
    querySelectorAll: (selector) => (selector.includes('player-speaker-group') ? buttons : []),
  };
  const app = Object.create(CinematicPlayerApp.prototype);
  app.element = { querySelector: () => container };
  const speakers = buttons.map((b) => ({ id: b.dataset.speakerId, userId: 'alice' }));
  app._updateRequestIndicators({ speakers, speakerRequests });
}

test('raising a hand turns the button into Cancel request, and lowering it turns it back', () => {
  const hand = button('s1', RAISE);

  update([hand], [{ speakerId: 's1', userId: 'alice' }]);
  assert.equal(hand.dataset.action, 'cancelFloorRequest');
  assert.equal(hand.dataset.tooltip, 'STORYFRAME.CinematicScene.CancelRequest');
  assert.equal(hand.span.textContent, 'STORYFRAME.CinematicScene.CancelRequest');
  assert.deepEqual([...hand.classes].sort(), ['cancel-btn', 'player-speaker-btn', 'requesting']);

  update([hand], []);
  assert.equal(hand.dataset.action, 'requestFloor');
  assert.equal(hand.dataset.tooltip, RAISE.tooltip);
  assert.equal(hand.span.textContent, RAISE.tooltip);
  assert.deepEqual([...hand.classes].sort(), ['player-speaker-btn', 'request-btn']);
});

test('with several speakers only the raised one changes, and each keeps its name', () => {
  const first = button('s1', RAISE, 'Ezren');
  const second = button('s2', RAISE, 'Kyra');

  update([first, second], [{ speakerId: 's2', userId: 'alice' }]);
  assert.equal(first.dataset.action, 'requestFloor');
  assert.equal(second.dataset.action, 'cancelFloorRequest');
  assert.deepEqual([first.span.textContent, second.span.textContent], ['Ezren', 'Kyra']);
});

test('a speaker who has the floor keeps the Step down button', () => {
  const active = button('s1', STEP_DOWN);

  update([active], [{ speakerId: 's1', userId: 'alice' }]);
  assert.equal(active.dataset.action, 'stepDown');
  assert.equal(active.span.textContent, STEP_DOWN.tooltip);
});
