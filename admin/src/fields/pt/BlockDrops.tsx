// TES-351: files and links that turn into blocks in the Portable Text editor (the form input and writing mode).
//  - Drop several image files: they are uploaded and become one gallery block where they were dropped (when the field
//    takes a gallery; else image blocks). One image becomes an image block (when the field takes one; else a gallery).
//    Images dropped onto a gallery block are added to that gallery.
//  - Paste files from the clipboard (a screenshot, an image copied in a browser, files copied in the file manager):
//    the same blocks, below the line with the cursor. An empty line is replaced.
//  - Other files: a video becomes a video block and any other file a file block, when the field takes one. A file the
//    field has no block for is refused with a message that names what the field takes.
//  - Paste a lone link on an empty line: it is written as text first, then (once the server has resolved its title and
//    thumbnail, or failed to) replaced by an embed block in one step, so a single undo brings the link text back.
//  - TES-723: paste HTML with images (a web page, a document): each <img> becomes an image block where it stood, added
//    after the paste (pt/pasted-images.ts); one that cannot be added says why in its block.
import { useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useEditor } from '@portabletext/editor'
import { defineBehavior, effect, forward, raise, type Behavior } from '@portabletext/editor/behaviors'
import { BehaviorPlugin } from '@portabletext/editor/plugins'
import * as selectors from '@portabletext/editor/selectors'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { ImagePlus } from 'lucide-react'
import { newKey } from '@/lib/pt'
import { useForm } from '../context'
import { describeError } from '@/lib/api'
import { qk } from '@/lib/queries'
import { isPrivateDocument } from '@/lib/forms'
import { precheck } from '../assets'
import { useImageUploads } from '../GalleryInput'
import { embedValueFrom } from '../EmbedInput'
import { blockText } from './format'
import { loneUrl } from './block-preview'
import { blockTypeFor, type PTInsertItem } from './insert-items'
import { dataUrlFile, hasMarkers, markImages, setPasteState, sourceOf, splitAtMarkers, type PastedImage } from './pasted-images'

type Obj = Record<string, any>
const RESOLVE_TIMEOUT_MS = 4000
const allFiles = (dt: DataTransfer | null | undefined): File[] => [...(dt?.files ?? [])]
const isImage = (f: File) => f.type.startsWith('image/')
const isVideo = (f: File) => f.type.startsWith('video/')
const isAudio = (f: File) => f.type.startsWith('audio/')
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const hasFiles = (dt: DataTransfer | null | undefined) => !!dt && [...dt.types].includes('Files')
const imageValue = (ref: string) => ({ _type: 'image', _key: newKey(), asset: { _type: 'reference', _ref: ref } })

export function BlockDropsAndPastes({ items }: { items: PTInsertItem[] }) {
  const editor = useEditor()
  const f = useForm()
  const galleryType = blockTypeFor(items, 'gallery')
  const imageType = blockTypeFor(items, 'image')
  const embedType = blockTypeFor(items, 'embed')
  const videoType = blockTypeFor(items, 'video')
  const fileType = blockTypeFor(items, 'file')
  const audioType = blockTypeFor(items, 'audio') // TES-722
  const qc = useQueryClient()
  const { upload } = useImageUploads()
  const [hint, setHint] = useState<string | null>(null)
  const clear = useRef<ReturnType<typeof setTimeout>>(undefined)
  const showHint = (text: string) => { setHint(text); clearTimeout(clear.current); clear.current = setTimeout(() => setHint(null), 200) }
  const uploadRef = useRef(upload)
  uploadRef.current = upload

  /** What the field can hold of the files, and a message for the ones it cannot. */
  const sort = (files: File[]) => {
    const images = galleryType || imageType ? files.filter(isImage) : []
    const videos = videoType ? files.filter(isVideo) : []
    const audios = audioType ? files.filter(isAudio) : []
    const others = fileType ? files.filter((x) => !images.includes(x) && !videos.includes(x) && !audios.includes(x)) : []
    const refused = files.length - images.length - videos.length - audios.length - others.length
    if (refused) {
      const takes = [galleryType || imageType ? 'images' : '', videoType ? 'videos' : '', audioType ? 'audio' : '', fileType ? 'files' : ''].filter(Boolean)
      toast.warning(`${plural(refused, 'file')} not added`, { description: takes.length ? `This text takes ${takes.join(', ').replace(/, ([^,]*)$/, ' and $1')}. Other blocks are added to the field in the schema.` : 'This text takes no images or files. Add an image block to the field in the schema.' })
    }
    return { images, videos, audios, others }
  }

  /** Upload one file that is not an image; the asset document, or nothing when the upload failed (a toast says why). */
  const uploadFile = async (file: File) => {
    if (!precheck(file, undefined)) return null
    try { return (await f.papi.upload(f.ds, file, 'files', { private: isPrivateDocument(f.typeDef, f.doc) })).document }
    catch (e) { const d = describeError(e); toast.error(`${file.name}: ${d.title}`, { description: d.description }); return null }
  }

  /**
   * Upload the files, then insert the block(s) at the position (a drop: before or after the block; a paste: below
   * the line with the cursor, or in place of an empty line) or append to the gallery block dropped on.
   */
  const addFiles = async (all: File[], at: Obj | null, placement: 'before' | 'after' | 'auto', galleryKey?: string) => {
    const { images, videos, audios, others } = sort(all)
    const count = images.length + videos.length + audios.length + others.length
    if (!count) return
    const ids: string[] = []
    const blocks: Obj[] = []
    const id = toast.loading(`Uploading ${plural(count, images.length === count ? 'image' : 'file')}…`)
    try {
      if (images.length) await uploadRef.current(images, Infinity, (assetId) => ids.push(assetId))
      for (const file of [...videos, ...audios, ...others]) {
        const doc = await uploadFile(file)
        if (!doc) continue
        const asset = { _type: 'reference', _ref: doc._id }
        const media = videos.includes(file) ? videoType : audios.includes(file) ? audioType : null
        blocks.push(media ? { _type: media, _key: newKey(), asset, ...(doc.mimeType ? { mimeType: doc.mimeType } : {}) } : { _type: fileType!, _key: newKey(), asset })
      }
      if (blocks.length) qc.invalidateQueries({ queryKey: qk.assets(f.pid, f.ds) })
    } finally { toast.dismiss(id) }
    if (galleryKey && ids.length) {
      const block = (editor.getSnapshot().context.value as Obj[]).find((b) => b?._key === galleryKey)
      if (block) {
        editor.send({ type: 'block.set', at: [{ _key: galleryKey }], props: { images: [...(Array.isArray(block.images) ? block.images : []), ...ids.map(imageValue)] } } as never)
        toast.success(`Added ${plural(ids.length, 'image')} to the gallery`)
        ids.length = 0
      }
    }
    if (ids.length) {
      blocks.unshift(...(ids.length === 1 && imageType ? [{ _type: imageType, _key: newKey(), asset: { _type: 'reference', _ref: ids[0] } }]
        : galleryType ? [{ _type: galleryType, _key: newKey(), images: ids.map(imageValue) }]
        : ids.map((r) => ({ _type: imageType!, _key: newKey(), asset: { _type: 'reference', _ref: r } }))))
    }
    if (!blocks.length) return
    // The cursor may be gone by now (the upload took a while, the editor lost focus): then the blocks go to the end.
    const value = editor.getSnapshot().context.value as Obj[]
    const key = (at?.anchor?.path?.[0] as { _key?: string } | undefined)?._key
    const there = !!key && value.some((b) => b?._key === key)
    editor.send({ type: 'insert.blocks', blocks, placement: there ? placement : 'after', ...(there ? { at } : {}), select: 'end' } as never)
  }

  /** Resolve a pasted link, then swap its text block for an embed block (one undo step: custom.embed link). */
  const embedLink = async (url: string, key: string) => {
    let value: Obj = { url }
    try {
      const r = await Promise.race([f.papi.send('/embed/resolve', { method: 'POST', body: { url } }), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), RESOLVE_TIMEOUT_MS))])
      value = embedValueFrom(url, r)
    } catch { /* keep the bare link: the embed works without its preview, and Refresh in its panel tries again */ }
    const { _type: _t, ...props } = value
    editor.send({ type: 'custom.embed link', key, url, value: props } as never)
  }

  /**
   * TES-723: add the images of a paste to their (empty) image blocks, a few at a time. A failure marks its block and
   * never stops the others; the paste itself is already in the text.
   */
  const addPasted = async (placed: { key: string; image: PastedImage }[], skipped: number) => {
    if (skipped) toast.info(`${plural(skipped, 'more image')} not added`, { description: `One paste adds at most ${placed.length} images. Add the others one by one.` })
    if (!placed.length) return
    for (const p of placed) setPasteState(p.key, { state: 'adding', src: p.image.src })
    const loading = toast.loading(`Adding ${plural(placed.length, 'pasted image')}…`)
    const priv = isPrivateDocument(f.typeDef, f.doc)
    let failed = 0
    const one = async ({ key, image }: { key: string; image: PastedImage }, i: number) => {
      const fail = (reason: string) => { failed++; setPasteState(key, { state: 'failed', src: image.src, reason }) }
      const source = sourceOf(image.src)
      if (source.kind === 'none') return fail(source.reason)
      try {
        let id: string
        if (source.kind === 'data') {
          const file = dataUrlFile(image.src, i)
          if (!file) return fail('The pasted data is not an image Separe can read.')
          if (!precheck(file, undefined)) return fail('The image is larger than this project allows.')
          id = (await f.papi.upload(f.ds, file, 'images', { private: priv })).document._id
        } else id = (await f.papi.importUrl(f.ds, source.url, { kind: 'image', private: priv, ...(image.alt ? { altText: image.alt } : {}) })).document._id
        const there = (editor.getSnapshot().context.value as Obj[]).some((b) => b?._key === key)
        if (there) editor.send({ type: 'block.set', at: [{ _key: key }], props: { asset: { _type: 'reference', _ref: id } } } as never)
        setPasteState(key, null)
      } catch (e) {
        const d = describeError(e)
        fail([d.title, d.description].filter(Boolean).join('. '))
      }
    }
    // Three at a time: a page with many images does not queue every request at once.
    const queue = placed.map((p, i) => [p, i] as const)
    const worker = async () => { for (let next = queue.shift(); next; next = queue.shift()) await one(next[0], next[1]) }
    try { await Promise.all([worker(), worker(), worker()]) } finally { toast.dismiss(loading) }
    qc.invalidateQueries({ queryKey: qk.assets(f.pid, f.ds) })
    if (failed) toast.warning(`${plural(failed, 'pasted image')} not added`, { description: 'Each one says why in its block. Choose the image there, or remove the block.' })
    else toast.success(`Added ${plural(placed.length, 'pasted image')}`)
  }

  const behaviors = useMemo(() => {
    const out: Behavior[] = []
    // TES-723: HTML with images: the editor's converter reads the text (it drops images); each image becomes an image
    // block where it stood, and is added after the paste.
    if (imageType) {
      out.push(defineBehavior({
        on: 'deserialize.data',
        guard: ({ snapshot, event }) => {
          if (event.mimeType !== 'text/html') return false
          const marked = markImages(event.data)
          if (!marked) return false
          const converter = snapshot.context.converters.find((c) => c.mimeType === 'text/html')
          const r = converter?.deserialize({ snapshot, event: { type: 'deserialize', data: marked.html } })
          if (!r || r.type !== 'deserialization.success') return false
          const data = r.data as Obj[]
          if (!hasMarkers(data)) return marked.skipped ? { blocks: data, placed: [], skipped: marked.skipped } : false
          return { ...splitAtMarkers(data, marked.images, imageType, newKey), skipped: marked.skipped }
        },
        actions: [({ event }, { blocks, placed, skipped }) => [
          raise({ type: 'deserialization.success', mimeType: 'text/html', data: blocks, originEvent: event.originEvent } as never),
          effect(() => { void addPasted(placed, skipped) }),
        ]],
      }))
    }
    // Registered for every field: a field without a block for the files says so instead of opening the file in the tab.
    out.push(defineBehavior({
      on: 'drag.dragover',
      guard: ({ event }) => hasFiles(event.originEvent.dataTransfer),
      actions: [() => [effect(() => showHint(galleryType ? 'Drop images to add them as a gallery' : imageType ? 'Drop images to add them' : 'Drop files to add them'))]],
    }))
    out.push(defineBehavior({
      on: 'drag.drop',
      guard: ({ snapshot, event }) => {
        const files = allFiles(event.originEvent.dataTransfer)
        if (!files.length) return false
        const key = (event.position.selection.anchor.path[0] as { _key?: string } | undefined)?._key
        const target = (snapshot.context.value as Obj[]).find((b) => b?._key === key)
        const galleryKey = target && galleryType && target._type === galleryType ? target._key as string : undefined
        return { files, at: event.position.selection, placement: event.position.block === 'start' ? 'before' as const : 'after' as const, galleryKey }
      },
      actions: [(_, { files, at, placement, galleryKey }) => [effect(() => { setHint(null); void addFiles(files, at, placement, galleryKey) })]],
    }))
    out.push(defineBehavior({
      on: 'clipboard.paste',
      guard: ({ snapshot, event }) => {
        const dt = event.originEvent.dataTransfer
        const files = allFiles(dt)
        // Text copied in a spreadsheet or a word processor also carries a picture of itself: that paste stays text.
        if (!files.length || dt.getData('text/plain').trim()) return false
        // An empty line is replaced; in a line with text the blocks go below it, so a paste never splits a sentence.
        const node = selectors.getFocusTextBlock(snapshot)?.node as Obj | undefined
        return { files, at: snapshot.context.selection as Obj | null, placement: node && blockText(node) === '' ? 'auto' as const : 'after' as const }
      },
      actions: [(_, { files, at, placement }) => [effect(() => { void addFiles(files, at, placement) })]],
    }))
    if (embedType) {
      out.push(defineBehavior({
        on: 'clipboard.paste',
        guard: ({ snapshot, event }) => {
          const url = loneUrl(event.originEvent.dataTransfer.getData('text/plain'))
          if (!url) return false
          const block = selectors.getFocusTextBlock(snapshot)
          const node = block?.node as Obj | undefined
          if (!node || blockText(node) !== '' || node.listItem || (node.style ?? 'normal') !== 'normal') return false
          return { url, key: node._key as string }
        },
        // The link goes in as text (its own undo step); the swap to an embed comes later in one step of its own.
        actions: [({ event }, { url, key }) => [forward(event), effect(() => { void embedLink(url, key) })]],
      }))
      out.push(defineBehavior<{ key: string; url: string; value: Obj }, 'custom.embed link', { block: Obj }>({
        on: 'custom.embed link',
        guard: ({ snapshot, event }) => {
          const block = (snapshot.context.value as Obj[]).find((b) => b?._key === event.key)
          // Only while the line still holds just that link (the editor may have kept typing meanwhile).
          return !!block && block._type === 'block' && blockText(block).trim() === event.url ? { block } : false
        },
        actions: [({ event }, { block }) => [
          raise({ type: 'insert.block', block: { _type: embedType, _key: newKey(), ...event.value }, placement: 'after', at: { anchor: { path: [{ _key: block._key }], offset: 0 }, focus: { path: [{ _key: block._key }], offset: 0 } }, select: 'end' } as never),
          raise({ type: 'delete.block', at: [{ _key: block._key }] } as never),
        ]],
      }))
    }
    return out
  }, [galleryType, imageType, embedType, videoType, fileType, audioType]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      {behaviors.length > 0 && <BehaviorPlugin behaviors={behaviors} />}
      {hint && createPortal(
        <div role="status" className="pointer-events-none fixed inset-x-0 bottom-6 z-[80] flex justify-center px-4" data-testid="pt-drop-hint">
          <span className="inline-flex items-center gap-2 rounded-full border bg-popover px-3 py-1.5 text-sm text-popover-foreground shadow-lg"><ImagePlus className="size-4 text-primary" />{hint}</span>
        </div>, document.body)}
    </>
  )
}
