// The two JSON helpers the client CLI needs. The server has its own in src/lib/json.ts (the Studio bundles that file,
// so it imports nothing); keep stableStringify's key order the same in both: `separe schema pull` must write the same
// JSON from the client and from the server CLI (test/cli-client.test.ts).
export type Obj = Record<string, unknown>
export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Stable stringify with sorted keys (ETags, `separe schema pull`). */
export function stableStringify(v: unknown, indent = 0): string {
  const sort = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(sort)
    if (isObj(x)) {
      const out: Obj = {}
      for (const k of Object.keys(x).sort((a, b) => (a.startsWith('_') === b.startsWith('_') ? a.localeCompare(b) : a.startsWith('_') ? -1 : 1))) out[k] = sort(x[k])
      return out
    }
    return x
  }
  return JSON.stringify(sort(v), null, indent)
}
