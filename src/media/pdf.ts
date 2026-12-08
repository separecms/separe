// WS-P (TES-223): PDF metadata without executing anything. A read-only scan of the file's objects (and of compressed
// object streams, inflated with node:zlib under a byte budget): page count, version, document info, and flags for
// active content (JavaScript, launch actions, embedded files) that the Studio shows as a warning.
import { inflateSync } from 'node:zlib'
import { replaceDelimited } from '../lib/scan.ts'

interface PdfInfo {
  pages?: number
  version?: string
  title?: string
  author?: string
  subject?: string
  creator?: string
  producer?: string
  createdAt?: string
  encrypted: boolean
  /** The file contains JavaScript or launch actions. Separe never runs them; browsers' viewers mostly ignore them. */
  hasJavaScript: boolean
  hasEmbeddedFiles: boolean
}

const MAX_SCAN = 64 * 1048576
// 0.94.1 (TES-593): the inflated text is capped lower than the file (a small upload must not become a large scan), and
// every search below is linear: indexOf scans, a bounded window for the XMP title, and a shared budget for the
// dictionary look-ups (each one may read up to 60 000 characters around its match).
const MAX_INFLATE = 16 * 1048576
const MAX_STREAMS = 4000
const DICT_BUDGET = 8_000_000
const XMP_WINDOW = 64 * 1024

interface Budget { steps: number }

export function pdfInfo(buf: Uint8Array): PdfInfo {
  const all = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength)
  // Very large files: the page tree and info dictionary sit at the start (linearized) or near the end (incremental).
  const scan = all.byteLength <= MAX_SCAN ? all.toString('latin1') : all.subarray(0, MAX_SCAN / 2).toString('latin1') + '\n' + all.subarray(all.byteLength - MAX_SCAN / 2).toString('latin1')
  const version = /%PDF-(\d\.\d)/.exec(scan.slice(0, 1024))?.[1]
  const encrypted = /\/Encrypt\s+\d+\s+\d+\s+R/.test(scan) || /\/Encrypt\s*<</.test(scan)
  const budget: Budget = { steps: DICT_BUDGET }
  let text = scan
  if (!encrypted) text += inflateObjectStreams(all, scan, budget)

  let pages = 0
  for (const m of text.matchAll(/\/Kids\s*\[/g)) {
    if (budget.steps <= 0) break
    const dict = enclosingDict(text, m.index!, budget)
    if (!dict || !/\/Type\s*\/Pages\b/.test(dict)) continue
    const count = /\/Count\s+(\d+)/.exec(dict)
    if (count) pages = Math.max(pages, Number(count[1]))
  }
  if (!pages) pages = (text.match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []).length

  const info: PdfInfo = { encrypted, hasJavaScript: /\/(JavaScript|JS)\b\s*[(<\d]|\/Launch\b/.test(text), hasEmbeddedFiles: /\/EmbeddedFiles?\b/.test(text) }
  if (pages) info.pages = Math.min(pages, 1_000_000)
  if (version) info.version = version
  if (!encrypted) {
    for (const m of text.matchAll(/\/(Producer|Creator|CreationDate|Author|Title)\s*[(<]/g)) {
      if (budget.steps <= 0) break
      const dict = enclosingDict(text, m.index!, budget)
      if (!dict || /\/Type\s*\/(Page|Pages|Catalog|Annot|Font)\b/.test(dict)) continue
      const field = (k: string) => { const s = pdfStringAfter(dict, k); return s && s.trim() ? s.trim().slice(0, 500) : undefined }
      info.title ??= field('Title'); info.author ??= field('Author'); info.subject ??= field('Subject')
      info.creator ??= field('Creator'); info.producer ??= field('Producer')
      info.createdAt ??= pdfDate(field('CreationDate'))
      if (info.title || info.producer) break
    }
    if (!info.title) {
      const xmp = xmpTitle(text)
      if (xmp?.trim()) info.title = xmlText(xmp).trim().slice(0, 500)
    }
  }
  return info
}

/**
 * The first rdf:li of the XMP dc:title, as /<dc:title>[\s\S]*?<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/ finds it, but read
 * from a bounded window after each of the first few <dc:title> tags (TES-593: that regex is cubic on unclosed tags).
 */
function xmpTitle(text: string): string | undefined {
  let from = 0
  for (let k = 0; k < 16; k++) {
    const a = text.indexOf('<dc:title>', from)
    if (a < 0) return undefined
    const w = text.slice(a + 10, a + 10 + XMP_WINDOW)
    const li = w.indexOf('<rdf:li')
    const gt = li < 0 ? -1 : w.indexOf('>', li + 7)
    const end = gt < 0 ? -1 : w.indexOf('</rdf:li>', gt + 1)
    if (end >= 0) return w.slice(gt + 1, end)
    from = a + 10
  }
  return undefined
}

/** Inflated contents of FlateDecode object streams (PDF 1.5+ keeps most dictionaries inside them). */
function inflateObjectStreams(all: Buffer, scan: string, budget: Budget): string {
  let total = 0, n = 0
  let cursor = 0 // the end of the last stream read: a dictionary inside its data is not a real one
  let endFrom = -1, endAt = -1 // the last `endstream` search (the searches run forwards, so one scan serves many)
  const parts: string[] = []
  for (const m of scan.matchAll(/\/Type\s*\/ObjStm\b/g)) {
    if (++n > MAX_STREAMS || total >= MAX_INFLATE || budget.steps <= 0) break
    if (m.index! < cursor) continue
    const range = dictRange(scan, m.index!, budget)
    if (!range || range.start < cursor) continue
    const dict = scan.slice(range.start, range.end)
    if (!/\/Filter\s*\/FlateDecode\b/.test(dict) || /\/DecodeParms/.test(dict)) continue
    // The stream keyword follows the dictionary after whitespace and comments (each character read is budgeted).
    const s = afterSpaceAndComments(scan, range.end, budget)
    if (!scan.startsWith('stream', s)) continue
    let start = s + 6
    if (scan[start] === '\r') start++
    if (scan[start] === '\n') start++
    const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict)
    let end: number
    if (len) end = start + Number(len[1])
    else {
      if (!(start >= endFrom && (endAt < 0 || start <= endAt))) { endFrom = start; endAt = scan.indexOf('endstream', start) }
      if (endAt < 0) continue
      end = endAt
    }
    if (end <= start || end > all.byteLength) continue
    const limit = Math.max(1, Math.min(8 * 1048576, MAX_INFLATE - total))
    try {
      const { buffer: out, engine } = inflateSync(all.subarray(start, end), { maxOutputLength: limit, info: true }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } }
      total += out.byteLength
      parts.push(out.toString('latin1'))
      // The data ends where the compressed stream ends: an overlong /Length must not hide the objects after it.
      cursor = start + engine.bytesWritten
    } catch (e) {
      // A stream over the limit was inflated up to it before failing: that work counts (review: 1270 such streams of
      // 8 KB each cost a second per 10 MB upload).
      if ((e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') total += limit
    }
  }
  return parts.length ? '\n' + parts.join('\n') : ''
}

/** The index after the PDF whitespace and `%` comments at `i` (every character read is taken from `budget`). */
function afterSpaceAndComments(text: string, i: number, budget: Budget): number {
  const from = i, n = text.length
  for (;;) {
    const c = text.charCodeAt(i)
    if (c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0) { i++; continue }
    if (c === 37) { while (i < n && text.charCodeAt(i) !== 10 && text.charCodeAt(i) !== 13) i++; continue }
    break
  }
  budget.steps -= i - from
  return i
}

/** The innermost << … >> dictionary around `pos` (nested dictionaries and strings are skipped roughly). */
function enclosingDict(text: string, pos: number, budget: Budget): string | null {
  const r = dictRange(text, pos, budget)
  return r ? text.slice(r.start, r.end) : null
}

/** Where the innermost << … >> around `pos` starts and ends; every character read is taken from `budget`. */
function dictRange(text: string, pos: number, budget: Budget): { start: number; end: number } | null {
  if (budget.steps <= 0) return null
  const LT = 60, GT = 62
  let depth = 0, start = -1, i = pos
  const low = Math.max(0, pos - 20000)
  for (; i >= low; i--) {
    const c = text.charCodeAt(i)
    if (c === GT && text.charCodeAt(i - 1) === GT) { depth++; i--; continue }
    if (c === LT && text.charCodeAt(i - 1) === LT) { if (depth === 0) { start = i - 1; break } depth--; i--; continue }
  }
  budget.steps -= pos - i + 1
  if (start < 0) return null
  depth = 0
  const high = Math.min(text.length, start + 40000)
  for (i = start; i < high; i++) {
    const c = text.charCodeAt(i)
    if (c === LT && text.charCodeAt(i + 1) === LT) { depth++; i++; continue }
    if (c === GT && text.charCodeAt(i + 1) === GT) { depth--; i++; if (depth === 0) { budget.steps -= i - start + 1; return { start, end: i + 1 } } continue }
  }
  budget.steps -= i - start
  return null
}

/** Decode the PDF string value of `/Key` in a dictionary: literal (…) with escapes, or <hex>. */
function pdfStringAfter(dict: string, key: string): string | undefined {
  const m = new RegExp(`/${key}\\s*([(<])`).exec(dict)
  if (!m) return undefined
  let i = m.index + m[0].length
  const bytes: number[] = []
  if (m[1] === '<') {
    const e = dict.indexOf('>', i)
    if (e < 0) return undefined
    const hex = dict.slice(i, e).replace(/[^0-9a-f]/gi, '')
    for (let k = 0; k < hex.length; k += 2) bytes.push(parseInt(hex.slice(k, k + 2).padEnd(2, '0'), 16))
  } else {
    let depth = 1
    for (; i < dict.length && depth > 0; i++) {
      const c = dict[i]
      if (c === '\\') {
        const nx = dict[++i]
        const esc: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, '(': 40, ')': 41, '\\': 92 }
        if (nx in esc) bytes.push(esc[nx])
        else if (/[0-7]/.test(nx)) { let o = nx; while (o.length < 3 && /[0-7]/.test(dict[i + 1])) o += dict[++i]; bytes.push(parseInt(o, 8) & 0xff) }
        else if (nx === '\r' && dict[i + 1] === '\n') i++
        continue
      }
      if (c === '(') depth++
      else if (c === ')' && --depth === 0) break
      bytes.push(c.charCodeAt(0) & 0xff)
    }
  }
  const b = Uint8Array.from(bytes)
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2))
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return new TextDecoder().decode(b.subarray(3))
  return Buffer.from(b).toString('latin1') // PDFDocEncoding ≈ Latin-1 for the printable range
}

/** D:YYYYMMDDHHmmSS+hh'mm' → ISO 8601. */
export function pdfDate(s?: string): string | undefined {
  const m = /^D?:?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz+-])?(\d{2})?'?(\d{2})?/.exec(s ?? '')
  if (!m) return undefined
  const [, y, mo = '01', d = '01', h = '00', mi = '00', se = '00', tz, th = '00', tm = '00'] = m
  const zone = !tz || tz === 'Z' || tz === 'z' ? 'Z' : `${tz}${th}:${tm}`
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${se}${zone}`)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

const xmlText = (s: string) => replaceDelimited(s, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
