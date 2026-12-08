// WS-P (TES-221): content sniffing. The MIME type comes from the bytes, never from the client's Content-Type or the
// file name; the name only refines plain text (csv / markdown) and never upgrades bytes to an "active" type.

/** Extensions for detected types (also the URL extension of stored files). */
const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif', 'image/svg+xml': 'svg',
  'image/heic': 'heic', 'image/tiff': 'tif', 'image/bmp': 'bmp', 'image/x-icon': 'ico',
  'application/pdf': 'pdf',
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/x-matroska': 'mkv', 'video/ogg': 'ogv', 'video/3gpp': '3gp',
  'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'audio/opus': 'opus', 'audio/flac': 'flac', 'audio/aac': 'aac', 'audio/mp4': 'm4a', 'audio/webm': 'weba',
  'application/zip': 'zip', 'application/gzip': 'gz', 'application/x-tar': 'tar', 'application/x-7z-compressed': '7z', 'application/vnd.rar': 'rar',
  'application/x-bzip2': 'bz2', 'application/x-xz': 'xz',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.oasis.opendocument.text': 'odt', 'application/vnd.oasis.opendocument.spreadsheet': 'ods', 'application/vnd.oasis.opendocument.presentation': 'odp',
  'application/epub+zip': 'epub', 'application/msword': 'doc', 'application/vnd.ms-excel': 'xls', 'application/vnd.ms-powerpoint': 'ppt', 'application/rtf': 'rtf',
  'font/woff': 'woff', 'font/woff2': 'woff2', 'font/ttf': 'ttf', 'font/otf': 'otf',
  'text/plain': 'txt', 'text/csv': 'csv', 'text/markdown': 'md', 'text/vtt': 'vtt', 'application/json': 'json', 'application/xml': 'xml', 'text/html': 'html',
}

/**
 * Content-Type served for a stored file extension. Types a browser would execute or render as a document
 * (html, xml, svg outside the sanitizer) are deliberately absent or served as attachments, see contentTypeFor().
 */
export const SERVE_TYPE: Record<string, string> = {
  jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml',
  heic: 'image/heic', tif: 'image/tiff', bmp: 'image/bmp', ico: 'image/x-icon',
  pdf: 'application/pdf', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', ogv: 'video/ogg', '3gp': 'video/3gpp',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', aac: 'audio/aac', m4a: 'audio/mp4', weba: 'audio/webm',
  zip: 'application/zip', gz: 'application/gzip', tar: 'application/x-tar', '7z': 'application/x-7z-compressed', rar: 'application/vnd.rar', bz2: 'application/x-bzip2', xz: 'application/x-xz',
  docx: EXT_MIME('docx'), xlsx: EXT_MIME('xlsx'), pptx: EXT_MIME('pptx'), odt: EXT_MIME('odt'), ods: EXT_MIME('ods'), odp: EXT_MIME('odp'), epub: 'application/epub+zip',
  doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint', rtf: 'application/rtf',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  txt: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8', md: 'text/markdown; charset=utf-8', vtt: 'text/vtt; charset=utf-8', json: 'application/json; charset=utf-8',
}
function EXT_MIME(ext: string): string { return Object.keys(EXT_BY_MIME).find((m) => EXT_BY_MIME[m] === ext)! }

/** Extensions a client file name may never contribute (they would make a browser render or run the file). */
const ACTIVE_EXT = new Set(['html', 'htm', 'xhtml', 'xht', 'xml', 'xsl', 'xslt', 'svg', 'svgz', 'js', 'mjs', 'cjs', 'css', 'swf', 'jar', 'php', 'shtml', 'mht', 'mhtml', 'hta', 'vbs', 'wasm'])

/** The stored extension: from the detected type, else the client's (sanitized) one unless it is known or active. */
export function extensionFor(mime: string, filename?: string): string {
  const known = EXT_BY_MIME[mime]
  if (known) return known
  const ext = (filename?.includes('.') ? filename.split('.').pop() : '')?.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) ?? ''
  if (!ext || ACTIVE_EXT.has(ext) || ext in SERVE_TYPE) return 'bin'
  return ext
}

const u32le = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000
const u16le = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8)

/** File names in a ZIP's central directory (at most `max`). Empty when the directory cannot be read. */
export function zipEntries(buf: Uint8Array, max = 5000): string[] {
  const names: string[] = []
  const from = Math.max(0, buf.byteLength - 65557)
  let eocd = -1
  for (let i = buf.byteLength - 22; i >= from; i--) if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 5 && buf[i + 3] === 6) { eocd = i; break }
  if (eocd < 0) return names
  const count = u16le(buf, eocd + 10)
  let p = u32le(buf, eocd + 16)
  const dec = new TextDecoder()
  for (let n = 0; n < Math.min(count, max) && p + 46 <= buf.byteLength; n++) {
    if (u32le(buf, p) !== 0x02014b50) break
    const nameLen = u16le(buf, p + 28), extraLen = u16le(buf, p + 30), commentLen = u16le(buf, p + 32)
    names.push(dec.decode(buf.subarray(p + 46, p + 46 + nameLen)))
    p += 46 + nameLen + extraLen + commentLen
  }
  return names
}

function zipKind(buf: Uint8Array): string {
  // ODF and EPUB: an uncompressed "mimetype" first entry (fixed offset 30 + name length 8).
  const latin = (s: number, e: number) => (s >= buf.byteLength ? '' : Buffer.from(buf.buffer, buf.byteOffset + s, Math.max(0, Math.min(e, buf.byteLength) - s)).toString('latin1'))
  if (latin(30, 38) === 'mimetype') {
    const m = /^application\/(vnd\.oasis\.opendocument\.(text|spreadsheet|presentation)|epub\+zip)/.exec(latin(38, 38 + 80))
    if (m) return m[0]
  }
  const names = zipEntries(buf)
  if (names.includes('[Content_Types].xml')) {
    if (names.some((n) => n.startsWith('word/'))) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    if (names.some((n) => n.startsWith('xl/'))) return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    if (names.some((n) => n.startsWith('ppt/'))) return 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  }
  return 'application/zip'
}

function oleKind(buf: Uint8Array): string {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength)
  const has = (s: string) => b.indexOf(Buffer.from(s, 'utf16le')) >= 0
  if (has('WordDocument')) return 'application/msword'
  if (has('Workbook') || has('Book\u0000')) return 'application/vnd.ms-excel'
  if (has('PowerPoint Document')) return 'application/vnd.ms-powerpoint'
  return 'application/octet-stream'
}

/** Decode text for sniffing; null when the bytes are not text (NUL bytes or invalid UTF-8/UTF-16). */
function decodeText(buf: Uint8Array, limit = 65536): string | null {
  const head = buf.subarray(0, Math.min(buf.byteLength, limit))
  if (head[0] === 0xff && head[1] === 0xfe) return new TextDecoder('utf-16le').decode(head.subarray(2))
  if (head[0] === 0xfe && head[1] === 0xff) return new TextDecoder('utf-16be').decode(head.subarray(2))
  if (head.includes(0)) return null
  try {
    // A multi-byte character may be cut at the limit: decode in non-fatal mode for the last 4 bytes only.
    const cut = head.byteLength === buf.byteLength ? head.byteLength : Math.max(0, head.byteLength - 4)
    const s = new TextDecoder('utf-8', { fatal: true }).decode(head.subarray(0, cut))
    return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s
  } catch { return null }
}

/** The name of the first element after the XML prolog (declaration, comments, PIs, doctype), lower-cased. */
function rootElement(text: string): string | null {
  let i = 0
  const n = text.length
  while (i < n) {
    while (i < n && /\s/.test(text[i])) i++
    if (text.startsWith('<?', i)) { const e = text.indexOf('?>', i); if (e < 0) return null; i = e + 2; continue }
    if (text.startsWith('<!--', i)) { const e = text.indexOf('-->', i + 4); if (e < 0) return null; i = e + 3; continue }
    if (/^<!doctype/i.test(text.slice(i, i + 9))) {
      // Skip an internal subset [ … ] if present.
      let j = i + 9, depth = 0
      for (; j < n; j++) { const c = text[j]; if (c === '[') depth++; else if (c === ']') depth--; else if (c === '>' && depth <= 0) break }
      i = j + 1; continue
    }
    if (text[i] === '<') { const m = /^<([A-Za-z_][\w.:-]*)/.exec(text.slice(i, i + 200)); return m ? m[1].toLowerCase() : null }
    return null
  }
  return null
}

/** Detect the MIME type of a file from its bytes. `filename` only refines plain text (csv, markdown). */
export function sniff(buf: Uint8Array, filename = ''): string {
  const b = Buffer.from(buf.buffer, buf.byteOffset, Math.min(buf.byteLength, 4096))
  const ascii = (s: number, e: number) => b.subarray(s, e).toString('latin1')
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (ascii(0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png'
  if (ascii(0, 4) === 'GIF8') return 'image/gif'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'audio/wav'
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12)
    if (brand === 'avif' || brand === 'avis') return 'image/avif'
    if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand)) return 'image/heic'
    if (brand === 'qt  ') return 'video/quicktime'
    if (brand === 'M4A ' || brand === 'M4B ' || brand === 'M4P ') return 'audio/mp4'
    if (brand.startsWith('3g')) return 'video/3gpp'
    // audio-field: an MP4 whose header (moov at the start) has a sound track and no video track is audio.
    const head = ascii(0, b.byteLength)
    if (head.includes('moov') && head.includes('hdlr') && /hdlr[\s\S]{8}soun/.test(head) && !/hdlr[\s\S]{8}vide/.test(head)) return 'audio/mp4'
    return 'video/mp4'
  }
  if (ascii(0, 1024).includes('%PDF-')) return 'application/pdf'
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
    if (ascii(0, 64).includes('matroska')) return 'video/x-matroska'
    // audio-field: a WebM with an audio codec and no video codec in its track headers is audio (Opus or Vorbis).
    const head = ascii(0, b.byteLength)
    return /A_(OPUS|VORBIS)/.test(head) && !/V_(VP8|VP9|AV1|MPEG)/.test(head) ? 'audio/webm' : 'video/webm'
  }
  if (ascii(0, 4) === 'OggS') {
    const head = ascii(0, 256)
    if (head.includes('\x80theora')) return 'video/ogg'
    return 'audio/ogg'
  }
  if (ascii(0, 4) === 'fLaC') return 'audio/flac'
  if (ascii(0, 3) === 'ID3') return 'audio/mpeg'
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'audio/aac' // ADTS (layer bits 00)
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0) return 'audio/mpeg'
  if (ascii(0, 4) === 'PK\x03\x04') return zipKind(buf)
  if (b[0] === 0x1f && b[1] === 0x8b) return 'application/gzip'
  if (ascii(257, 262) === 'ustar') return 'application/x-tar'
  if (ascii(0, 6) === '7z\xbc\xaf\x27\x1c') return 'application/x-7z-compressed'
  if (ascii(0, 6) === 'Rar!\x1a\x07') return 'application/vnd.rar'
  if (ascii(0, 3) === 'BZh') return 'application/x-bzip2'
  if (ascii(0, 6) === '\xfd7zXZ\x00') return 'application/x-xz'
  if (ascii(0, 8) === '\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1') return oleKind(buf)
  if (ascii(0, 5) === '{\\rtf') return 'application/rtf'
  if (ascii(0, 4) === 'wOFF') return 'font/woff'
  if (ascii(0, 4) === 'wOF2') return 'font/woff2'
  if (ascii(0, 4) === 'OTTO') return 'font/otf'
  if (ascii(0, 4) === '\x00\x01\x00\x00' && buf.byteLength > 12 && ascii(12, 16).match(/^[a-zA-Z/ ]{4}$/)) return 'font/ttf'
  if (ascii(0, 2) === 'BM' && buf.byteLength > 26 && u32le(buf, 2) === buf.byteLength) return 'image/bmp'
  if (ascii(0, 4) === 'II*\x00' || ascii(0, 4) === 'MM\x00*') return 'image/tiff'
  if (ascii(0, 4) === '\x00\x00\x01\x00' && buf.byteLength > 6 && buf[4] > 0) return 'image/x-icon'

  const text = decodeText(buf)
  if (text == null) return 'application/octet-stream'
  const root = rootElement(text)
  if (root === 'svg' || root?.endsWith(':svg')) return 'image/svg+xml'
  const t = text.trimStart()
  if (/^\uFEFF?WEBVTT(?:[ \t\r\n]|$)/.test(t)) return 'text/vtt' // TES-386: video captions and subtitles (WebVTT)
  if (root === 'html' || /^<!doctype\s+html/i.test(t) || /^<(html|head|body|script|iframe)[\s>]/i.test(t)) return 'text/html'
  if (root) return 'application/xml'
  const ext = filename.split('.').pop()?.toLowerCase() ?? ''
  if ((t.startsWith('{') || t.startsWith('[')) && (ext === 'json' || buf.byteLength <= 5 * 1048576)) {
    if (buf.byteLength > 5 * 1048576) return 'application/json'
    try { JSON.parse(new TextDecoder().decode(buf)); return 'application/json' } catch { /* not JSON */ }
  }
  if (ext === 'csv' || ext === 'tsv') return 'text/csv'
  if (ext === 'md' || ext === 'markdown') return 'text/markdown'
  return 'text/plain'
}
