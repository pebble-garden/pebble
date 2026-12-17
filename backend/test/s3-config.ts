import type { S3Config } from '../src/storage/s3.js'

/** The Compose `garage` service; override with TEST_S3_* to point the suite elsewhere. */
export const TEST_S3: S3Config = {
  endpoint: process.env.TEST_S3_ENDPOINT ?? 'http://127.0.0.1:3900',
  region: process.env.TEST_S3_REGION ?? 'garage',
  bucket: process.env.TEST_S3_BUCKET ?? 'pebble',
  accessKeyId: process.env.TEST_S3_ACCESS_KEY_ID ?? 'GK0000000000000000000000de',
  secretAccessKey: process.env.TEST_S3_SECRET_ACCESS_KEY ?? '00000000000000000000000000000000000000000000000000000000000000de',
}
