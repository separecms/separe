// P (TES-013): S3 requests for the synchronous BlobStorage methods of S3BlobStorage (src/media/s3-blobs.ts),
// run in a worker thread (src/lib/sync-worker.ts). The async methods call S3 from the main thread directly.
import { workerData } from 'node:worker_threads'
import { serveSync } from '../lib/sync-worker.ts'
import { S3Target, type S3Config } from '../dataops/targets/s3.ts'
import type { Credentials } from '../dataops/targets/sigv4.ts'

const { cfg, creds } = workerData as { cfg: S3Config; creds: Credentials }
const s3 = new S3Target(cfg, creds)

serveSync({
  exists: (key: string) => s3.exists(key),
  put: async (key: string, body: Uint8Array, contentType?: string) => { await s3.put(key, body, { contentType }) },
  download: (key: string, dest: string) => s3.getFile(key, dest),
  delete: (key: string) => s3.delete(key),
})
