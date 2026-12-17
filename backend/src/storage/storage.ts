export interface StoredObject {
  body: Uint8Array
  contentType: string
}

/**
 * Object storage for user photos. Objects are small (a processed photo is at most 256 KiB),
 * so bodies are whole buffers rather than streams. Keys are slash-separated paths.
 */
export interface Storage {
  /** Creates or replaces the object. */
  put(key: string, body: Uint8Array, contentType: string): Promise<void>
  get(key: string): Promise<StoredObject | null>
  /** Succeeds when the object is already gone. */
  delete(key: string): Promise<void>
}
