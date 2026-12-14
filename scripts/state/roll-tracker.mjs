import { MODULE_ID, FLAG_KEY, LIMITS } from '../constants.mjs';
import { scheduleStateViewRefresh } from '../utils/state-render.mjs';

/**
 * Manages roll tracking state and operations.
 * Handles pending roll requests and completed roll history.
 */
export class RollTracker {
  constructor(socketManager, state) {
    this.socketManager = socketManager;
    this.state = state;
  }

  /**
   * Add a pending roll request.
   * @param {Object} rollRequest - { id, participantId, skillSlug, dc, timestamp }
   */
  async addPendingRoll(rollRequest) {
    return this.addPendingRolls([rollRequest]);
  }

  /**
   * Add several pending roll requests in one scene write (a group check used to write once per
   * participant, and every write re-rendered the views on every client).
   * @param {Object[]} rollRequests
   */
  async addPendingRolls(rollRequests) {
    if (!this.state) return;
    const requests = (rollRequests ?? []).filter(Boolean);
    if (!requests.length) return;

    this.state.pendingRolls.push(...requests);
    await this._persistState();
    this._broadcast();
  }

  /**
   * Remove a pending roll by request ID.
   * @param {string} requestId
   */
  async removePendingRoll(requestId) {
    return this.removePendingRolls([requestId]);
  }

  /**
   * Remove several pending rolls in one scene write. Nothing to remove, nothing written.
   * @param {string[]} requestIds
   */
  async removePendingRolls(requestIds) {
    if (!this.state) return;
    const ids = new Set(requestIds ?? []);
    const remaining = this.state.pendingRolls.filter((r) => !ids.has(r.id));
    if (remaining.length === this.state.pendingRolls.length) return;

    this.state.pendingRolls = remaining;
    await this._persistState();
    this._broadcast();
  }

  /**
   * Record a roll result and drop its pending request in one scene write (was two).
   * @param {Object} result - must carry requestId
   */
  async resolvePendingRoll(result) {
    if (!this.state || !result) return;

    this.state.rollHistory.push(result);
    if (this.state.rollHistory.length > LIMITS.ROLL_HISTORY_MAX) {
      this.state.rollHistory.splice(0, this.state.rollHistory.length - LIMITS.ROLL_HISTORY_MAX);
    }
    this.state.pendingRolls = this.state.pendingRolls.filter((r) => r.id !== result.requestId);

    await this._persistState();
    this._broadcast();
  }

  /**
   * Clear all pending rolls for a specific participant.
   * @param {string} participantId
   */
  async clearPendingRollsForParticipant(participantId) {
    if (!this.state) return;

    this.state.pendingRolls = this.state.pendingRolls.filter(
      (r) => r.participantId !== participantId,
    );
    await this._persistState();
    this._broadcast();
  }

  /**
   * Clear all pending rolls (for scene change).
   */
  async clearPendingRolls() {
    if (!this.state) return;
    // Runs on every canvasReady; with nothing pending there is nothing to write or broadcast.
    if (!this.state.pendingRolls?.length) return;

    this.state.pendingRolls = [];
    await this._persistState();
    this._broadcast();
  }

  /**
   * Add a roll result to history.
   * Enforces ROLL_HISTORY_MAX limit (FIFO).
   * @param {Object} result - { requestId, participantId, skillSlug, total, degreeOfSuccess, timestamp, chatMessageId }
   */
  async addRollResult(result) {
    if (!this.state) return;

    this.state.rollHistory.push(result);

    // Enforce limit from constants (FIFO)
    if (this.state.rollHistory.length > LIMITS.ROLL_HISTORY_MAX) {
      this.state.rollHistory.shift();
    }

    await this._persistState();
    this._broadcast();
  }

  /**
   * Clear roll history (for scene change).
   */
  async clearRollHistory() {
    if (!this.state) return;

    this.state.rollHistory = [];
    await this._persistState();
    this._broadcast();
  }

  /**
   * Persist state to scene flags.
   */
  async _persistState() {
    const scene = game.scenes.current;
    if (scene) {
      await scene.setFlag(MODULE_ID, FLAG_KEY, this.state);
    }
  }

  /**
   * Notify UI components of state change.
   */
  _broadcast() {
    // One coalesced refresh of the open views (see utils/state-render.mjs).
    scheduleStateViewRefresh();

    if (this.socketManager) {
      this.socketManager.broadcastStateToOthers();
    }
  }
}
