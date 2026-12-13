// Server admin › Database & storage (2026-11-16): sizes of a directory tree (the data directory, local media). Symbolic links are not followed. At most `maxEntries` entries are visited; past that the totals are a
// lower bound and `truncated` is set. Children are kept two levels deep, the largest MAX_CHILDREN of each.
import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export interface SizeNode { name: string; kind: 'dir' | 'file'; bytes: number; files: number; children?: SizeNode[] }
export interface WalkResult { path: string; exists: boolean; bytes: number; files: number; truncated: boolean; children: SizeNode[]; ms: number }

const MAX_CHILDREN = 40
const KEEP_DEPTH = 2

export function walkSizes(root: string, maxEntries = 200_000): WalkResult {
  const t0 = performance.now()
  let seen = 0, truncated = false
  const visit = (path: string, name: string, depth: number): SizeNode | null => {
    if (seen >= maxEntries) { truncated = true; return null }
    seen++
    let st
    try { st = lstatSync(path) } catch { return null }
    if (st.isSymbolicLink()) return null
    if (!st.isDirectory()) return { name, kind: 'file', bytes: st.size, files: 1 }
    const node: SizeNode = { name, kind: 'dir', bytes: 0, files: 0 }
    let names: string[] = []
    try { names = readdirSync(path) } catch { return node }
    const kids: SizeNode[] = []
    for (const n of names) {
      const k = visit(join(path, n), n, depth + 1)
      if (!k) { if (truncated) break; continue }
      node.bytes += k.bytes; node.files += k.files
      if (depth < KEEP_DEPTH) kids.push(k)
    }
    if (depth < KEEP_DEPTH) node.children = kids.sort((a, b) => b.bytes - a.bytes).slice(0, MAX_CHILDREN).map((c) => (depth + 1 >= KEEP_DEPTH ? { ...c, children: undefined } : c))
    return node
  }
  let top: SizeNode | null = null
  try { lstatSync(root); top = visit(root, '', 0) } catch { /* missing */ }
  return { path: root, exists: !!top, bytes: top?.bytes ?? 0, files: top?.files ?? 0, truncated, children: top?.children ?? [], ms: Math.round(performance.now() - t0) }
}
