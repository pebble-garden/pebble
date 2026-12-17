import { afterAll, describe, expect, it } from 'vitest'
import { memoryStorage } from '../src/storage/memory.js'
import { s3Storage } from '../src/storage/s3.js'
import type { Storage } from '../src/storage/storage.js'
import { TEST_S3 } from './s3-config.js'

// Several checkouts share one Garage bucket, so each run writes under its own prefix.
const prefix = `test/${crypto.randomUUID()}`
const written = new Set<string>()

function contract(name: string, storage: Storage) {
  const key = (suffix: string) => {
    const full = `${prefix}/${suffix}`
    written.add(full)
    return full
  }

  describe(name, () => {
    afterAll(async () => { await Promise.all([...written].map(item => storage.delete(item))) })

    it('returns what was stored, bytes and content type', async () => {
      const body = Uint8Array.from({ length: 4096 }, (_, index) => index % 256)
      await storage.put(key('photo.jpg'), body, 'image/jpeg')
      expect(await storage.get(key('photo.jpg'))).toEqual({ body, contentType: 'image/jpeg' })
    })

    it('replaces an existing object', async () => {
      await storage.put(key('replace'), new TextEncoder().encode('old'), 'text/plain')
      await storage.put(key('replace'), new TextEncoder().encode('new'), 'image/png')
      const object = await storage.get(key('replace'))
      expect(new TextDecoder().decode(object?.body)).toBe('new')
      expect(object?.contentType).toBe('image/png')
    })

    it('returns null for a missing object', async () => {
      expect(await storage.get(key('missing'))).toBeNull()
    })

    it('deletes an object, and deleting again succeeds', async () => {
      await storage.put(key('gone'), new Uint8Array([1]), 'image/jpeg')
      await storage.delete(key('gone'))
      expect(await storage.get(key('gone'))).toBeNull()
      await expect(storage.delete(key('gone'))).resolves.toBeUndefined()
    })

    it('keeps keys with special characters apart', async () => {
      await storage.put(key('a b/ü+?#.jpg'), new Uint8Array([1]), 'image/jpeg')
      await storage.put(key('a b/ü .jpg'), new Uint8Array([2]), 'image/jpeg')
      expect((await storage.get(key('a b/ü+?#.jpg')))?.body).toEqual(new Uint8Array([1]))
      expect((await storage.get(key('a b/ü .jpg')))?.body).toEqual(new Uint8Array([2]))
    })
  })
}

contract('memory storage', memoryStorage())
contract(`S3 storage (${TEST_S3.endpoint})`, s3Storage(TEST_S3))

describe('S3 storage errors', () => {
  it('rejects when the credentials are refused', async () => {
    const storage = s3Storage({ ...TEST_S3, secretAccessKey: 'f'.repeat(64) })
    await expect(storage.put(`${prefix}/denied`, new Uint8Array([1]), 'image/jpeg')).rejects.toThrow(/Storage PUT .* failed: 403/)
    await expect(storage.get(`${prefix}/denied`)).rejects.toThrow(/failed: 403/)
  })
})
