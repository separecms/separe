// TES-550: the Demo site with the real photos and videos of the demo media cache (src/cli/demo-media.ts). The seed
// uploads the cached files with their metadata (title, alt text in English and German, credit, source, licence,
// hotspot) into folders, uses each photo wherever the content uses the drawn picture it replaces (`replaces` in the
// manifest), and adds what only real media can show: a gallery of team photos, a wide hero, uploaded video in
// landscape and portrait, galleries of every frame and format. Without a cache nothing here runs and the seed keeps its
// drawn pictures. Nothing here touches the network.
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import type { Doc } from '../../query/index.ts'
import { mediaLibrary } from '../../media/library.ts'
import { assetFolders } from '../../media/folders.ts'
import type { CachedDemoFile, DemoMediaDerived, DemoMediaItem, DemoMediaManifest } from '../demo-media.ts'

export interface DemoMediaSet {
  /** The uploaded asset per manifest key (downloaded and derived files). */
  byKey: Record<string, Doc>
  /** The manifest key that stands in for a drawn picture key (or for `clip`, the demo's sample video). */
  replaced: Record<string, string>
  entries: Record<string, DemoMediaItem | DemoMediaDerived>
}

const isItem = (e: DemoMediaItem | DemoMediaDerived): e is DemoMediaItem => 'pexelsId' in e

/** The media library fields of a cached file: the texts of the manifest, the credit, the Pexels source and licence. */
export function demoMediaFields(e: DemoMediaItem | DemoMediaDerived, manifest: Pick<DemoMediaManifest, 'items' | 'license'>): Record<string, unknown> {
  const item = isItem(e) ? e : manifest.items.find((i) => i.key === e.from)!
  return {
    title: e.title, description: e.description, tags: e.tags,
    ...(e.alt ? { altText: e.alt } : {}),
    ...(e.altI18n && Object.keys(e.altI18n).length ? { altTextI18n: e.altI18n } : {}),
    creditLine: `${item.kind === 'image' ? 'Photo' : 'Video'}: ${item.photographer} / Pexels`,
    source: { name: 'Pexels', url: item.page, id: String(item.pexelsId) },
    license: manifest.license,
    ...(isItem(e) && e.hotspot ? { hotspot: e.hotspot } : {}),
  }
}

/** Upload the cached files, write their metadata and file them into folders (created by path, "Photography/Nature"). */
export async function uploadDemoMedia(app: App, ctx: Ctx, manifest: DemoMediaManifest, cache: { items: CachedDemoFile<DemoMediaItem>[]; derived: CachedDemoFile<DemoMediaDerived>[] }): Promise<DemoMediaSet> {
  const lib = mediaLibrary(app)
  const files = [...cache.items, ...cache.derived] as CachedDemoFile<DemoMediaItem | DemoMediaDerived>[]
  const uploaded = await Promise.all(files.map(async ({ entry, bytes }) => {
    const kind = isItem(entry) && entry.kind === 'video' ? 'file' : 'image'
    const r = await app.uploadAsset(ctx, bytes, { kind, filename: entry.filename, title: entry.title, ...(entry.alt ? { altText: entry.alt } : {}) })
    lib.update(ctx, r.document._id, demoMediaFields(entry, manifest))
    return [entry, r.document] as const
  }))
  const set: DemoMediaSet = { byKey: {}, replaced: {}, entries: {} }
  for (const [entry, doc] of uploaded) {
    set.byKey[entry.key] = doc
    set.entries[entry.key] = entry
    if (isItem(entry) && entry.replaces) set.replaced[entry.replaces] = entry.key
  }
  // Folders, by path; the moves are grouped per folder.
  const folders = assetFolders(app)
  const ids = new Map<string, string>()
  const folderId = (path: string): string => {
    if (ids.has(path)) return ids.get(path)!
    const parts = path.split('/')
    const parent = parts.length > 1 ? folderId(parts.slice(0, -1).join('/')) : undefined
    const id = folders.create(ctx, { name: parts.at(-1)!, parent }).folder.id
    ids.set(path, id)
    return id
  }
  const byFolder = new Map<string, string[]>()
  for (const [entry, doc] of uploaded) byFolder.set(entry.folder, [...(byFolder.get(entry.folder) ?? []), doc._id])
  for (const [path, assetIds] of [...byFolder].sort(([a], [b]) => a.localeCompare(b))) await mediaLibrary(app).bulk(ctx, { action: 'update', ids: assetIds, folder: folderId(path) })
  return set
}

const ref = (doc: Doc) => ({ _type: 'reference', _ref: doc._id })
const image = (doc: Doc, extra: Record<string, unknown> = {}) => ({ _type: 'image', asset: ref(doc), ...extra })

/** A video value of an uploaded clip: its poster, size, duration and text alternative from the manifest. */
export function demoVideo(set: DemoMediaSet, key: string, extra: Record<string, unknown> = {}): Record<string, unknown> | null {
  const doc = set.byKey[key], item = set.entries[key] as DemoMediaItem | undefined
  if (!doc || !item || !isItem(item) || item.kind !== 'video') return null
  const poster = item.poster ? set.byKey[item.poster] : undefined
  const meta = (doc.metadata ?? {}) as { duration?: number; dimensions?: { width: number; height: number }; codec?: string }
  return {
    _type: 'video', asset: ref(doc), mimeType: doc.mimeType,
    ...(meta.duration ? { duration: meta.duration } : {}), ...(meta.dimensions ? { width: meta.dimensions.width, height: meta.dimensions.height } : {}), ...(meta.codec ? { codec: meta.codec } : {}),
    ...(poster ? { poster: image(poster) } : {}),
    alt: item.alt ?? item.title, description: `${item.title}. Video: ${item.photographer} / Pexels.`,
    ...extra,
  }
}

/**
 * The additions only real media can show, written into the seeded documents (drafts and published versions alike, so
 * a pending draft does not undo them). Each one needs its files in the cache; a missing file skips its addition.
 * Returns the ids of the documents it changed. Running it again replaces the additions instead of adding them twice.
 */
export function placeDemoMedia(app: App, ctx: Ctx, set: DemoMediaSet): string[] {
  const placed: string[] = []
  const has = (...keys: string[]) => keys.every((k) => set.byKey[k])
  const edit = (id: string, change: (d: Doc) => Record<string, unknown> | null) => {
    for (const v of [id, `drafts.${id}`]) {
      const d = app.store.load(ctx.ds).get(v) // read again: an earlier edit may have changed it
      if (!d) continue
      const patch = change(d)
      if (!patch) continue
      app.content.mutate(ctx, [{ patch: { id: v, set: patch } } as never])
      if (!placed.includes(id)) placed.push(id)
    }
  }
  type Block = { _key?: string; _type?: string } & Record<string, unknown>
  /** `list` without the block of `key`, with `block` inserted at `at` (the end by default). */
  const put = (list: unknown, block: Block, at?: (l: Block[]) => number) => {
    const rest = (Array.isArray(list) ? list as Block[] : []).filter((b) => b._key !== block._key)
    const i = at ? at(rest) : rest.length
    return [...rest.slice(0, i), block, ...rest.slice(i)]
  }
  const gallery = (key: string, display: 'grid' | 'carousel', items: [string, string][]) => ({ _type: 'gallery', _key: key, display,
    images: items.filter(([k]) => set.byKey[k]).map(([k, caption]) => ({ ...image(set.byKey[k]), _key: k, caption })) })

  // About: the team at work (a grid of 4:5 and square photos) and a clip of the team's last event.
  const team = gallery('media-team', 'grid', [['team-desk', 'Planning a launch at the big table'], ['team-laughing', 'Friday review'], ['team-review', 'Reading a draft together'], ['planning-flat-lay', 'The week, planned on paper']])
  if (team.images.length) edit('about', (d) => ({ sections: put(d.sections, team) }))
  if (has('video-applause')) edit('about', (d) => ({ sections: put(d.sections, { _type: 'video', _key: 'media-video', file: { _type: 'file', asset: ref(set.byKey['video-applause']) }, caption: 'Thank you for building with us.' }) }))
  // Team: the centered hero becomes a split hero with a portrait (2:3) photo of the office.
  if (has('team-portrait')) edit('team', (d) => {
    const sections = (d.sections as Block[] | undefined) ?? []
    const photo = image(set.byKey['team-portrait'])
    return sections[0]?._type === 'hero' ? { sections: [{ ...sections[0], variant: 'split', image: photo }, ...sections.slice(1)] } : null
  })
  // Services: a full-bleed hero on a panorama (21:9 or wider): the `hero` preset crops it to 16:9 on the website.
  if (has('panorama-city')) edit('services', (d) => {
    const sections = (d.sections as Block[] | undefined) ?? []
    return sections[0]?._type === 'hero' ? { sections: [{ ...sections[0], variant: 'background', image: image(set.byKey['panorama-city']) }, ...sections.slice(1)] } : null
  })
  // Web design: the formats next to JPEG (a PNG with transparency, WebP, AVIF and an animated GIF, made by the fetch),
  // and one gallery with every frame (9:16, 2:3, 4:5, 1:1).
  const formats = gallery('media-formats', 'grid', [['cutout-png', 'PNG with transparency, cut out of its white background'], ['texture-webp', 'WebP'], ['architecture-avif', 'AVIF'], ['pan-gif', 'An animated GIF: eight frames, a slow pan']])
  if (formats.images.length) edit('web-design', (d) => ({ sections: put(d.sections, formats) }))
  const frames = gallery('media-frames', 'carousel', [['spiral-staircase', '9:16, a story'], ['waterfall-tall', '9:16 again, from nature'], ['desk-blue-jacket', '2:3, the frame of most cameras held upright'],
    ['food-bowl', '4:5, a social post'], ['texture-stone', '1:1, a square texture'], ['skyscraper', '2:3 at almost 8000 px, the largest file']])
  if (frames.images.length) edit('web-design', (d) => ({ sections: put(d.sections, frames) }))
  // The video guide: a portrait (9:16) clip after the landscape one.
  const portrait = demoVideo(set, 'video-portrait', { _key: 'media-portrait' })
  if (portrait) edit('video-on-a-fast-website', (d) => ({ body: put(d.body, portrait as Block, (l) => { const i = l.findIndex((b) => b._type === 'video'); return i < 0 ? l.length : i + 1 }) }))
  // The photo story: the panorama before the trip's carousel, and the moonrise (6048 px) at the carousel's end.
  if (has('tatras-moonrise')) edit('summit-venue-photo-story', (d) => ({ body: (d.body as Block[]).map((b) => b._type === 'gallery' && b.display === 'carousel'
    ? { ...b, images: put(b.images, { ...image(set.byKey['tatras-moonrise']), _key: 'media-moonrise', caption: 'The peak at moonrise, from the hut' }) } : b) }))
  // The podcast episode: the recording booth, after the player.
  if (has('studio-microphone')) edit('separe-sessions-1', (d) => Array.isArray(d.body) ? ({ body: put(d.body, { ...image(set.byKey['studio-microphone']), _type: 'inlineImage', _key: 'media-booth', caption: 'Where Separe Sessions is recorded' }, (l) => Math.min(1, l.length)) }) : null)
  if (has('panorama-mountains')) edit('summit-venue-photo-story', (d) => ({ body: put(d.body, { ...image(set.byKey['panorama-mountains']), _type: 'inlineImage', _key: 'media-panorama', caption: 'The ridge above the lake, the morning after the summit' },
    (l) => { const i = l.findIndex((b) => b._type === 'gallery' && b.display === 'carousel'); return i < 0 ? l.length : i } ) }))
  // The field showcase: the 4K clip in its video field.
  const uhd = demoVideo(set, 'video-4k')
  if (uhd) edit('field-showcase', () => ({ clip: uhd }))
  return placed
}
