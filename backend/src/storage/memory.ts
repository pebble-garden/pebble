import type { Storage, StoredObject } from './storage.js'

/** Keeps objects in process memory; for tests. `objects` is exposed for assertions. */
export function memoryStorage(): Storage & { objects: Map<string, StoredObject> } {
  const objects = new Map<string, StoredObject>()
  return {
    objects,
    async put(key, body, contentType) { objects.set(key, { body: Uint8Array.from(body), contentType }) },
    async get(key) { return objects.get(key) ?? null },
    async delete(key) { objects.delete(key) },
  }
}
