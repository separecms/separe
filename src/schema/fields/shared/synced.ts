// 0.93 (TES-482): Unsync a synced block, as in Notion: the block's place in the page gets a copy of the original's
// blocks, which are the page's own from then on (the original and the other pages that show it are unchanged). The
// Studio (the synced block's Unsync) and MCP unsync_block make the same copy with this function.
// Docs: docs/guides/notion-style-pages/connected-pages.md#unsync.

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * A copy of an original's blocks to put in a page: each top-level block with a new `_key` from `newKey` (keys inside a
 * block are only unique within it and stay, so marks keep their link definitions), every other value as it is. Values
 * that are not blocks of rich text (no `_type`) are left out.
 */
export function unsyncedBlocks(blocks: unknown, newKey: () => string): Obj[] {
  if (!Array.isArray(blocks)) return []
  return blocks.filter((b): b is Obj => isObj(b) && typeof b._type === 'string').map((b) => ({ ...(JSON.parse(JSON.stringify(b)) as Obj), _key: newKey() }))
}
