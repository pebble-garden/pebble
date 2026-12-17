import { AwsClient } from 'aws4fetch'
import type { Storage } from './storage.js'

export interface S3Config {
  endpoint: string
  region: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
}

const TIMEOUT_MS = 10_000

/** S3-compatible storage with path-style addressing (`<endpoint>/<bucket>/<key>`), as Garage expects. */
export function s3Storage(config: S3Config): Storage {
  const client = new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    region: config.region,
    service: 's3',
    retries: 3,
  })
  const base = `${config.endpoint.replace(/\/+$/, '')}/${config.bucket}`

  async function send(method: string, key: string, init: { body?: Uint8Array, headers?: Record<string, string> } = {}) {
    const url = `${base}/${key.split('/').map(encodeURIComponent).join('/')}`
    const response = await client.fetch(url, { method, ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (response.ok || (response.status === 404 && method !== 'PUT')) return response
    throw new Error(`Storage ${method} ${key} failed: ${response.status} ${(await response.text()).slice(0, 300)}`)
  }

  return {
    async put(key, body, contentType) {
      await send('PUT', key, { body, headers: { 'Content-Type': contentType } })
    },
    async get(key) {
      const response = await send('GET', key)
      if (response.status === 404) return null
      return {
        body: new Uint8Array(await response.arrayBuffer()),
        contentType: response.headers.get('Content-Type') ?? 'application/octet-stream',
      }
    },
    async delete(key) {
      await send('DELETE', key)
    },
  }
}
