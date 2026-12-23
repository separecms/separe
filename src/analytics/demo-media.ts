// TES-983: a plausible history of media traffic for the demo (Analytics › Media, the Traffic tab of a file, the media
// library's sort by requests): a few busy files and a long tail, the two demo websites and one that embeds a picture,
// downloads of the documents, video starts, one large photo sent without a size and one address whose file is gone.
import type { AssetKind } from '../media/kinds.ts'
import { DAY, addCounts, dayOf, noCounts, type FileCounts, type FileRow, type MediaBatch } from './media-store.ts'

export interface DemoMediaFile {
  dataset: string
  /** The content hash (`assetId`). */
  hash: string
  size: number
  kind: AssetKind
  /** Used in documents: websites ask only for those (documents are also downloaded from links in e-mails). */
  used: boolean
}

const WEBSITES = ['http://localhost:3000', 'http://blog.localhost:3000'] as const
const EMBEDS = 'https://partner-agency.example'
/** A picture somebody deleted while two pages still show it. */
const GONE = 'images/5e0f6b1c3a9d47e28b60f1c2d3a4958677b8c9d0-1600x900.jpg'

const isPicture = (f: DemoMediaFile) => f.kind === 'image' || f.kind === 'vector'
const isDocument = (f: DemoMediaFile) => f.kind === 'pdf' || f.kind === 'document'

/** `days` of traffic for `files`, ending at `now`. */
export function demoMediaTraffic(o: { projectId: string; files: DemoMediaFile[]; now: number; days: number; rnd: () => number }): MediaBatch {
  const { rnd, projectId } = o
  const days: FileRow[] = [], origins: FileRow[] = [], seen = new Map<string, MediaBatch['seen'][number]>()
  const today = dayOf(o.now), dataset = o.files[0]?.dataset
  if (!dataset) return { days, origins, seen: [] }
  const around = (n: number) => { const x = n * (0.7 + rnd() * 0.6); return Math.floor(x) + (rnd() < x % 1 ? 1 : 0) }
  // Which file is popular does not depend on the order of the library: the hash decides.
  const files = o.files.filter((f) => f.used || isDocument(f)).sort((a, b) => a.hash.localeCompare(b.hash))
  const pictures = files.filter((f) => isPicture(f))
  const share = new Map(pictures.map((f, i) => [f.hash, 260 / (i + 1.4) ** 1.15]))
  const embedded = pictures.filter((f) => f.kind === 'image')[1], whole = pictures.reduce<DemoMediaFile | null>((a, b) => (b.kind === 'image' && b.size >= 500_000 && b.size > (a?.size ?? 0) ? b : a), null)

  for (let back = o.days - 1; back >= 0; back--) {
    const bucket = today - back * DAY
    const weekday = new Date(bucket * 1000).getUTCDay()
    // Growth over the period, quieter weekends, and today only as far as it got.
    const level = (0.6 + 0.4 * (1 - back / o.days)) * (weekday === 0 || weekday === 6 ? 0.6 : 1) * (back ? 1 : Math.max(0.05, (o.now / 1000 - today) / DAY))
    const add = (ds: string, file: string, missing: boolean, source: string, origin: string | null, x: Partial<FileCounts>) => {
      const c = addCounts(noCounts(), { ...noCounts(), ...x })
      if (!c.n && !c.bytes) return
      const row = { project: projectId, bucket, dataset: ds, file, missing }
      days.push({ ...row, by: source, ...c })
      if (origin) origins.push({ ...row, by: origin, ...c })
      if (!missing && source !== 'studio' && c.n > c.errors) seen.set(`${ds}/${file}`, { project: projectId, dataset: ds, file, last: bucket })
    }
    for (const f of files) {
      const ask = (origin: string | null, n: number, x: Partial<FileCounts> = {}) => add(f.dataset, f.hash, false, origin ? 'website' : 'server', origin, { n, ...x })
      if (isPicture(f)) {
        const n = share.get(f.hash)! * level
        const sent = Math.min(f.size, 74_000)
        for (const [origin, part] of [[WEBSITES[0], 0.75], [WEBSITES[1], 0.2], [null, 0.05]] as const) {
          const k = around(n * part), nm = Math.floor(k * 0.12)
          ask(origin, k, { nm, bytes: (k - nm) * Math.round(sent * (0.6 + rnd() * 0.5)) })
        }
        if (f === embedded) { const k = around(9 * level); ask(EMBEDS, k, { bytes: k * sent }) }
        if (f === whole) { const k = around(14 * level); ask(WEBSITES[1], k, { bytes: k * f.size, large: k, largeBytes: k * f.size }) }
        const studio = around(2)
        add(f.dataset, f.hash, false, 'studio', null, { n: studio, bytes: studio * 18_000 })
      } else if (isDocument(f)) {
        const k = around((f.used ? 7 : 2) * level), saved = Math.round(k * 0.6)
        ask(f.used ? WEBSITES[0] : null, k, { downloads: saved, bytes: k * f.size })
      } else {
        // A player asks for the beginning, then for the rest while it plays.
        const k = around(30 * level)
        ask(WEBSITES[0], k, { plays: f.kind === 'video' ? k : 0, bytes: Math.round(k * f.size * 0.7) })
      }
    }
    if (back < 40) { const k = around(3 * level); add(dataset, GONE, true, 'website', WEBSITES[1], { n: k, errors: k }) }
  }
  // One row per key: the busiest website can be there twice (with and without a size).
  return { days: merge(days), origins: merge(origins), seen: [...seen.values()] }
}

function merge(rows: FileRow[]): FileRow[] {
  const out = new Map<string, FileRow>()
  for (const r of rows) {
    const k = `${r.bucket} ${r.dataset} ${r.file} ${r.missing} ${r.by}`, have = out.get(k)
    if (have) addCounts(have, r)
    else out.set(k, r)
  }
  return [...out.values()]
}
