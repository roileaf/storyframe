/**
 * Resolve an actor UUID. World actors (and their tokens) resolve synchronously from the loaded
 * collections; only compendium entries need the async load, which fromUuidSync can't give us
 * (it returns index data for those). Returns null when the actor no longer exists.
 */
export async function resolveActor(uuid) {
  if (!uuid) return null;
  try {
    const doc = globalThis.fromUuidSync?.(uuid, { strict: false });
    if (doc && typeof doc.testUserPermission === 'function') return doc;
  } catch {
    // fall through to the async lookup
  }
  try {
    return (await fromUuid(uuid)) ?? null;
  } catch {
    return null;
  }
}
