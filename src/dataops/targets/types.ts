// BackupTarget: a flat key → bytes store that snapshots, exports and deploys are written to.
// Keys are relative, '/'-separated and limited to [A-Za-z0-9._-/] (validated by every implementation).
import { readFileSync, statSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomBytes } from 'node:crypto'
import { SepareError } from '../../lib/errors.ts'

/** Bytes in memory, or a file on disk (streamed by targets that can, e.g. S3 multipart). */
export type PutSource = Uint8Array | { file: string; size?: number }

export interface ListItem { key: string; size?: number; /** TES-587: LastModified, when the target reports it (ISO time). */ modifiedAt?: string }

/** A connection test. A failure names its cause (`code`, e.g. target_auth_failed or host_key_unconfirmed) and the next step (`hint`). */
export interface TestResult { ok: boolean; message: string; ms?: number; details?: unknown; code?: string; hint?: string }

/** A thrown error as a failed test result (keeps a SepareError's code, hint and details). */
export function failedTest(e: unknown, ms?: number): TestResult {
  const err = e as SepareError
  return { ok: false, message: err.message, ...(ms !== undefined ? { ms } : {}), ...(err instanceof SepareError && err.code !== 'target_error' ? { code: err.code } : {}), ...(err instanceof SepareError && err.hint ? { hint: err.hint } : {}), ...(err instanceof SepareError && err.details !== undefined ? { details: err.details } : {}) }
}

export interface BackupTarget {
  readonly kind: string
  /** false for targets that cannot enumerate keys (plain HTTP PUT). Snapshot listing then relies on the local index. */
  readonly listable: boolean
  put(key: string, src: PutSource, meta?: { contentType?: string }): Promise<void>
  get(key: string): Promise<Uint8Array | null>
  /** Stream an object into a local file; false when missing. */
  getFile(key: string, dest: string): Promise<boolean>
  list(prefix: string): Promise<ListItem[]>
  delete(key: string): Promise<void>
  exists(key: string): Promise<boolean>
  test(): Promise<TestResult>
}

const KEY_RE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/
export function checkKey(key: string): string {
  if (!KEY_RE.test(key) || key.split('/').some((s) => s === '.' || s === '..')) throw new SepareError(400, 'invalid_key', `Invalid object key ${JSON.stringify(key)}`)
  return key
}

export function joinKey(prefix: string | undefined, key: string): string {
  const p = (prefix ?? '').replace(/^\/+|\/+$/g, '')
  return p ? `${p}/${key}` : key
}

export function sourceBytes(src: PutSource): Uint8Array {
  return src instanceof Uint8Array ? src : readFileSync(src.file)
}
export function sourceSize(src: PutSource): number {
  return src instanceof Uint8Array ? src.byteLength : (src.size ?? statSync(src.file).size)
}

export function writeFileAtomic(dest: string, data: Uint8Array) {
  mkdirSync(dirname(dest), { recursive: true })
  const tmp = `${dest}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(tmp, data)
  renameSync(tmp, dest)
}

/** Generic connection test: write, read back, list (if supported) and delete a small probe object. */
export async function roundTripTest(t: BackupTarget, prefix = '.separe-test'): Promise<TestResult> {
  const t0 = performance.now()
  const key = `${prefix}/probe-${randomBytes(6).toString('hex')}.txt`
  const body = Buffer.from(`separe connection test ${new Date().toISOString()}\n`)
  try {
    await t.put(key, body, { contentType: 'text/plain' })
    const back = await t.get(key)
    if (!back || !Buffer.from(back).equals(body)) return { ok: false, message: 'Wrote a probe object but could not read the same bytes back' }
    if (t.listable) {
      const items = await t.list(`${prefix}/`)
      if (!items.some((i) => i.key === key)) return { ok: false, message: 'Probe object was written but does not appear in listings' }
    }
    await t.delete(key)
    if (await t.exists(key)) return { ok: false, message: 'Probe object could not be deleted' }
    return { ok: true, message: `Write, read${t.listable ? ', list' : ''} and delete succeeded`, ms: Math.round(performance.now() - t0) }
  } catch (e) {
    return failedTest(e, Math.round(performance.now() - t0))
  }
}

export class TargetError extends SepareError {
  constructor(kind: string, message: string, details?: unknown, hint?: string) {
    super(502, 'target_error', `${kind}: ${message}`, { details, hint })
  }
}

export const MULTIPART_THRESHOLD = 64 * 1024 * 1024
