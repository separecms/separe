// What a settings form sends: only the values a person changed. The stored settings then never gain a default nobody
// chose, and a default that changes later still reaches the project. Only a relative import: node's test runner loads it.
import { isObj } from '../../../src/lib/json.ts'

type Values = Record<string, unknown>

/** The keys of `next` that differ from `before`, objects key by key (settings deep-merge); lists and values are whole. */
export function changedValues(next: Values, before: Values): Values {
  const out: Values = {}
  for (const [k, v] of Object.entries(next)) {
    const old = before[k]
    if (isObj(v) && isObj(old)) {
      const inner = changedValues(v, old)
      if (Object.keys(inner).length) out[k] = inner
    } else if (JSON.stringify(v) !== JSON.stringify(old)) out[k] = v
  }
  return out
}
