// TES-545: the versions of a file. A replace makes a new asset that records the one it replaced (`replaces`); the old
// one records the new one (`replacedBy`, `replacedAt`). The chain is followed with these links only, and every walk is
// bounded (MAX_VERSIONS, a visited set), so a broken or cyclic chain can never hang a request. No imports from the
// server: the library, the asset delete (src/server/context.ts) and the file moves (./follow.ts) share it.
import type { Doc } from '../query/index.ts'

/** How many versions of a file a walk follows. */
export const MAX_VERSIONS = 50
const ASSET = /^separe\.(image|file)Asset$/

type Get = (id: string) => Doc | undefined
const asset = (get: Get, id: unknown): Doc | undefined => { if (typeof id !== 'string') return undefined; const d = get(id); return d && ASSET.test(d._type) ? d : undefined }

/** The file in use of `d`'s chain: `replacedBy` followed while it names an existing asset. */
export function headOf(get: Get, d: Doc): Doc {
  let head = d
  const seen = new Set([d._id])
  while (seen.size < MAX_VERSIONS) {
    const next = asset(get, head.replacedBy)
    if (!next || seen.has(next._id)) break
    seen.add(next._id)
    head = next
  }
  return head
}

/**
 * The ids of a chain from the file in use back: the head, then each file it replaced. A version that no longer exists
 * ends the list (what it replaced is not known any more).
 */
export function chainIds(get: Get, d: Doc): string[] {
  const out: string[] = []
  let id: unknown = headOf(get, d)._id
  while (typeof id === 'string' && !out.includes(id) && out.length < MAX_VERSIONS) {
    out.push(id)
    const v = asset(get, id)
    if (!v) break
    id = v.replaces
  }
  return out
}

/** The earlier versions of `d` that still exist (oldest last), when `d` is the file in use; none otherwise. */
export function earlierVersions(get: Get, d: Doc): Doc[] {
  if (asset(get, d.replacedBy)) return []
  return chainIds(get, d).slice(1).flatMap((id) => asset(get, id) ?? [])
}

/**
 * The link edits that keep a chain whole when `d` goes away: the newer neighbour now replaces the older one, and the
 * older one is replaced by the newer one. Returns the changed neighbours (copies), to store with the delete.
 */
export function repairChain(get: Get, d: Doc): Doc[] {
  const newer = asset(get, d.replacedBy), older = asset(get, d.replaces)
  const out: Doc[] = []
  if (newer && newer.replaces === d._id) {
    const n = { ...newer } as Doc
    if (older) n.replaces = older._id; else delete n.replaces
    out.push(n)
  }
  if (older && older.replacedBy === d._id) {
    const o = { ...older } as Doc
    if (newer) o.replacedBy = newer._id; else { delete o.replacedBy; delete o.replacedAt }
    out.push(o)
  }
  return out
}

/** The ids of every earlier version in `docs` (assets reachable through `replaces` from a file in use). */
export function versionIds(docs: Iterable<Doc>, get: Get): Set<string> {
  const out = new Set<string>()
  for (const d of docs) {
    if (asset(get, d.replacedBy)) continue // not a file in use
    for (const id of chainIds(get, d).slice(1)) out.add(id)
  }
  return out
}
