// TES-538: the comment counts of many documents (calendars and timelines show up to 1000): the ids in requests of at
// most COUNTS_PER_REQUEST (the server's limit), sent as a POST body so no proxy's URL limit applies, and merged so one
// failing request hides only its own counts. No imports: test/comment-counts.test.ts runs it in Node.

/** Document ids one counts request takes (the server's COMMENT_LIMITS.counts). */
export const COUNTS_PER_REQUEST = 500

/** The ids in requests of at most `size`. */
export function countChunks(ids: string[], size = COUNTS_PER_REQUEST): string[][] {
  const out: string[][] = []
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size))
  return out
}

/**
 * Every chunk's counts, asked for at once and merged. A chunk that fails leaves out only its documents; when every
 * chunk fails, the first error is thrown (the caller's query then shows nothing, as before).
 */
export async function countsInChunks<T>(ids: string[], ask: (chunk: string[]) => Promise<Record<string, T>>, size = COUNTS_PER_REQUEST): Promise<Record<string, T>> {
  const chunks = countChunks(ids, size)
  const settled = await Promise.allSettled(chunks.map(ask))
  const ok = settled.filter((r): r is PromiseFulfilledResult<Record<string, T>> => r.status === 'fulfilled')
  if (!ok.length && settled.length) throw (settled[0] as PromiseRejectedResult).reason
  return Object.assign({}, ...ok.map((r) => r.value)) as Record<string, T>
}
