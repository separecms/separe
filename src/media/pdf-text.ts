// TES-815: the text of a PDF, for a model that does not read PDF files natively (the assistant's attachments). A
// read-only scan like src/media/pdf.ts, nothing is executed: the objects (also inside FlateDecode object streams), each
// page's content streams in order, the text-showing operators (Tj, TJ, ', ") and each font's ToUnicode map, so text in
// embedded and subset fonts (Identity-H) decodes to Unicode. Simple fonts without a map read as Windows-1252.
//
// It is a best effort, not a layout engine: lines follow the text positioning operators, words the TJ spacing, and a
// scanned PDF (images only), an encrypted one or one whose fonts have no Unicode map gives no text (null), so the
// caller says so instead of sending nothing.
//
// Bounded: at most MAX_INFLATE bytes are inflated in all, MAX_OBJECTS objects are read, every scan is linear, and the
// output stops at maxChars.
import { inflateSync } from 'node:zlib'

const MAX_INFLATE = 48 * 1048576
const MAX_STREAM = 8 * 1048576
const MAX_OBJECTS = 100_000
const MAX_PAGES = 2_000

export interface PdfText {
  /** The text, pages separated by a blank line. */
  text: string
  /** Pages read (the page count when the page tree was found). */
  pages: number
  /** The text stopped at maxChars. */
  truncated: boolean
  /** TES-763: the text of each page read, in order (an empty string for a page without text); one entry when the file had no page tree. */
  pageTexts: string[]
}

interface Obj { dict: string; body: string; data?: Buffer | null; raw?: { start: number; end: number; filter: string } }
interface Font { map: Map<number, string> | null; bytes: 1 | 2 }

/** The text of a PDF, or null when it has none Separe can read (encrypted, scanned, fonts without a Unicode map). */
export function pdfText(buf: Uint8Array, o: { maxChars?: number } = {}): PdfText | null {
  const maxChars = o.maxChars ?? 200_000
  const all = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength)
  const src = all.toString('latin1')
  if (/\/Encrypt\s+\d+\s+\d+\s+R/.test(src) || /\/Encrypt\s*<</.test(src)) return null
  const doc = new PdfObjects(all, src)
  const out: string[] = []
  const pageTexts: string[] = []
  let size = 0, truncated = false, pages = 0
  const add = (t: string): string => {
    if (truncated) return ''
    if (size + t.length > maxChars) { const cut = t.slice(0, maxChars - size); out.push(cut); size = maxChars; truncated = true; return cut }
    out.push(t); size += t.length
    return t
  }
  const pageList = doc.pages()
  if (pageList.length) {
    for (const p of pageList.slice(0, MAX_PAGES)) {
      if (truncated) break
      pages++
      const fonts = doc.fontsOf(p)
      const text = showText(doc.contentsOf(p), fonts).trim()
      pageTexts.push(text ? add(`${pages > 1 && size ? '\n\n' : ''}${text}`).trim() : '')
    }
  } else {
    // No page tree found (a damaged file): every content-like stream, with every font map known.
    const fonts = doc.allFonts()
    for (const obj of doc.streams()) {
      if (truncated) break
      const data = doc.data(obj)
      if (!data || !/\bBT\b/.test(data.subarray(0, 4096).toString('latin1'))) continue
      const text = showText(data.toString('latin1'), fonts).trim()
      if (text) add(`${size ? '\n\n' : ''}${text}`)
    }
  }
  const text = out.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  const letters = text.replace(/\s/g, '')
  if (letters.length < 20) return null
  // Mostly control or replacement characters: the fonts' codes did not decode to text.
  const bad = (letters.match(/[\u0000-\u001f�-]/g) ?? []).length
  if (bad / letters.length > 0.3) return null
  // Without a page tree the whole text is one page.
  const perPage = pageList.length ? pageTexts.map((t) => t.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n')) : [text]
  return { text, pages: pages || 1, truncated, pageTexts: perPage }
}

/** The objects of a PDF by number (the last definition wins, as in incremental updates), read lazily. */
class PdfObjects {
  #all: Buffer
  #src: string
  #objs = new Map<number, Obj>()
  #inflated = 0
  #fonts = new Map<number, Font>()
  constructor(all: Buffer, src: string) {
    this.#all = all
    this.#src = src
    let n = 0
    const re = /(\d+)\s+\d+\s+obj\b/g
    let m: RegExpExecArray | null
    let cursor = 0
    while ((m = re.exec(src)) && n++ < MAX_OBJECTS) {
      if (m.index < cursor) continue
      const start = m.index + m[0].length
      const end0 = src.indexOf('endobj', start)
      const end = end0 < 0 ? src.length : end0
      let body = src.slice(start, Math.min(end, start + 65_536))
      const obj: Obj = { dict: '', body }
      const lt = body.indexOf('<<')
      if (lt >= 0 && body.slice(0, lt).trim() === '') {
        const d = dictFrom(src, start + lt)
        if (d) {
          obj.dict = src.slice(start + lt, d)
          // A stream: its data follows the dictionary (its /Length, else up to endstream).
          let s = d
          while (s < src.length && /\s/.test(src[s])) s++
          if (src.startsWith('stream', s)) {
            let ds = s + 6
            if (src[ds] === '\r') ds++
            if (src[ds] === '\n') ds++
            const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(obj.dict)
            let de = len ? ds + Number(len[1]) : -1
            if (de < 0 || de > all.length || !src.startsWith('endstream', skipSpace(src, de))) {
              const es = src.indexOf('endstream', ds)
              de = es < 0 ? Math.min(all.length, ds + MAX_STREAM) : es
            }
            const filter = /\/Filter\s*\[?\s*\/(\w+)/.exec(obj.dict)?.[1] ?? ''
            obj.raw = { start: ds, end: de, filter }
            body = obj.dict
            obj.body = body
            const es2 = src.indexOf('endobj', de)
            cursor = es2 < 0 ? de : es2
          }
        }
      }
      this.#objs.set(Number(m[1]), obj)
    }
    // Objects inside object streams (PDF 1.5+): no streams of their own, so read now.
    for (const [, o] of [...this.#objs]) {
      if (!o.raw || !/\/Type\s*\/ObjStm\b/.test(o.dict)) continue
      const data = this.data(o)
      if (!data) continue
      const text = data.toString('latin1')
      const count = Number(/\/N\s+(\d+)/.exec(o.dict)?.[1] ?? 0)
      const first = Number(/\/First\s+(\d+)/.exec(o.dict)?.[1] ?? 0)
      const head = text.slice(0, first).trim().split(/\s+/).map(Number)
      for (let i = 0; i < Math.min(count, head.length / 2); i++) {
        const num = head[i * 2], off = head[i * 2 + 1], next = i + 1 < count ? head[i * 2 + 3] : text.length - first
        if (!Number.isFinite(num) || !Number.isFinite(off) || this.#objs.has(num)) continue
        const body = text.slice(first + off, first + (Number.isFinite(next) ? next : text.length - first)).trim()
        const lt = body.indexOf('<<')
        const d = lt === 0 ? dictFrom(body, 0) : null
        this.#objs.set(num, { dict: d ? body.slice(0, d) : '', body })
      }
    }
  }

  get(num: number): Obj | undefined { return this.#objs.get(num) }

  /** The decoded data of a stream object (FlateDecode or none), or null (other filters, over the budget). */
  data(o: Obj): Buffer | null {
    if (o.data !== undefined) return o.data
    o.data = null
    if (!o.raw || o.raw.end <= o.raw.start) return null
    const bytes = this.#all.subarray(o.raw.start, o.raw.end)
    if (!o.raw.filter) { o.data = bytes; return bytes }
    if (o.raw.filter !== 'FlateDecode' || this.#inflated >= MAX_INFLATE) return null
    try {
      const out = inflateSync(bytes, { maxOutputLength: Math.max(1, Math.min(MAX_STREAM, MAX_INFLATE - this.#inflated)) })
      this.#inflated += out.byteLength
      o.data = out
    } catch (e) {
      // A truncated or damaged stream: what inflated before the error is lost; count the budget anyway.
      if ((e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') this.#inflated = MAX_INFLATE
    }
    return o.data
  }

  streams(): Obj[] { return [...this.#objs.values()].filter((o) => o.raw && !/\/Type\s*\/(ObjStm|XRef|XObject)\b/.test(o.dict) && !/\/Length1\b|\/Subtype\s*\/Image\b/.test(o.dict)) }

  /** The page objects in document order (the page tree from the catalog, else every /Type /Page object). */
  pages(): Obj[] {
    const root = refOf(this.#src.slice(Math.max(0, this.#src.length - 65_536)), 'Root') ?? [...this.#objs.entries()].find(([, o]) => /\/Type\s*\/Catalog\b/.test(o.dict))?.[0]
    const tree = root !== undefined ? refOf(this.get(root)?.dict ?? '', 'Pages') : undefined
    const out: Obj[] = []
    const seen = new Set<number>()
    const walk = (num: number, depth: number) => {
      if (seen.has(num) || depth > 32 || out.length >= MAX_PAGES) return
      seen.add(num)
      const o = this.get(num)
      if (!o) return
      if (/\/Type\s*\/Pages\b/.test(o.dict)) { for (const k of refsIn(arrayOf(o.dict, 'Kids') ?? '')) walk(k, depth + 1) }
      else if (/\/Type\s*\/Page\b/.test(o.dict)) out.push(o)
    }
    if (tree !== undefined) walk(tree, 0)
    if (out.length) return out
    return [...this.#objs.values()].filter((o) => /\/Type\s*\/Page(?![a-zA-Z])/.test(o.dict)).slice(0, MAX_PAGES)
  }

  /** A dictionary value: an inline << … >> or a reference to an object holding one. */
  #dictValue(dict: string, key: string): string | null {
    const inline = new RegExp(`/${key}\\s*<<`).exec(dict)
    if (inline) { const s = dict.indexOf('<<', inline.index); const e = dictFrom(dict, s); return e ? dict.slice(s, e) : null }
    const r = refOf(dict, key)
    return r !== undefined ? this.get(r)?.dict || this.get(r)?.body || null : null
  }

  /** The content of a page: its /Contents streams in order. */
  contentsOf(page: Obj): string {
    const one = refOf(page.dict, 'Contents')
    let refs: number[] = []
    if (one !== undefined) {
      const target = this.get(one)
      refs = target && !target.raw && target.body.trim().startsWith('[') ? refsIn(target.body) : [one]
    } else refs = refsIn(arrayOf(page.dict, 'Contents') ?? '')
    return refs.map((r) => { const o = this.get(r); const d = o ? this.data(o) : null; return d ? d.toString('latin1') : '' }).join('\n')
  }

  /** The fonts of a page by resource name (its /Resources, else the nearest parent's). */
  fontsOf(page: Obj): Map<string, Font> {
    let node: Obj | undefined = page
    let res: string | null = null
    for (let i = 0; node && i < 32 && !res; i++) {
      res = this.#dictValue(node.dict, 'Resources')
      const parent = refOf(node.dict, 'Parent')
      node = res || parent === undefined ? undefined : this.get(parent)
    }
    const fonts = new Map<string, Font>()
    const fd = res ? this.#dictValue(res, 'Font') : null
    if (!fd) return fonts
    for (const m of fd.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g)) fonts.set(m[1], this.font(Number(m[2])))
    return fonts
  }

  /** Every font with a Unicode map (for a file without a page tree), by its resource names on any page. */
  allFonts(): Map<string, Font> {
    const fonts = new Map<string, Font>()
    for (const o of this.#objs.values()) {
      if (!/\/Font\s*<</.test(o.dict) && !/\/Font\s+\d+\s+\d+\s+R/.test(o.dict)) continue
      const fd = this.#dictValue(o.dict, 'Font')
      for (const m of (fd ?? '').matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g)) if (!fonts.has(m[1])) fonts.set(m[1], this.font(Number(m[2])))
    }
    return fonts
  }

  /** A font object: its ToUnicode map and code length (two bytes for Type0 fonts). */
  font(num: number): Font {
    const known = this.#fonts.get(num)
    if (known) return known
    const o = this.get(num)
    const dict = o?.dict ?? ''
    const type0 = /\/Subtype\s*\/Type0\b/.test(dict)
    const tu = refOf(dict, 'ToUnicode')
    const cm = tu !== undefined ? this.get(tu) : undefined
    const data = cm ? this.data(cm) : null
    const parsed = data ? parseCMap(data.toString('latin1')) : null
    const f: Font = { map: parsed?.map ?? null, bytes: parsed?.bytes ?? (type0 ? 2 : 1) }
    this.#fonts.set(num, f)
    return f
  }
}

const skipSpace = (s: string, i: number) => { while (i < s.length && /\s/.test(s[i])) i++; return i }

/** Where the dictionary that opens at `start` (<<) ends (after its >>), or null; strings inside are skipped. */
function dictFrom(s: string, start: number): number | null {
  let depth = 0
  const high = Math.min(s.length, start + 200_000)
  for (let i = start; i < high; i++) {
    const c = s[i]
    if (c === '(') { i = endOfLiteral(s, i) - 1; continue }
    if (c === '<' && s[i + 1] === '<') { depth++; i++; continue }
    if (c === '>' && s[i + 1] === '>') { depth--; i++; if (depth === 0) return i + 1; continue }
  }
  return null
}
/** The index after the literal string that opens at `i` ("(" with nesting and escapes). */
function endOfLiteral(s: string, i: number): number {
  let depth = 0
  for (; i < s.length; i++) {
    const c = s[i]
    if (c === '\\') { i++; continue }
    if (c === '(') depth++
    else if (c === ')' && --depth === 0) return i + 1
  }
  return s.length
}
const refOf = (dict: string, key: string): number | undefined => { const m = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R`).exec(dict); return m ? Number(m[1]) : undefined }
const arrayOf = (dict: string, key: string): string | null => { const m = new RegExp(`/${key}\\s*\\[([^\\]]*)\\]`).exec(dict); return m ? m[1] : null }
const refsIn = (s: string): number[] => [...s.matchAll(/(\d+)\s+\d+\s+R/g)].map((m) => Number(m[1]))

/** A ToUnicode CMap: code → text (bfchar and bfrange), and the code length in bytes. */
export function parseCMap(text: string): { map: Map<number, string>; bytes: 1 | 2 } | null {
  const map = new Map<number, string>()
  const hexText = (h: string) => {
    const clean = h.replace(/[^0-9a-f]/gi, '')
    const units: number[] = []
    for (let i = 0; i + 4 <= clean.length; i += 4) units.push(parseInt(clean.slice(i, i + 4), 16))
    if (clean.length % 4 === 2) units.push(parseInt(clean.slice(-2), 16))
    return String.fromCharCode(...units)
  }
  let bytes: 1 | 2 | null = null
  const space = /begincodespacerange\s*<([0-9a-fA-F]+)>/.exec(text)
  if (space) bytes = space[1].length <= 2 ? 1 : 2
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) {
      bytes ??= m[1].length <= 2 ? 1 : 2
      map.set(parseInt(m[1], 16), hexText(m[2]))
    }
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([^\]]*)\])/g)) {
      bytes ??= m[1].length <= 2 ? 1 : 2
      const lo = parseInt(m[1], 16), hi = Math.min(parseInt(m[2], 16), lo + 65_535)
      if (m[3] !== undefined) {
        const base = hexText(m[3])
        const last = base.charCodeAt(base.length - 1)
        for (let c = lo; c <= hi; c++) map.set(c, base.slice(0, -1) + String.fromCharCode(last + (c - lo)))
      } else {
        const list = [...(m[4] ?? '').matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => hexText(x[1]))
        for (let c = lo; c <= hi && c - lo < list.length; c++) map.set(c, list[c - lo])
      }
    }
  }
  return map.size ? { map, bytes: bytes ?? 1 } : null
}

/** Windows-1252 for 0x80–0x9F (quotes, dashes, the euro sign); the rest is Latin-1. */
const CP1252: Record<number, string> = { 0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž', 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ' }

function decode(bytes: number[], font: Font | undefined): string {
  const f = font ?? { map: null, bytes: 1 as const }
  let out = ''
  if (f.bytes === 2) {
    for (let i = 0; i + 1 < bytes.length; i += 2) { const c = (bytes[i] << 8) | bytes[i + 1]; out += f.map?.get(c) ?? '' }
    return out
  }
  for (const b of bytes) out += f.map?.get(b) ?? (b < 32 ? '' : CP1252[b] ?? String.fromCharCode(b))
  return out
}

/** The text a content stream shows, in the order it shows it, with line and word breaks from its positioning. */
function showText(content: string, fonts: Map<string, Font>): string {
  let out = ''
  let font: Font | undefined
  const stack: unknown[] = []
  let array: unknown[] | null = null
  const n = content.length
  const newline = () => { if (out && !out.endsWith('\n')) out += '\n' }
  const space = () => { if (out && !/\s$/.test(out)) out += ' ' }
  const push = (v: unknown) => { if (array) array.push(v); else stack.push(v) }
  for (let i = 0; i < n;) {
    const c = content[i]
    const code = content.charCodeAt(i)
    if (code === 32 || code === 10 || code === 13 || code === 9 || code === 12 || code === 0) { i++; continue }
    if (c === '%') { while (i < n && content[i] !== '\n' && content[i] !== '\r') i++; continue }
    if (c === '(') {
      const bytes: number[] = []
      let depth = 1
      i++
      for (; i < n && depth > 0; i++) {
        const ch = content[i]
        if (ch === '\\') {
          const nx = content[++i]
          const esc: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, '(': 40, ')': 41, '\\': 92 }
          if (nx in esc) bytes.push(esc[nx])
          else if (nx >= '0' && nx <= '7') { let o = nx; while (o.length < 3 && content[i + 1] >= '0' && content[i + 1] <= '7') o += content[++i]; bytes.push(parseInt(o, 8) & 0xff) }
          continue
        }
        if (ch === '(') depth++
        else if (ch === ')' && --depth === 0) break
        bytes.push(content.charCodeAt(i) & 0xff)
      }
      i++
      push(bytes)
      continue
    }
    if (c === '<') {
      if (content[i + 1] === '<') { i += 2; continue }
      const e = content.indexOf('>', i)
      const hex = content.slice(i + 1, e < 0 ? n : e).replace(/[^0-9a-fA-F]/g, '')
      const bytes: number[] = []
      for (let k = 0; k < hex.length; k += 2) bytes.push(parseInt(hex.slice(k, k + 2).padEnd(2, '0'), 16))
      push(bytes)
      i = e < 0 ? n : e + 1
      continue
    }
    if (c === '>') { i++; continue }
    if (c === '[') { array = []; i++; continue }
    if (c === ']') { stack.push(array ?? []); array = null; i++; continue }
    if (c === '/') { let j = i + 1; while (j < n && !/[\s/<>[\]()%{}]/.test(content[j])) j++; push({ name: content.slice(i + 1, j) }); i = j; continue }
    if (/[-+.\d]/.test(c)) { let j = i + 1; while (j < n && /[.\d]/.test(content[j])) j++; push(Number(content.slice(i, j))); i = j; continue }
    let j = i
    while (j < n && /[A-Za-z'"*\d]/.test(content[j])) j++
    if (j === i) { i++; continue }
    const op = content.slice(i, j)
    i = j
    if (op === 'BI') { const e = content.indexOf('EI', i); i = e < 0 ? n : e + 2; stack.length = 0; continue } // an inline image's bytes
    const last = stack[stack.length - 1]
    switch (op) {
      case 'Tf': { const name = stack[stack.length - 2] as { name?: string } | undefined; font = name?.name ? fonts.get(name.name) : undefined; break }
      case 'Tj': if (Array.isArray(last)) out += decode(last as number[], font); break
      case "'": newline(); if (Array.isArray(last)) out += decode(last as number[], font); break
      case '"': newline(); if (Array.isArray(last)) out += decode(last as number[], font); break
      case 'TJ':
        if (Array.isArray(last)) for (const x of last) {
          if (typeof x === 'number') { if (x < -180) space() }
          else if (Array.isArray(x)) out += decode(x as number[], font)
        }
        break
      case 'Td': case 'TD': { const ty = Number(stack[stack.length - 1]), tx = Number(stack[stack.length - 2]); if (ty) newline(); else if (tx > 1) space(); break }
      case 'T*': newline(); break
      case 'Tm': newline(); break
      case 'ET': space(); break
    }
    stack.length = 0
  }
  return out
}
