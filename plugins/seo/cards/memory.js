// What stays in memory between two cards, by size: a phone photo cut for a card is 100 KB, a logo 4 KB, so counting
// pieces says nothing about memory.

/** A cache of strings and buffers that holds at most `maxBytes`; the least recently used go first. */
export function byteCache(maxBytes) {
  const items = new Map()
  let bytes = 0
  const drop = (key) => { const v = items.get(key); if (v === undefined) return; bytes -= v.length; items.delete(key) }
  return {
    get(key) {
      const v = items.get(key)
      if (v !== undefined) { items.delete(key); items.set(key, v) }
      return v
    },
    set(key, value) {
      drop(key)
      if (value.length > maxBytes) return
      items.set(key, value); bytes += value.length
      for (const oldest of items.keys()) { if (bytes <= maxBytes) break; drop(oldest) }
    },
    clear() { items.clear(); bytes = 0 },
    state: () => ({ items: items.size, bytes }),
  }
}
