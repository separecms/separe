// Shared helpers for fetch-based targets: retries, streaming downloads, tiny XML extraction.
import { createWriteStream, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { randomBytes } from 'node:crypto'
import { TargetError } from './types.ts'
import { fetchWithRetry } from '../../lib/http-retry.ts'

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>

/** Retries network errors and 5xx/429 for requests whose body can be re-sent (250 ms, 500 ms, 1 s; no Retry-After). */
export async function fetchRetry(fetchFn: FetchFn, url: string, init: RequestInit, opts: { retries?: number; timeoutMs?: number } = {}): Promise<Response> {
  try {
    return await fetchWithRetry(fetchFn, url, init, {
      retries: opts.retries ?? 3, timeoutMs: opts.timeoutMs ?? 120_000,
      retryStatus: (status) => status >= 500 || status === 429,
      delayMs: (attempt) => 250 * 2 ** attempt,
    })
  } catch (e) {
    throw e instanceof Error ? new Error(`Request to ${redactUrl(url)} failed: ${e.message}`) : new Error(`Request to ${redactUrl(url)} failed`)
  }
}

/** Hide query strings (SAS tokens, presigned signatures) in error messages. */
export function redactUrl(url: string): string {
  try { const u = new URL(url); return `${u.origin}${u.pathname}${u.search ? '?…' : ''}` } catch { return '(url)' }
}

export async function responseToFile(res: Response, dest: string): Promise<void> {
  mkdirSync(dirname(dest), { recursive: true })
  const tmp = `${dest}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await pipeline(Readable.fromWeb(res.body as any), createWriteStream(tmp))
    renameSync(tmp, dest)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
}

export function xmlDecode(s: string): string {
  return s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_m, e: string) => {
    if (e === 'lt') return '<'
    if (e === 'gt') return '>'
    if (e === 'amp') return '&'
    if (e === 'quot') return '"'
    if (e === 'apos') return "'"
    return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
  })
}

/** Inner text of every <tag> (namespace prefixes allowed), e.g. xmlAll(xml, 'Key'). */
export function xmlAll(xml: string, tag: string): string[] {
  const re = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[A-Za-z0-9_-]+:)?${tag}>`, 'g')
  return [...xml.matchAll(re)].map((m) => m[1])
}
export const xmlFirst = (xml: string, tag: string): string | undefined => { const v = xmlAll(xml, tag)[0]; return v === undefined ? undefined : xmlDecode(v.trim()) }

/** `separe dataset export --put <url>`: upload a file with one PUT (a presigned URL). */
export async function putToUrl(url: string, file: string, contentType = 'application/gzip', fetchFn: FetchFn = (x, i) => fetch(x, i)) {
  const res = await fetchRetry(fetchFn, url, { method: 'PUT', headers: { 'content-type': contentType }, body: new Uint8Array(readFileSync(file)) as BodyInit })
  if (!res.ok) throw new TargetError('http', `PUT ${redactUrl(url)} failed: HTTP ${res.status}`)
  await res.body?.cancel()
}
