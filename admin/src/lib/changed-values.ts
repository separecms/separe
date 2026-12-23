// What a settings form sends: only the values a person changed. The stored settings then never gain a default nobody
// chose, and a default that changes later still reaches the project. No imports: node's test runner loads it.
type Values = Record<string, unknown>
const isObject = (v: unknown): v is Values => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The keys of `next` that differ from `before`, objects key by key (settings deep-merge); lists and values are whole. */
export function changedValues(next: Values, before: Values): Values {
  const out: Values = {}
  for (const [k, v] of Object.entries(next)) {
    const old = before[k]
    if (isObject(v) && isObject(old)) {
      const inner = changedValues(v, old)
      if (Object.keys(inner).length) out[k] = inner
    } else if (JSON.stringify(v) !== JSON.stringify(old)) out[k] = v
  }
  return out
}
