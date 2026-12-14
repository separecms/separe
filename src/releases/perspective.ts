// TES-010: release perspectives. Client input (`release:<id>`, `"<id>,drafts"`, `["<id>", "drafts"]`) is parsed into one
// canonical string (`release:<id>[,<id>…][,drafts]`), and a release view lays version documents over a base view.
import type { Perspective } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'

export const RELEASE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const MAX_STACK = 10
const HINT = 'perspective: "published", "drafts", "raw", "release:<id>" (the release over published), or a stack such as ["<id>", "drafts"] / "<id>,drafts" (first release on top)'

export const isReleasePerspective = (p: string): p is `release:${string}` => p.startsWith('release:')

/** The releases of a release perspective (top of the stack first) and whether drafts sit between them and published. */
export function releaseStack(p: `release:${string}`): { ids: string[]; drafts: boolean } {
  const parts = p.slice(8).split(',')
  const drafts = parts.at(-1) === 'drafts'
  return { ids: drafts ? parts.slice(0, -1) : parts, drafts }
}

/** Parse a perspective from a query string, JSON body or MCP argument. `undefined` gives `fallback`. */
export function parsePerspective(input: unknown, fallback: Perspective = 'published'): Perspective {
  if (input === undefined || input === null || input === '') return fallback
  let items: unknown[]
  if (Array.isArray(input)) items = input
  else if (typeof input === 'string') {
    if (input === 'published' || input === 'drafts' || input === 'raw') return input
    items = (input.startsWith('release:') && !input.includes(',') ? [input] : input.split(',')).map((s) => s.trim())
  } else throw new SepareError(400, 'bad_request', 'perspective must be a string or an array of strings', { hint: HINT })
  const ids: string[] = []
  let drafts = false
  items.forEach((raw, i) => {
    if (typeof raw !== 'string') throw new SepareError(400, 'bad_request', 'perspective stack entries must be strings', { hint: HINT })
    if (raw === 'drafts') { drafts = true; return }
    if (raw === 'published') {
      if (i !== items.length - 1) throw new SepareError(400, 'bad_request', '"published" can only be the last (bottom) entry of a perspective stack', { hint: HINT })
      return
    }
    if (raw === 'raw') throw new SepareError(400, 'bad_request', '"raw" cannot be part of a perspective stack', { hint: HINT })
    if (drafts) throw new SepareError(400, 'bad_request', '"drafts" must come after the releases in a perspective stack', { hint: HINT })
    const id = raw.replace(/^release:/, '')
    if (!RELEASE_ID.test(id)) throw new SepareError(400, 'bad_request', `Invalid perspective "${raw}"`, { hint: HINT })
    if (!ids.includes(id)) ids.push(id)
  })
  if (!ids.length) return drafts ? 'drafts' : 'published'
  if (ids.length > MAX_STACK) throw new SepareError(400, 'bad_request', `A perspective stack holds at most ${MAX_STACK} releases`, { hint: HINT })
  return `release:${ids.join(',')}${drafts ? ',drafts' : ''}`
}

// TES-757: the release overlay lives with the other views that follow a write (src/query/views.ts).
export { overlayView } from '../query/views.ts'
