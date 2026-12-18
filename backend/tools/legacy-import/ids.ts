import { createHash } from 'node:crypto'

/**
 * A uuid (version 8, RFC 9562) derived from what the row is, for the rows the import creates
 * that had no uuid before. Importing the same data twice gives the same ids.
 */
export function stableId(...parts: string[]) {
  const bytes = createHash('sha256').update(['pebble-legacy-import', ...parts].join('\n')).digest().subarray(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x80
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
