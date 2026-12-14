// TES-763 (M1): the text of uploaded files, read without running anything in them and without a new dependency:
//   PDF        the text layer, page by page (src/media/pdf-text.ts; a scanned PDF has none: status "empty")
//   DOCX       word/document.xml of the archive (src/dataops/notion/zip.ts reads it under its bomb limits): paragraphs,
//              headings as "# " lines, tabs and line breaks
//   HTML       the text of the body without scripts and styles; headings as "# " lines, block elements as paragraphs
//   Markdown, plain text
// Everything is bounded: FILE_TEXT_LIMITS.bytes per file, FILE_TEXT_LIMITS.chars of text. Pure functions only; the
// store, the queue and the reads are ./passages.ts.
import { pdfText } from '../media/pdf-text.ts'
import { readZip, ZIP_LIMITS } from '../dataops/notion/zip.ts'

export const FILE_TEXT_LIMITS = {
  /** Files larger than this are not read (status too_large). */
  bytes: 50 * 1048576,
  /** Characters of text kept from one file (the rest is cut; `truncated`). */
  chars: 1_000_000,
} as const

export type FileTextStatus = 'ok' | 'empty' | 'unsupported' | 'too_large' | 'failed'
export const FILE_TEXT_STATUSES: readonly FileTextStatus[] = ['ok', 'empty', 'unsupported', 'too_large', 'failed']

export interface FileText {
  status: FileTextStatus
  /** The text of each page (one entry for files without pages). Empty unless status is ok. */
  pages: string[]
  truncated: boolean
  /** Why reading failed (status failed). */
  error?: string
}

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
/** The kind of text a file holds, from its MIME type and extension; null when Separe does not read it. */
export function fileTextKind(mime: string, ext = ''): 'pdf' | 'docx' | 'html' | 'text' | null {
  const m = mime.toLowerCase().split(';')[0].trim()
  const e = ext.toLowerCase().replace(/^\./, '')
  if (m === 'application/pdf' || e === 'pdf') return 'pdf'
  if (m === DOCX || e === 'docx') return 'docx'
  if (m === 'text/html' || m === 'application/xhtml+xml' || e === 'html' || e === 'htm') return 'html'
  if (m === 'text/plain' || m === 'text/markdown' || m === 'text/x-markdown' || ['txt', 'md', 'markdown', 'text'].includes(e)) return 'text'
  return null
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»', copy: '©', reg: '®', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' }
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''
    }
    return ENTITIES[e.toLowerCase()] ?? all
  })
}

const tidy = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[ \t ]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/[ \t ]{2,}/g, ' ').trim()

/** The text of a DOCX file: its paragraphs, headings as "# " lines. */
export function docxText(bytes: Uint8Array): string {
  const entries = readZip(bytes, { ...ZIP_LIMITS, entries: 2000, totalBytes: 64 * 1048576 })
  const doc = entries.find((e) => e.path === 'word/document.xml')
  if (!doc) return ''
  const xml = Buffer.from(doc.data()).toString('utf8')
  const out: string[] = []
  for (const p of xml.matchAll(/<w:p[\s>][\s\S]*?<\/w:p>|<w:p\/>/g)) {
    const para = p[0]
    const style = /<w:pStyle\s+w:val="([^"]+)"/.exec(para)?.[1] ?? ''
    const level = /^heading\s*([1-6])$/i.exec(style.replace(/[_-]/g, ''))?.[1] ?? (/^title$/i.test(style) ? '1' : '')
    let text = ''
    for (const r of para.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>|<w:cr\/>/g)) {
      if (r[1] !== undefined) text += decodeEntities(r[1])
      else text += r[0] === '<w:tab/>' ? '\t' : '\n'
    }
    if (!text.trim()) continue
    out.push(level ? `${'#'.repeat(Number(level))} ${text.trim()}` : text.trim())
  }
  return out.join('\n\n')
}

/** The text of an HTML page: the body without scripts, styles and comments; headings as "# " lines. */
export function htmlText(html: string): string {
  let s = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|template|svg|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (_all, n: string, inner: string) => `\n\n${'#'.repeat(Number(n))} ${inner.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()}\n\n`)
  s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/?(p|div|section|article|header|footer|main|aside|nav|li|ul|ol|table|tr|blockquote|pre|figure|figcaption|dl|dt|dd|h[1-6])\b[^>]*>/gi, '\n\n')
  s = s.replace(/<\/t[dh]\s*>/gi, '\t').replace(/<[^>]*>/g, '')
  return tidy(decodeEntities(s))
}

/** Read the text of a file. Never throws: a file Separe cannot read has a status other than ok. */
export function extractFileText(bytes: Uint8Array, mime: string, ext = ''): FileText {
  const kind = fileTextKind(mime, ext)
  if (!kind) return { status: 'unsupported', pages: [], truncated: false }
  if (bytes.byteLength > FILE_TEXT_LIMITS.bytes) return { status: 'too_large', pages: [], truncated: false }
  try {
    let pages: string[]
    if (kind === 'pdf') {
      const t = pdfText(bytes, { maxChars: FILE_TEXT_LIMITS.chars })
      if (!t) return { status: 'empty', pages: [], truncated: false }
      return { status: 'ok', pages: t.pageTexts, truncated: t.truncated }
    }
    if (kind === 'docx') pages = [docxText(bytes)]
    else {
      const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes).replace(/^﻿/, '')
      pages = [kind === 'html' ? htmlText(text) : tidy(text)]
    }
    const text = pages[0]
    if (!text.replace(/\s/g, '')) return { status: 'empty', pages: [], truncated: false }
    const truncated = text.length > FILE_TEXT_LIMITS.chars
    return { status: 'ok', pages: [truncated ? text.slice(0, FILE_TEXT_LIMITS.chars) : text], truncated }
  } catch (e) {
    return { status: 'failed', pages: [], truncated: false, error: ((e as Error).message || 'unreadable').slice(0, 300) }
  }
}
