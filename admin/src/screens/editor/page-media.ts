// The media of a Notion-style page, for the summary under it (PageMedia.tsx): every image, video, audio and file the
// document holds (in its text, its cover and its properties) and every embedded link, in reading order, each once.
// Pure and import-free, so test/page-media.test.ts runs it under plain Node.

export type PageMediaKind = 'image' | 'video' | 'audio' | 'file' | 'link'

export interface PageMediaItem {
  /** `asset:<id>` or `link:<url>`. */
  id: string
  kind: PageMediaKind
  /** The asset document's id (not for a link). */
  ref?: string
  /** An embedded or linked address (an embed, a video or audio link). */
  url?: string
  /** What the document says about it: alt text, a caption or a title. */
  label?: string
  /** How many times the document uses it. */
  count: number
  /** The field it is first used in, and the block of that field's text (to scroll to). */
  field: string
  blockKey?: string
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
/** A localized text ({ en: "…" }) or a plain one. */
const text = (v: unknown): string | undefined => str(v) ?? (isObj(v) ? Object.values(v).map(str).find(Boolean) : undefined)

function kindOf(o: Obj, ref: string): PageMediaKind {
  if (o._type === 'video') return 'video'
  if (o._type === 'audio') return 'audio'
  return /^(private-)?image-/.test(ref) ? 'image' : 'file'
}

/** The media of a document, in the order of its fields and blocks. */
export function pageMedia(doc: Obj | null | undefined): PageMediaItem[] {
  const out = new Map<string, PageMediaItem>()
  const add = (item: Omit<PageMediaItem, 'count'>) => {
    const had = out.get(item.id)
    if (had) { had.count++; had.label ??= item.label } else out.set(item.id, { ...item, count: 1 })
  }
  const walk = (v: unknown, field: string, blockKey: string | undefined, depth: number): void => {
    if (depth > 12) return
    if (Array.isArray(v)) { for (const x of v) walk(x, field, blockKey ?? (depth === 1 && isObj(x) ? str(x._key) : undefined), depth + 1); return }
    if (!isObj(v)) return
    const label = text(v.alt) ?? text(v.caption) ?? text(v.title)
    const asset = isObj(v.asset) ? str(v.asset._ref) : undefined
    if (asset) add({ id: `asset:${asset}`, kind: kindOf(v, asset), ref: asset, label, field, blockKey })
    else if ((v._type === 'embed' || v._type === 'video' || v._type === 'audio') && str(v.url)) add({ id: `link:${str(v.url)}`, kind: v._type === 'embed' ? 'link' : v._type, url: str(v.url), label: label ?? str(v.provider), field, blockKey })
    for (const [k, x] of Object.entries(v)) if (k !== 'asset' && !k.startsWith('_')) walk(x, field, blockKey, depth + 1)
  }
  for (const [k, v] of Object.entries(doc ?? {})) if (!k.startsWith('_')) walk(v, k, undefined, 1)
  return [...out.values()]
}

/** "3 images, 1 video and 2 files". */
export function pageMediaSummary(items: PageMediaItem[]): string {
  const names: Record<PageMediaKind, [string, string]> = { image: ['image', 'images'], video: ['video', 'videos'], audio: ['audio file', 'audio files'], file: ['file', 'files'], link: ['link', 'links'] }
  const parts = (Object.keys(names) as PageMediaKind[]).map((k) => [k, items.filter((i) => i.kind === k).length] as const).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${names[k][n === 1 ? 0 : 1]}`)
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] ?? ''
}
