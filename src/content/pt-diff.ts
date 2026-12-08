// TES-482 (N4): a readable diff of Portable Text, for history. Blocks are matched by `_key` (by content when a block
// has no key), so an inserted paragraph shows as one added block instead of every later block changing. Inside a
// text block the diff is by word, with inline objects (mentions) as words of their own; marks and annotations that
// changed on unchanged text are listed separately. Object blocks (images, code, tables, synced blocks …) report which
// of their keys changed. Pure and import-free: the server (GET …/history/…/diff, MCP get_revision_diff) and the
// Studio's history view (alias @separecms/pt-diff) run the same code, and test/pt-diff.test.ts runs it under Node.

export type WordOp = { op: '=' | '+' | '-'; text: string }

export interface PtBlockDiff {
  /** moved: the block is in both versions at another position (it may also have changed: `changed`). */
  status: 'unchanged' | 'added' | 'removed' | 'changed' | 'moved'
  /** The block's `_key` ("#<index>" when it has none). */
  key: string
  /** The block's `_type`. */
  type: string
  /** What the block is, in words: paragraph, heading 2, bullet item, quote, image, code … */
  label: string
  /** A moved block whose content changed too. */
  changed?: boolean
  /** Text blocks (and code): the words of the old version against the new one. */
  words?: WordOp[]
  /** The style or list kind changed (e.g. paragraph → heading 2). */
  style?: { before: string; after: string }
  /** Unchanged text whose marks changed: the text and the marks added and removed (strong, em, link https://…). */
  marks?: { text: string; added: string[]; removed: string[] }[]
  /** Links and other annotations added or removed (described: "link https://…", "link doc:<id>"). */
  links?: { added: string[]; removed: string[] }
  /** Object blocks: the keys that changed. */
  fields?: string[]
  /** The diff's budget ran out: the block changed, without the words that did (review). */
  truncated?: boolean
  /** The block as it was (absent for added blocks) and as it is (absent for removed blocks). */
  before?: unknown
  after?: unknown
}

export interface PtDiff {
  blocks: PtBlockDiff[]
  added: number
  removed: number
  changed: number
  moved: number
  unchanged: number
  /** Some blocks are reported as changed without word detail: the document is too large to compare word by word. */
  truncated?: boolean
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const json = (v: unknown) => JSON.stringify(v ?? null)

/** Is this value Portable Text: an array that holds at least one text block? */
export function isPortableText(v: unknown): v is unknown[] {
  return Array.isArray(v) && v.some((b) => isObj(b) && b._type === 'block')
}

/** Cells of one LCS table beyond which a diff falls back (keeps a huge field from stalling a request). */
const MAX_CELLS = 4_000_000
/** Review: LCS cells for one whole diff (every block of a field together); past it, blocks report "changed" only. */
export const DIFF_BUDGET = 8_000_000

/** What one diff may still spend, and whether it ran out. */
export interface DiffBudget { left: number; truncated: boolean }
export const newBudget = (cells = DIFF_BUDGET): DiffBudget => ({ left: cells, truncated: false })

/** Longest common subsequence of two lists: the matched index pairs, in order. Null when the lists are too long or the budget is spent. */
function lcs<T>(a: T[], b: T[], eq: (x: T, y: T) => boolean, budget?: DiffBudget): [number, number][] | null {
  const n = a.length, m = b.length
  if (n * m > MAX_CELLS || (budget && n * m > budget.left)) { if (budget) budget.truncated = true; return null }
  if (budget) budget.left -= n * m
  const w = m + 1
  const t = new Uint32Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i * w + j] = eq(a[i], b[j]) ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1])
  const out: [number, number][] = []
  let i = 0, j = 0
  while (i < n && j < m) {
    if (eq(a[i], b[j])) { out.push([i, j]); i++; j++ }
    else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) i++
    else j++
  }
  return out
}

/** Words, runs of spaces and single punctuation marks: the units of a text diff. */
export function tokenize(text: string): string[] {
  return text.match(/\s+|[\p{L}\p{N}_'’-]+|[^\s\p{L}\p{N}_'’-]/gu) ?? []
}

/** A word diff of two token lists, neighbouring operations of the same kind merged. */
function diffTokens(a: string[], b: string[], budget?: DiffBudget): WordOp[] | null {
  const pairs = lcs(a, b, (x, y) => x === y, budget)
  if (!pairs && budget) return null
  const ops: WordOp[] = []
  const push = (op: WordOp['op'], text: string) => {
    if (!text) return
    const last = ops[ops.length - 1]
    if (last && last.op === op) last.text += text
    else ops.push({ op, text })
  }
  if (!pairs) { push('-', a.join('')); push('+', b.join('')); return ops }
  let i = 0, j = 0
  for (const [pi, pj] of pairs) {
    while (i < pi) push('-', a[i++])
    while (j < pj) push('+', b[j++])
    push('=', a[i]); i++; j++
  }
  while (i < a.length) push('-', a[i++])
  while (j < b.length) push('+', b[j++])
  // A space between two changed words reads better inside the change: "-old words- +new words+" instead of
  // "-old- +new- -words- +words+" (only when both sides change around it).
  return mergeSpaces(ops)
}

function mergeSpaces(ops: WordOp[]): WordOp[] {
  const out: WordOp[] = []
  let minus = '', plus = ''
  const flush = () => { if (minus) out.push({ op: '-', text: minus }); if (plus) out.push({ op: '+', text: plus }); minus = ''; plus = '' }
  for (let k = 0; k < ops.length; k++) {
    const o = ops[k]
    if (o.op === '-') { minus += o.text; continue }
    if (o.op === '+') { plus += o.text; continue }
    // A space between two replacements belongs to both sides: "[-old words-]{+new text+}", not four changes.
    if (minus && plus && /^\s+$/.test(o.text) && ops[k + 1] && ops[k + 1].op !== '=') { minus += o.text; plus += o.text; continue }
    flush()
    const last = out[out.length - 1]
    if (last && last.op === '=') last.text += o.text
    else out.push({ ...o })
  }
  flush()
  return slide(out)
}

/**
 * "{+,+} {+ferries +}" reads as two insertions; the same change written "{+, ferries+} " is one. When a space sits
 * between two changes of the same kind and the second ends with that space, the space moves after the change.
 */
function slide(ops: WordOp[]): WordOp[] {
  const out: WordOp[] = []
  for (const o of ops) {
    const a = out[out.length - 2], w = out[out.length - 1]
    if (o.op !== '=' && a && w && a.op === o.op && w.op === '=' && /^\s+$/.test(w.text) && o.text.endsWith(w.text)) {
      a.text += w.text + o.text.slice(0, -w.text.length)
      continue
    }
    const last = out[out.length - 1]
    if (last && last.op === o.op) last.text += o.text
    else out.push({ ...o })
  }
  return out
}

/** Word diff of two strings. */
export function diffWords(before: string, after: string): WordOp[] {
  return diffTokens(tokenize(before), tokenize(after))!
}

/** An inline object of a text block, in words: "@doc:<id>", "@user:<id>", "[<type>]". */
export function describeInline(o: Obj): string {
  if (o._type === 'mention') {
    if (typeof o._ref === 'string') return `@doc:${o._ref}${typeof o.block === 'string' ? `#${o.block}` : ''}`
    if ('user' in o) return `@user:${typeof o.user === 'string' ? o.user : '?'}`
  }
  return `[${String(o._type ?? 'object')}]`
}

/** An annotation (a mark definition), in words: "link https://…", "link doc:<id>", "<type>". */
export function describeAnnotation(d: Obj): string {
  if (d._type === 'link') {
    const ref = isObj(d.reference) && typeof d.reference._ref === 'string' ? d.reference._ref : undefined
    if (d.kind === 'internal' || ref) return `link doc:${ref ?? '?'}${typeof d.block === 'string' ? `#${d.block}` : ''}`
    return `link ${typeof d.href === 'string' ? d.href : ''}`.trim()
  }
  return String(d._type ?? 'annotation')
}

/** A block's label: paragraph, heading 2, quote, bullet item, numbered item; the `_type` of object blocks. */
export function blockLabel(b: unknown): string {
  if (!isObj(b)) return 'value'
  if (b._type !== 'block') return String(b._type ?? 'object')
  if (b.listItem === 'bullet') return 'bullet item'
  if (b.listItem === 'number') return 'numbered item'
  const s = typeof b.style === 'string' ? b.style : 'normal'
  if (s === 'normal') return 'paragraph'
  if (s === 'blockquote') return 'quote'
  const h = /^h([1-6])$/.exec(s)
  return h ? `heading ${h[1]}` : s
}

/** The plain text of a block (inline objects as their description in ⟦ ⟧). */
export function blockText(b: unknown): string {
  if (!isObj(b)) return ''
  if (b._type !== 'block') return typeof b.code === 'string' ? b.code : typeof b.text === 'string' ? b.text : ''
  return (Array.isArray(b.children) ? b.children : []).map((c) => (isObj(c) ? (c._type === 'span' || typeof c.text === 'string' ? String(c.text ?? '') : `⟦${describeInline(c)}⟧`) : '')).join('')
}

/** The tokens of a text block: words of the spans, one token per inline object. */
function blockTokens(b: Obj): string[] {
  if (b._type !== 'block') return tokenize(blockText(b))
  const out: string[] = []
  for (const c of Array.isArray(b.children) ? b.children : []) {
    if (!isObj(c)) continue
    if (c._type === 'span' || typeof c.text === 'string') out.push(...tokenize(String(c.text ?? '')))
    else out.push(`⟦${describeInline(c)}⟧`)
  }
  return out
}

/** Per character of a text block's spans: its marks, annotations described ("strong", "link https://…"). */
function charMarks(b: Obj): string[][] {
  const defs = new Map<string, Obj>()
  for (const d of Array.isArray(b.markDefs) ? b.markDefs : []) if (isObj(d) && typeof d._key === 'string') defs.set(d._key, d)
  const out: string[][] = []
  for (const c of Array.isArray(b.children) ? b.children : []) {
    if (!isObj(c)) continue
    if (!(c._type === 'span' || typeof c.text === 'string')) { out.push([]); continue }
    const marks = (Array.isArray(c.marks) ? c.marks : []).map((m) => { const d = defs.get(String(m)); return d ? describeAnnotation(d) : String(m) }).sort()
    for (let i = 0; i < String(c.text ?? '').length; i++) out.push(marks)
  }
  return out
}

/** The annotations a text block uses, described. */
function annotations(b: Obj): string[] {
  const used = new Set<string>()
  for (const c of Array.isArray(b.children) ? b.children : []) if (isObj(c) && Array.isArray(c.marks)) for (const m of c.marks) used.add(String(m))
  const out = new Set<string>()
  for (const d of Array.isArray(b.markDefs) ? b.markDefs : []) if (isObj(d) && used.has(String(d._key))) out.add(describeAnnotation(d))
  return [...out]
}

const MAX_MARK_RUNS = 20

/** Marks that changed on text that did not (the same plain text in both versions). */
function markChanges(before: Obj, after: Obj): PtBlockDiff['marks'] {
  const a = charMarks(before), b = charMarks(after)
  if (a.length !== b.length) return undefined
  const runs: { text: string; added: string[]; removed: string[]; sig: string }[] = []
  let cur: { text: string; added: string[]; removed: string[]; sig: string } | null = null
  // Inline objects take one slot in charMarks but no character of the span text: walk the spans' characters only.
  const chars = [...(Array.isArray(before.children) ? before.children : [])].flatMap((c) => (isObj(c) && (c._type === 'span' || typeof c.text === 'string') ? [...String(c.text ?? '')] : ['']))
  for (let i = 0; i < a.length; i++) {
    const added = b[i].filter((m) => !a[i].includes(m)), removed = a[i].filter((m) => !b[i].includes(m))
    const sig = added.length || removed.length ? `${added.join(',')}|${removed.join(',')}` : ''
    if (!sig) { if (cur) { runs.push(cur); cur = null } continue }
    if (cur && cur.sig === sig) cur.text += chars[i] ?? ''
    else { if (cur) runs.push(cur); cur = { text: chars[i] ?? '', added, removed, sig } }
  }
  if (cur) runs.push(cur)
  return runs.length ? runs.slice(0, MAX_MARK_RUNS).map(({ sig: _s, ...r }) => r) : undefined
}

/** Where two versions of one block differ. Undefined when they are the same. */
function blockChanges(before: Obj, after: Obj, budget: DiffBudget): Omit<PtBlockDiff, 'status' | 'key' | 'type' | 'label'> | undefined {
  if (json(before) === json(after)) return undefined
  const out: Omit<PtBlockDiff, 'status' | 'key' | 'type' | 'label'> = {}
  if (before._type === 'block' && after._type === 'block') {
    const la = blockLabel(before), lb = blockLabel(after)
    const level = (b: Obj) => (typeof b.level === 'number' && b.level > 1 ? ` (level ${b.level})` : '')
    if (la + level(before) !== lb + level(after)) out.style = { before: la + level(before), after: lb + level(after) }
    const ta = blockText(before), tb = blockText(after)
    if (ta !== tb) { const w = diffTokens(blockTokens(before), blockTokens(after), budget); if (w) out.words = w; else out.truncated = true }
    else {
      const m = markChanges(before, after)
      if (m) out.marks = m
    }
    const aa = annotations(before), ab = annotations(after)
    const added = ab.filter((x) => !aa.includes(x)), removed = aa.filter((x) => !ab.includes(x))
    if (added.length || removed.length) out.links = { added, removed }
    // Only keys changed (a new _key on a span, markDefs renamed): nothing a reader sees.
    return out
  }
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => k !== '_key' && json(before[k]) !== json(after[k]))
  if (keys.length) out.fields = keys
  if (typeof before.code === 'string' && typeof after.code === 'string' && before.code !== after.code) { const w = diffTokens(tokenize(before.code), tokenize(after.code), budget); if (w) out.words = w; else out.truncated = true }
  return out
}

/** The key a block is matched by: its `_key`, else its content. */
function matchKeys(blocks: unknown[]): string[] {
  const seen = new Map<string, number>()
  return blocks.map((b) => {
    const k = isObj(b) && typeof b._key === 'string' && b._key ? `k:${b._key}` : `c:${json(b)}`
    const n = seen.get(k) ?? 0
    seen.set(k, n + 1)
    return n ? `${k}\u0000${n}` : k
  })
}

/** The block-level diff of two Portable Text values (either may be missing). */
export function diffPortableText(beforeValue: unknown, afterValue: unknown): PtDiff {
  const before = Array.isArray(beforeValue) ? beforeValue : []
  const after = Array.isArray(afterValue) ? afterValue : []
  const ka = matchKeys(before), kb = matchKeys(after)
  const budget = newBudget()
  const pairs = lcs(ka, kb, (x, y) => x === y, budget) ?? greedy(ka, kb)
  const inA = new Set(pairs.map((p) => p[0])), inB = new Set(pairs.map((p) => p[1]))
  const posA = new Map(ka.map((k, i) => [k, i])), posB = new Map(kb.map((k, i) => [k, i]))
  const keyOf = (b: unknown, i: number) => (isObj(b) && typeof b._key === 'string' && b._key ? b._key : `#${i}`)
  const typeOf = (b: unknown) => (isObj(b) ? String(b._type ?? 'object') : typeof b)
  const out: PtBlockDiff[] = []
  const d: PtDiff = { blocks: out, added: 0, removed: 0, changed: 0, moved: 0, unchanged: 0 }
  const text = (b: unknown) => (isObj(b) && b._type === 'block' ? blockText(b) : '')
  let i = 0, j = 0
  while (i < before.length || j < after.length) {
    if (i < before.length && !inA.has(i)) {
      // Moved blocks are reported once, where they are now.
      if (!posB.has(ka[i])) { out.push({ status: 'removed', key: keyOf(before[i], i), type: typeOf(before[i]), label: blockLabel(before[i]), before: before[i], ...(text(before[i]) ? { words: [{ op: '-', text: text(before[i]) }] } : {}) }); d.removed++ }
      i++
      continue
    }
    if (j < after.length && !inB.has(j)) {
      const from = posA.get(kb[j])
      if (from !== undefined) {
        const ch = isObj(before[from]) && isObj(after[j]) ? blockChanges(before[from] as Obj, after[j] as Obj, budget) : json(before[from]) === json(after[j]) ? undefined : {}
        out.push({ status: 'moved', key: keyOf(after[j], j), type: typeOf(after[j]), label: blockLabel(after[j]), before: before[from], after: after[j], ...(ch ? { changed: true, ...ch } : {}) })
        d.moved++
      } else {
        out.push({ status: 'added', key: keyOf(after[j], j), type: typeOf(after[j]), label: blockLabel(after[j]), after: after[j], ...(text(after[j]) ? { words: [{ op: '+', text: text(after[j]) }] } : {}) })
        d.added++
      }
      j++
      continue
    }
    if (i >= before.length || j >= after.length) break
    const a = before[i], b = after[j]
    const ch = isObj(a) && isObj(b) ? blockChanges(a, b, budget) : json(a) === json(b) ? undefined : {}
    if (ch) { out.push({ status: 'changed', key: keyOf(b, j), type: typeOf(b), label: blockLabel(b), before: a, after: b, ...ch }); d.changed++ }
    else { out.push({ status: 'unchanged', key: keyOf(b, j), type: typeOf(b), label: blockLabel(b), before: a, after: b }); d.unchanged++ }
    i++; j++
  }
  if (budget.truncated) d.truncated = true
  return d
}

/** Too many blocks for the LCS: keys matched in order (each after-block to the next unmatched before-block with its key). */
function greedy(a: string[], b: string[]): [number, number][] {
  const at = new Map<string, number>()
  a.forEach((k, i) => { if (!at.has(k)) at.set(k, i) })
  const out: [number, number][] = []
  let last = -1
  b.forEach((k, j) => { const i = at.get(k); if (i !== undefined && i > last) { out.push([i, j]); last = i } })
  return out
}

/** Unchanged text longer than this is cut in the text form, keeping its ends. */
const CONTEXT = 40

function cut(text: string, first: boolean, last: boolean): string {
  if (text.length <= CONTEXT * 2 + 3) return text
  if (first) return `…${text.slice(-CONTEXT)}`
  if (last) return `${text.slice(0, CONTEXT)}…`
  return `${text.slice(0, CONTEXT)}…${text.slice(-CONTEXT)}`
}

/** A word diff in the git word-diff style: [-removed-] {+added+}, long unchanged runs shortened. */
export function wordsToText(words: WordOp[]): string {
  return words.map((w, k) => (w.op === '=' ? cut(w.text, k === 0, k === words.length - 1) : w.op === '-' ? `[-${w.text}-]` : `{+${w.text}+}`)).join('').replace(/\n/g, '⏎')
}

const SIGN: Record<PtBlockDiff['status'], string> = { added: '+', removed: '-', changed: '~', moved: '↕', unchanged: ' ' }

/** One changed block as a line of text (null for unchanged blocks). */
export function blockDiffLine(b: PtBlockDiff): string | null {
  if (b.status === 'unchanged') return null
  const head = `${SIGN[b.status]} ${b.label} [${b.key}]`
  const parts: string[] = []
  if (b.status === 'moved') parts.push('moved')
  if (b.style) parts.push(`${b.style.before} → ${b.style.after}`)
  if (b.words) parts.push(wordsToText(b.status === 'added' || b.status === 'removed' ? b.words.map((w) => ({ ...w, op: '=' as const })) : b.words))
  if (b.marks) parts.push(`marks ${b.marks.map((m) => `"${m.text}" ${[...m.added.map((x) => `+${x}`), ...m.removed.map((x) => `-${x}`)].join(' ')}`).join('; ')}`)
  if (b.links) parts.push([...b.links.added.map((x) => `+${x}`), ...b.links.removed.map((x) => `-${x}`)].join(' '))
  if (b.fields && !b.words) parts.push(`changed: ${b.fields.join(', ')}`)
  if (b.truncated) parts.push('too large to compare word by word')
  return parts.length ? `${head}: ${parts.join(' · ')}` : head
}

/** A compact text form of a Portable Text diff for agents and logs: a summary line and one line per changed block. */
export function ptDiffToText(d: PtDiff, opts: { maxLines?: number } = {}): string {
  const lines = d.blocks.map(blockDiffLine).filter((l): l is string => !!l)
  const max = opts.maxLines ?? 200
  const counts = [d.added && `${d.added} added`, d.removed && `${d.removed} removed`, d.changed && `${d.changed} changed`, d.moved && `${d.moved} moved`].filter(Boolean).join(', ') || 'no change'
  return [`blocks: ${counts}`, ...lines.slice(0, max), ...(lines.length > max ? [`… ${lines.length - max} more changed blocks`] : [])].join('\n')
}
