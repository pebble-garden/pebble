import { conflict } from './errors.js'

/**
 * Refuses a write made against an older state of a resource. `current` is the stored revision,
 * 0 when the row does not exist yet, read under the lock that serializes the write; `expected`
 * is the revision the client last saw. A write that passes stores `current + 1`.
 */
export function checkRevision(current: number, expected: number) {
  if (current !== expected) {
    throw conflict('revision_conflict', 'This changed somewhere else. Refresh and try again.', { revision: current })
  }
}
