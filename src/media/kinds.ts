// WS-P: asset kinds and accept-list matching. Pure module (no Node imports): the Studio bundles it through the
// `@separecms/media-kinds` alias, so the server and the Studio classify files the same way.

export const ASSET_KINDS = ['image', 'vector', 'pdf', 'document', 'video', 'audio', 'archive', 'other'] as const
export type AssetKind = typeof ASSET_KINDS[number]

export const KIND_LABELS: Record<AssetKind, string> = {
  image: 'Image', vector: 'Vector', pdf: 'PDF', document: 'Document', video: 'Video', audio: 'Audio', archive: 'Archive', other: 'Other',
}

const DOCUMENT_MIMES = new Set([
  'application/msword', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint', 'application/rtf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text', 'application/vnd.oasis.opendocument.spreadsheet', 'application/vnd.oasis.opendocument.presentation',
  'application/epub+zip', 'application/json', 'application/xml',
])
const ARCHIVE_MIMES = new Set(['application/zip', 'application/gzip', 'application/x-tar', 'application/x-7z-compressed', 'application/vnd.rar', 'application/x-bzip2', 'application/x-xz'])

/** The library kind of a MIME type (as detected by the server, never the client's Content-Type). */
export function kindOf(mime: string | undefined | null): AssetKind {
  const m = (mime ?? '').toLowerCase()
  if (m === 'image/svg+xml') return 'vector'
  if (m.startsWith('image/')) return 'image'
  if (m === 'application/pdf') return 'pdf'
  if (m.startsWith('video/')) return 'video'
  if (m.startsWith('audio/')) return 'audio'
  if (ARCHIVE_MIMES.has(m)) return 'archive'
  if (m.startsWith('text/') || DOCUMENT_MIMES.has(m)) return 'document'
  return 'other'
}

/** Text formats the Studio may preview inline (small files only). */
export const TEXT_PREVIEW_MIMES = new Set(['text/plain', 'text/markdown', 'text/csv', 'text/vtt', 'application/json'])

/**
 * Does a file match a field's `accept` list? Same syntax as the HTML attribute: MIME types (`image/png`),
 * wildcards (`video/*`) and extensions (`.pdf`). An empty list accepts everything.
 */
export function matchesAccept(file: { mimeType?: string | null; extension?: string | null; originalFilename?: string | null }, accept?: string | null): boolean {
  if (!accept || !accept.trim()) return true
  const mime = (file.mimeType ?? '').toLowerCase()
  const ext = (file.extension ?? file.originalFilename?.split('.').pop() ?? '').toLowerCase()
  return accept.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).some((pat) => {
    if (pat === '*' || pat === '*/*') return true
    if (pat.endsWith('/*')) return mime.startsWith(pat.slice(0, -1))
    if (pat.startsWith('.')) return ext === pat.slice(1) || (file.originalFilename ?? '').toLowerCase().endsWith(pat)
    return mime === pat
  })
}

/** Human-readable duration: 75.4 → "1:15", 3725 → "1:02:05". */
export function formatDuration(seconds: number | undefined | null): string {
  if (seconds == null || !Number.isFinite(seconds)) return ''
  const s = Math.round(seconds)
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`
}
