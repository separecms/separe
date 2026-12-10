// 0.28 (W2): block objects inside Portable Text look like what they are while editing (Sanity's model): an image shows
// the image with its caption and alt text, a callout reads as its tone, code as a snippet, anything else as a card built
// from the schema's preview. Studio plugins can replace a type's preview (`portableTextBlocks`); a crashing plugin
// preview falls back to the built-in one. Selecting a block shows a toolbar (Edit, Move up/down, Remove); Edit opens the
// member's form in a side sheet and changes apply live. Inline objects (members of the block's own `of`) are chips.
// 0.30 (TES-351): the article blocks show their content (gallery thumbnails, code, a table, an embed card; ArticlePreviews)
// and open their own field input (GalleryFieldInput, CodeInput, TableInput, EmbedInput) in the same side sheet.
// TES-391: video blocks (the video field type) preview their poster and open VideoInput; code previews are highlighted.
// TES-522 (0.77): a linked view (databaseView) shows the view's rows, read with the reader's access (pt/LinkedView.tsx,
// loaded with the first linked view), and opens DatabaseViewInput to pick the view.
// TES-722: Notion's basic blocks (pt/NotionBlockPreviews.tsx): a callout and a toggle's title are edited in place, a table
// of contents lists the live headings; files and audio show what they are; media blocks are added through the chooser
// (pt/MediaChooser.tsx), so a cancelled choice leaves no empty block.
import { createContext, lazy, Suspense, useContext, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { useEditor, useEditorSelector, type BlockObjectRenderProps, type InlineObjectRenderProps } from '@portabletext/editor'
import * as selectors from '@portabletext/editor/selectors'
import { ArrowDown, ArrowUp, Code2, Copy, FileIcon, ImageIcon, Hash, Loader2, Maximize2, MessageSquarePlus, MoreHorizontal, Music, Pencil, Trash2, TriangleAlert, type LucideIcon } from 'lucide-react'
import { ImageLightbox, assetLightboxImage } from '@/components/media/ImageLightbox'
import { useDocumentComments } from '@/lib/comments' // feat/comment-attachments
import { CommentMarker, useBlockThreads } from '@/components/comments/inline'
import { BlockPresence } from '@/components/realtime/Presence' // TES-592
import { assetUrl, baseId, kindOf, memberTitle, memberTypeName, namedType, resolveFields } from '@/lib/schema'
import { display, mediaRef } from '@/lib/preview'
import { isPrivateRef, useAssetHref, useRefUrl } from '@/lib/forms'
import { typeIcon } from '@/lib/icons'
import type { FieldDef, MemberDef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { PluginBoundary } from '@/components/plugins/PluginBoundary'
import { pluginIcon, usePluginPortableTextBlock } from '@/components/plugins/PluginsProvider'
import { TONES } from '../MessageInput'
import { useForm, issuesUnder } from '../context'
import { FieldList } from '../Field'
import { ImageInput } from '../ImageInput'
import { memberIcon } from '../ArrayInput'
import { libraryAlt, useAltLang, useAssetDoc } from '../assets'
import { codeOf, hotspotPosition, previewImageUrl, refDims, selectPath, snippet, toneOf, type Tone } from './block-preview'
import { imageFocus, type FocusSource } from '../focal'
import { EmbedPreview, GalleryPreview, TablePreview, VideoBlockPreview } from './ArticlePreviews'
import { HighlightedCode } from './HighlightedCode'
import { fieldEntry } from '../registry'
import { useImageUploads } from '../GalleryInput'
import { newKey } from '@/lib/pt'
import { unsyncedBlocks } from '@separecms/fields' // 0.93: the copy MCP unsync_block makes too
import { toast } from 'sonner'
import { useBlockLink } from './links'
import { EmptyState } from '@/components/app/common'
import { MediaChooser, MEDIA_KINDS, type MediaKind, type MediaRequest } from './MediaChooser' // TES-722
import { AudioBlockPreview, CalloutBlock, DividerPreview, FileBlockPreview, TableOfContentsBlock, ToggleBlock } from './NotionBlockPreviews'
import { usePasteState } from './pasted-images' // TES-723
import { useFolded } from './toggle-headings' // TES-723
import { BreadcrumbBlock, ButtonBlock, ColumnsBlock, EquationBlock } from './NotionLayoutPreviews' // TES-723

/** TES-351: value types whose block opens the type's own field input in the side sheet (not a list of fields). */
export const VALUE_BLOCK_KINDS = new Set(['gallery', 'code', 'table', 'embed', 'video', 'databaseView', 'syncedBlock', // TES-391: video; TES-522: linked views; TES-482 (N4): synced blocks
  'audio', 'callout', 'divider', 'toggle', 'tableOfContents', // TES-722
  'columns', 'equation', 'button', 'breadcrumb']) // TES-723
/** TES-722: blocks edited in place in the text (not dragged by their body: the handle moves them). */
const IN_PLACE_KINDS = new Set(['callout', 'toggle'])
// TES-522 (0.77): the linked view's rows and layouts load with the first linked view on a page.
const LinkedView = lazy(() => import('./LinkedView'))
// TES-482 (N4): a synced block shows its original's body inline.
const SyncedBlockView = lazy(() => import('./SyncedBlockView'))

type Obj = Record<string, any>
type IconC = ComponentType<{ className?: string }>
/** A block object (`key`) or an inline object (`child`) inside the text block `key`. */
interface Target { key: string; child?: string }

interface HostCtx { edit: (t: Target) => void; basePath: string; /** TES-722: open the media chooser */ choose: (req: MediaRequest) => void; members: MemberDef[]
  /** TES-722: the block handle moves blocks (page body, writing mode): block objects are not dragged by their body. */ handle?: boolean }
const Host = createContext<HostCtx | null>(null)

// ------------------------------------------------------------------------------------------------ host + edit sheet

/**
 * Wraps the editor (inside EditorProvider) and renders the side sheet that edits a block or inline object. The sheet
 * lives outside PortableTextEditable so its inputs never take part in the editor's own event handling.
 */
export function BlockObjectHost({ members, basePath, readOnly, handle, children }: { members: MemberDef[]; basePath: string; readOnly?: boolean; handle?: boolean; children: ReactNode }) {
  const editor = useEditor()
  const [target, setTarget] = useState<Target | null>(null)
  // TES-722: the media chooser, and where its block goes (the selection when it opened).
  const [media, setMedia] = useState<MediaRequest | null>(null)
  const at = useRef<Obj | null>(null)
  const choose = (req: MediaRequest) => {
    if (readOnly) return
    at.current = editor.getSnapshot().context.selection as Obj | null
    setMedia({ ...req, member: req.member ?? members.find((m) => memberTypeName(m) === req.type) })
  }
  const chosen = (req: MediaRequest, value: Obj) => {
    if (req.key) { editor.send({ type: 'block.set', at: [{ _key: req.key }], props: value } as never); return }
    const blocks = editor.getSnapshot().context.value as Obj[]
    const key = (at.current?.anchor?.path?.[0] as { _key?: string } | undefined)?._key
    const there = !!key && blocks.some((b) => b?._key === key)
    // A block added on the last line gets an empty line after it, so writing can go on below it (as the slash menu does).
    const last = there && blocks[blocks.length - 1]?._key === key
    editor.send({ type: 'insert.block', block: { _type: req.type, _key: newKey(), ...value }, placement: there ? 'auto' : 'after', ...(there ? { at: at.current } : {}), select: 'end' } as never)
    if (last) editor.send({ type: 'insert.block', block: emptyLine(), placement: 'after', select: 'none' } as never)
    editor.send({ type: 'focus' })
  }
  // Closed (chosen or cancelled): the caret goes back where it was.
  const closeChooser = () => {
    setMedia(null)
    const sel = at.current
    const blocks = editor.getSnapshot().context.value as Obj[]
    const key = (sel?.anchor?.path?.[0] as { _key?: string } | undefined)?._key
    requestAnimationFrame(() => {
      // The dialog gave the focus back to the page: the text takes it again (the editor's own focus thinks it has it).
      const el = key ? document.querySelector(`[data-block-key="${CSS.escape(key)}"], [data-pt-key="${CSS.escape(key)}"]`)?.closest<HTMLElement>('[data-pt-editor]') : null
      el?.focus({ preventScroll: true })
      if (sel && key && blocks.some((b) => b?._key === key) && (editor.getSnapshot().context.value as Obj[]).some((b) => b?._key === key)) editor.send({ type: 'select', at: sel } as never)
      editor.send({ type: 'focus' })
    })
  }
  const ctx: HostCtx = { edit: (t) => { if (!readOnly) setTarget(t) }, basePath, choose, members, handle }
  return (
    <Host.Provider value={ctx}>
      {children}
      {target && <BlockEditSheet target={target} members={members} basePath={basePath} onClose={() => setTarget(null)} key={`${target.key}.${target.child ?? ''}`} />}
      {!readOnly && <MediaChooser request={media} onClose={closeChooser} onChoose={chosen} />}
    </Host.Provider>
  )
}

/** An empty paragraph (writing goes on below a block). */
export const emptyLine = () => ({ _type: 'block', _key: newKey(), style: 'normal', markDefs: [], children: [{ _type: 'span', _key: newKey(), text: '', marks: [] }] })

/**
 * TES-722: after a block is inserted from a menu: its panel opens, except for blocks with nothing to set (a divider, a
 * table of contents) and blocks edited in place (a callout's text, a toggle's title take the focus).
 */
export function afterInsert(edit: (key: string) => void, key: string, kind: string | undefined) {
  if (kind === 'divider' || kind === 'tableOfContents' || kind === 'breadcrumb') return
  if (kind && IN_PLACE_KINDS.has(kind)) {
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(`[data-pt-key="${CSS.escape(key)}"] textarea`)?.focus())
    return
  }
  edit(key)
}

/** TES-722: open the media chooser for a member (no-op outside BlockObjectHost or read-only). */
export function usePTChooseMedia(): (req: MediaRequest) => void {
  const host = useContext(Host)
  return (req) => host?.choose(req)
}

/** Opens the side panel of a block object by its key (no-op outside BlockObjectHost or read-only). */
export function usePTEditBlock(): (key: string) => void {
  const host = useContext(Host)
  return (key) => host?.edit({ key })
}

/** Locate a target in the editor value: the node, its block index and (for inline objects) its child index. */
function locate(value: Obj[] | undefined, t: Target): { node: Obj | undefined; index: number; child: number } {
  const index = (value ?? []).findIndex((b) => b?._key === t.key)
  if (index < 0) return { node: undefined, index, child: -1 }
  if (!t.child) return { node: value![index], index, child: -1 }
  const children: Obj[] = Array.isArray(value![index].children) ? value![index].children : []
  const child = children.findIndex((c) => c?._key === t.child)
  return { node: child < 0 ? undefined : children[child], index, child }
}

function BlockEditSheet({ target, members, basePath, onClose }: { target: Target; members: MemberDef[]; basePath: string; onClose: () => void }) {
  const editor = useEditor()
  const f = useForm()
  const node = useEditorSelector(editor, (s) => locate(s.context.value as Obj[], target).node)
  const index = useEditorSelector(editor, (s) => locate(s.context.value as Obj[], target).index)
  const childIndex = useEditorSelector(editor, (s) => locate(s.context.value as Obj[], target).child)
  const member = node ? members.find((m) => memberTypeName(m) === node._type) : undefined
  const open = !!node && !!member
  const path = target.child ? `${basePath}[${index}].children[${childIndex}]` : `${basePath}[${index}]`

  const applySeq = useRef(0)
  const send = (props: Obj, removed: string[]) => {
    if (target.child) {
      const at = [{ _key: target.key }, 'children', { _key: target.child }] as any
      editor.send({ type: 'child.set', at, props })
      if (removed.length) editor.send({ type: 'child.unset', at, props: removed })
    } else {
      const at = [{ _key: target.key }] as any
      editor.send({ type: 'block.set', at, props })
      if (removed.length) editor.send({ type: 'block.unset', at, props: removed })
    }
  }
  const apply = (next: Obj) => {
    if (!node) return
    const { _key, _type, ...props } = next ?? {}
    const removed = Object.keys(node).filter((k) => !k.startsWith('_') && !(k in props))
    send(props, removed)
    // The editor can drop a set that arrives while it is still settling a change of its own (seen right after inserting a
    // block): check that the values landed and send them again on the next frames until they do.
    const landed = () => {
      const n = locate(editor.getSnapshot().context.value as Obj[], target).node
      return !!n && Object.entries(props).every(([k, v]) => JSON.stringify(n[k]) === JSON.stringify(v)) && removed.every((k) => n[k] === undefined)
    }
    // Only the latest change retries, so an older value never overwrites a newer one typed meanwhile.
    const seq = ++applySeq.current
    let tries = 0
    const check = () => { if (seq !== applySeq.current || landed() || ++tries > 10) return; send(props, removed); requestAnimationFrame(check) }
    requestAnimationFrame(check)
  }
  const title = member ? memberTitle(member, f.schema) : 'Block'
  const kind = member ? kindOf(member, f.schema) : 'unknown'
  return (
    // Not modal: no dimmed overlay, so the block's preview stays visible while its form changes it.
    <Sheet open={open} modal={false} onOpenChange={(o) => { if (!o) onClose() }}>
      <SheetContent side="right" className={cn('w-full gap-0', kind === 'gallery' || kind === 'table' ? 'sm:max-w-2xl' : kind === 'video' ? 'sm:max-w-lg' : 'sm:max-w-md')} data-testid="pt-block-sheet"
        // A side panel: clicks and focus elsewhere (the editor, the insert menu closing) keep it open; Done, × and Esc close it.
        onInteractOutside={(e) => e.preventDefault()}
        // On close, focus goes back to the text, unless the editor already clicked somewhere (into the text): moving focus
        // to the old trigger then would send the next keystrokes elsewhere.
        onCloseAutoFocus={(e) => { e.preventDefault(); if (!document.activeElement || document.activeElement === document.body) editor.send({ type: 'focus' }) }}>
        <SheetHeader className="border-b pr-12">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>Changes apply as you type.</SheetDescription>
        </SheetHeader>
        {/* TES-592: presence knows the block someone is in, also in its inputs that have no field path of their own. */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4" data-path={path}>
          {open && member && (kind === 'image'
            ? <ImageInput field={{ ...member, name: 'image', options: { ...(member.options ?? {}) } }} value={node} path={path} id={`pt-${target.key}`} onChange={(v) => apply({ ...(v ?? {}) })} />
            : VALUE_BLOCK_KINDS.has(kind) && fieldEntry(kind)
              ? <ValueInput kind={kind} member={member} node={node} path={path} id={`pt-${target.key}`} onChange={(v) => apply({ ...(v ?? {}) })} />
              : <FieldList fields={resolveFields(member, f.schema)} value={node} path={path} onChange={apply} />)}
        </div>
        <SheetFooter className="border-t sm:flex-row sm:justify-end"><Button type="button" onClick={onClose}>Done</Button></SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

function ValueInput({ kind, member, node, path, id, onChange }: { kind: string; member: MemberDef; node: Obj; path: string; id: string; onChange: (v: Obj | undefined) => void }) {
  const Input = fieldEntry(kind)!.Input
  return <Input field={{ ...member, name: member.name ?? kind }} value={node} path={path} id={id} onChange={onChange} />
}

// ------------------------------------------------------------------------------------------------ block objects

/** The schema handed to a plugin preview: the member with its resolved fields. */
function schemaTypeOf(member: MemberDef, schema: ReturnType<typeof useForm>['schema']) {
  const named = namedType(schema, member.type)
  return { name: memberTypeName(member), type: member.type, title: memberTitle(member, schema), description: member.description ?? named?.description, fields: resolveFields(member, schema), options: member.options }
}

function iconFor(member: MemberDef, schema: ReturnType<typeof useForm>['schema'], pluginIconRef?: unknown): IconC {
  if (pluginIconRef) return pluginIcon(pluginIconRef)
  const named = namedType(schema, member.type)
  if (named?.icon) return typeIcon(named)
  return memberIcon(member, schema)
}

export function BlockObject({ attributes, children, node, path, selected, readOnly, member }: BlockObjectRenderProps & { member: MemberDef }) {
  const editor = useEditor()
  const f = useForm()
  const host = useContext(Host)
  const value = node as Obj
  const type = memberTypeName(member)
  const plug = usePluginPortableTextBlock(type)
  const key = String(value._key)
  const index = useEditorSelector(editor, (s) => (s.context.value as Obj[]).findIndex((b) => b?._key === key))
  const count = useEditorSelector(editor, (s) => (s.context.value as Obj[]).length)
  const title = memberTitle(member, f.schema)
  const onEdit = () => host?.edit({ key })
  const copyLink = useBlockLink() // TES-482
  // feat/comment-attachments: comment on this block from its menu; its open threads show as a marker on it.
  const comments = useDocumentComments()
  const threads = useBlockThreads(host?.basePath, key)
  const commentOn = comments && host ? () => comments.start({ field: host.basePath, block: key }) : null
  const errors = host && index >= 0 ? issuesUnder(f.issueMap, `${host.basePath}[${index}]`).filter((i) => i.level === 'error').length : 0
  const Icon = iconFor(member, f.schema, plug?.icon)
  // TES-351: images dropped on a gallery block are uploaded and added to it.
  const { upload } = useImageUploads()
  const addToGallery = async (files: File[]) => {
    const ids: string[] = []
    const id = toast.loading(`Uploading ${files.length} image${files.length === 1 ? '' : 's'}…`)
    try { await upload(files, Infinity, (assetId) => ids.push(assetId)) } finally { toast.dismiss(id) }
    const cur = (editor.getSnapshot().context.value as Obj[]).find((b) => b?._key === key)
    if (!ids.length || !cur) return
    const images = [...(Array.isArray(cur.images) ? cur.images : []), ...ids.map((r) => ({ _type: 'image', _key: newKey(), asset: { _type: 'reference', _ref: r } }))]
    editor.send({ type: 'block.set', at: [{ _key: key }], props: { images } } as never)
  }
  // TES-522: a linked view's own filters and sort, changed from its header.
  const changeBlock = (patch: Obj) => {
    const props = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined))
    const removed = Object.keys(patch).filter((k) => patch[k] === undefined)
    if (Object.keys(props).length) editor.send({ type: 'block.set', at: [{ _key: key }], props } as never)
    if (removed.length) editor.send({ type: 'block.unset', at: [{ _key: key }], props: removed } as never)
  }
  // 0.93 (TES-482): Unsync a synced block: a copy of the original's blocks takes its place (new keys).
  const unsync = (blocks: unknown[]) => {
    const copies = unsyncedBlocks(blocks, newKey)
    const here = { anchor: { path: [{ _key: key }], offset: 0 }, focus: { path: [{ _key: key }], offset: 0 } }
    if (copies.length) editor.send({ type: 'insert.blocks', blocks: copies, placement: 'after', at: here, select: 'none' } as never)
    editor.send({ type: 'delete.block', at: [{ _key: key }] } as never)
    toast.success(copies.length ? 'Unsynced: the text is this page\'s own now' : 'Unsynced: the original was empty, so the block was removed')
  }
  const kind = kindOf(member, f.schema)
  const onChoose = MEDIA_KINDS.has(kind) && host ? () => host.choose({ kind: kind as MediaKind, type, member, key }) : undefined
  const fallback = <DefaultPreview member={member} value={value} icon={Icon} onEdit={onEdit} readOnly={readOnly} onDropFiles={addToGallery} onChangeBlock={changeBlock} onUnsync={unsync} onChoose={onChoose} />
  const Preview = plug?.preview
  const body = Preview && plug
    ? <PluginBoundary plugin={plug.plugin} where={`the “${title}” block preview`} fallback={fallback} fallbackLabel="the default preview">
        <Preview value={value} schemaType={schemaTypeOf(member, f.schema)} focused={selected} readOnly={readOnly} onEdit={onEdit} renderDefault={() => fallback} />
      </PluginBoundary>
    : fallback
  const at = path as any
  const folded = useFolded(key) // TES-723: in a closed toggle heading's section
  return (
    <div {...(attributes as object)} className="group/pt-block relative my-4" data-testid="pt-block" data-pt-type={type} data-pt-key={key} data-selected={selected || undefined} data-folded={folded || undefined} hidden={folded || undefined}>
      {children}
      <div contentEditable={false} draggable={!readOnly && !host?.handle && !IN_PLACE_KINDS.has(kind)}
        className={cn('relative rounded-lg transition-shadow select-none', selected ? 'ring-2 ring-ring' : 'hover:ring-1 hover:ring-ring/40', errors > 0 && !selected && 'ring-1 ring-destructive/60')}
        onDoubleClick={(e) => { if (!readOnly && !(e.target as HTMLElement).closest('button,a')) onEdit() }}>
        {body}
        {threads.length > 0 && <CommentMarker threads={threads} className="absolute -top-2.5 left-3" />}
        {host && <BlockPresence field={host.basePath} blockKey={key} className="absolute -top-3 right-3 z-[2]" />}{/* TES-592: who is in it */}
        {readOnly && commentOn && (
          <div className="absolute top-2 right-2 z-[1] opacity-0 transition-opacity group-hover/pt-block:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
            <Button type="button" size="icon-sm" variant="outline" className="size-7 bg-background/95" aria-label={`Comment on ${title}`} title={`Comment on ${title}`} onClick={commentOn} data-testid="pt-block-comment"><MessageSquarePlus /></Button>
          </div>
        )}
        {!readOnly && (
          <div data-testid="pt-block-toolbar"
            className={cn('absolute top-2 right-2 z-[1] flex items-center gap-0.5 rounded-md border bg-background/95 p-0.5 shadow-sm backdrop-blur transition-opacity',
              'opacity-0 group-hover/pt-block:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100', selected && 'opacity-100')}>
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2" onClick={onEdit} aria-label={`Edit ${title}`}><Pencil />Edit</Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button type="button" size="icon-sm" variant="ghost" className="size-7" aria-label={`${title} actions`}><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem onSelect={onEdit}><Pencil />Edit</DropdownMenuItem>
                <DropdownMenuItem disabled={index <= 0} onSelect={() => editor.send({ type: 'move.block up', at })}><ArrowUp />Move up</DropdownMenuItem>
                <DropdownMenuItem disabled={index < 0 || index >= count - 1} onSelect={() => editor.send({ type: 'move.block down', at })}><ArrowDown />Move down</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => editor.send({ type: 'insert.block', block: { ...value, _key: newKey() }, placement: 'after', at: { anchor: { path: [{ _key: key }], offset: 0 }, focus: { path: [{ _key: key }], offset: 0 } }, select: 'none' } as never)}><Copy />Duplicate</DropdownMenuItem>
                {copyLink && <DropdownMenuItem onSelect={() => copyLink(key)}><Hash />Copy link to block</DropdownMenuItem>}
                {commentOn && <DropdownMenuItem onSelect={commentOn} data-testid="pt-block-comment"><MessageSquarePlus />Comment</DropdownMenuItem>}
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => editor.send({ type: 'delete.block', at })}><Trash2 />Remove</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ built-in previews

/** TES-522: a linked view block's own filters, sort and filter mode. */
const ownOf = (v: Obj | undefined) => ({ ...(Array.isArray(v?.filter) ? { filter: v.filter } : {}), ...(Array.isArray(v?.sort) ? { sort: v.sort } : {}), ...(v?.filterMode === 'replace' ? { filterMode: 'replace' as const } : {}) })

function DefaultPreview({ member, value, icon, onEdit, readOnly, onDropFiles, onChangeBlock, onUnsync, onChoose }: { member: MemberDef; value: Obj; icon: IconC; onEdit: () => void; readOnly?: boolean; onDropFiles?: (files: File[]) => void
  /** TES-722: an empty media block opens the chooser (Upload, Choose from library). */
  onChoose?: () => void
  /** 0.93: a synced block's Unsync. */
  onUnsync?: (blocks: unknown[]) => void
  /** TES-522: set (or, undefined, remove) properties of the block itself (a linked view's own filters). */
  onChangeBlock?: (patch: Obj) => void }) {
  const f = useForm()
  const kind = kindOf(member, f.schema)
  const fields = resolveFields(member, f.schema)
  const names = fields.map((fd) => fd.name)
  const title = memberTitle(member, f.schema)
  if (kind === 'gallery') return <GalleryPreview value={value} title={title} onEdit={onEdit} readOnly={readOnly} onDropFiles={onDropFiles} />
  if (kind === 'table') return <TablePreview value={value} title={title} onEdit={onEdit} readOnly={readOnly} />
  if (kind === 'embed') return <EmbedPreview value={value} title={title} onEdit={onEdit} readOnly={readOnly} />
  if (kind === 'video') return <VideoBlockPreview value={value} title={title} onEdit={onEdit} readOnly={readOnly} /> // TES-391
  if (kind === 'databaseView') return <Suspense fallback={<LinkedViewLoading />}><LinkedView view={typeof value?.view === 'string' ? value.view : ''} onEdit={onEdit} readOnly={readOnly}
    own={ownOf(value)} page={typeof f.doc?._id === 'string' ? (f.doc._id.startsWith('versions.') ? f.doc._id : baseId(f.doc._id)) : undefined} onChangeOwn={readOnly ? undefined : onChangeBlock} /></Suspense>
  if (kind === 'syncedBlock') return <Suspense fallback={<LinkedViewLoading />}><SyncedBlockView value={value} onEdit={onEdit} onUnsync={onUnsync} readOnly={readOnly} /></Suspense>
  if (kind === 'code') return <CodePreview {...(codeOf(value, ['code']) ?? { code: '' })} highlightedLines={value?.highlightedLines} title={title} />
  if (kind === 'image') {
    return value?.asset?._ref
      ? <ImagePreview image={value} caption={textOf(value.caption, f.locale)} />
      : <PastedImageState blockKey={value?._key} onChoose={readOnly ? undefined : onChoose ?? onEdit}><EmptyMedia icon={ImageIcon} title={title} what="image" onChoose={onChoose ?? onEdit} readOnly={readOnly} /></PastedImageState>
  }
  // TES-722: Notion's basic blocks, and files and audio as what they are
  const change = onChangeBlock ?? (() => undefined)
  if (kind === 'divider') return <DividerPreview value={value} />
  if (kind === 'callout') return <CalloutBlock value={value} onChange={change} readOnly={readOnly} title={title} />
  if (kind === 'toggle') return <ToggleBlock value={value} onChange={change} onEdit={onEdit} readOnly={readOnly} title={title} />
  if (kind === 'tableOfContents') return <TableOfContentsBlock readOnly={readOnly} />
  // TES-723: columns, equations, buttons and breadcrumbs
  if (kind === 'columns') return <ColumnsBlock value={value} onEdit={onEdit} readOnly={readOnly} title={title} />
  if (kind === 'equation') return <EquationBlock value={value} onEdit={onEdit} readOnly={readOnly} />
  if (kind === 'button') return <ButtonBlock value={value} onEdit={onEdit} readOnly={readOnly} />
  if (kind === 'breadcrumb') return <BreadcrumbBlock />
  if (kind === 'file') return <FileBlockPreview value={value} empty={<EmptyMedia icon={FileIcon} title={title} what="file" onChoose={onChoose ?? onEdit} readOnly={readOnly} />} />
  if (kind === 'audio') return <AudioBlockPreview value={value} title={title} empty={<EmptyMedia icon={Music} title={title} what="recording" onChoose={onChoose ?? onEdit} readOnly={readOnly} />} />
  const imageField = fields.find((fd) => kindOf(fd, f.schema) === 'image' && value?.[fd.name]?.asset?._ref)
  if (imageField) {
    const caption = textOf(value.caption, f.locale) || firstText(value, fields, f, [imageField.name, 'alt'])
    return <ImagePreview image={value[imageField.name]} caption={caption} />
  }
  const code = codeOf(value, names)
  if (code) return <CodePreview {...code} title={title} />
  const tone = toneOf(value, names)
  if (tone) return <CalloutPreview tone={tone} value={value} fields={fields} title={title} />
  return <CardPreview member={member} value={value} fields={fields} icon={icon} title={title} />
}

/** While the linked view's code loads. */
function LinkedViewLoading() {
  return <div className="h-40 animate-pulse rounded-lg border bg-muted/40" aria-busy="true" aria-label="Loading the linked view" data-testid="linked-view-loading" />
}

const textOf = (v: unknown, locale: string) => (v === undefined || v === null ? '' : display(v, locale).trim())
const TEXTUAL = new Set(['string', 'text', 'url', 'email', 'slug', 'array'])
/** The first non-empty text-like field value (strings, text, slugs, Portable Text). */
function firstText(value: Obj, fields: FieldDef[], f: ReturnType<typeof useForm>, skip: string[] = []): string {
  for (const fd of fields) {
    if (skip.includes(fd.name) || !TEXTUAL.has(kindOf(fd, f.schema))) continue
    const t = textOf(value?.[fd.name], f.locale)
    if (t) return t
  }
  return ''
}

function ImagePreview({ image, caption }: { image: Obj; caption?: string }) {
  const f = useForm()
  const ref: string | undefined = image?.asset?._ref
  const asset = useAssetDoc(ref)
  const signed = useAssetHref(f.papi, f.ds, isPrivateRef(ref) ? asset.data : undefined)
  const url = isPrivateRef(ref) ? signed ?? '' : assetUrl(ref, f.pid, f.ds)
  // The field's own crop and hotspot, else the media library's defaults (TES-230), like the image field and the SDK.
  const { crop, hotspot } = imageFocus(image, asset.data as FocusSource | null | undefined)
  const inherited = libraryAlt(asset.data, useAltLang(), f.defaultLocale)
  const ownAlt = typeof image?.alt === 'string' ? image.alt.trim() : ''
  const alt = ownAlt || inherited
  const dims = refDims(ref)
  const small = !!dims && dims.w < 480
  const [large, setLarge] = useState(false)
  const name = asset.data?.title || asset.data?.originalFilename || alt || 'Image'
  return (
    <figure className="overflow-hidden rounded-lg border bg-card" data-testid="pt-image-preview">
      <div className="relative flex justify-center bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-[length:16px_16px]">
        {url
          ? <img src={previewImageUrl(url, ref, crop, 1200)} alt={alt} draggable={false} loading="lazy"
              className={cn('block max-h-[28rem] object-cover', small ? 'max-w-full' : 'w-full')} style={{ objectPosition: hotspotPosition(hotspot, crop) }} />
          : <div className="flex aspect-[16/9] w-full items-center justify-center"><ImageIcon className="size-6 text-muted-foreground" /></div>}
        {/* The whole image, large: the preview crops a tall one. */}
        {url && ref && (
          <Button type="button" size="icon-sm" variant="outline" aria-label={`View ${name} larger`} title="View larger" onClick={() => setLarge(true)} data-testid="pt-image-enlarge"
            className="absolute top-2 left-2 size-7 bg-background/95 opacity-0 shadow-sm transition-opacity group-hover/pt-block:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"><Maximize2 /></Button>
        )}
        {large && ref && <ImageLightbox images={[assetLightboxImage(f.pid, f.ds, ref, name)]} index={0} onIndex={() => {}} onClose={() => setLarge(false)} />}
      </div>
      <figcaption className="space-y-0.5 border-t px-3 py-2">
        {caption && <p className="text-sm">{caption}</p>}
        <p className="text-xs text-muted-foreground" data-testid="pt-image-alt">
          {alt
            ? <>Alt: {alt}{!ownAlt && <span className="opacity-80"> · from the media library</span>}</>
            : <span className="text-amber-700 dark:text-amber-400">No alt text</span>}
        </p>
      </figcaption>
    </figure>
  )
}

/** An image, file or audio block without its file: Choose opens the chooser (Upload, Choose from library). */
/** TES-723: a pasted image's block while it is being added, and why it was not (else the empty image block). */
function PastedImageState({ blockKey, onChoose, children }: { blockKey?: string; onChoose?: () => void; children: ReactNode }) {
  const s = usePasteState(blockKey)
  if (!s) return <>{children}</>
  const src = s.src.startsWith('data:') ? 'Image data from the clipboard' : s.src
  if (s.state === 'adding') return (
    <div role="status" aria-live="polite" className="flex items-center gap-3 rounded-lg border bg-muted/30 p-3 pr-24" data-testid="pt-pasted-image" data-state="adding">
      <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden />
      <div className="min-w-0"><p className="text-sm font-medium">Adding the pasted image…</p><p className="truncate text-xs text-muted-foreground">{src}</p></div>
    </div>
  )
  return (
    <div role="alert" className="flex flex-col gap-2 rounded-lg border border-amber-500/40 bg-amber-500/[0.07] p-3 pr-24 sm:flex-row sm:items-start" data-testid="pt-pasted-image" data-state="failed">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="text-sm font-medium">The pasted image was not added</p>
        <p className="text-sm text-muted-foreground" data-testid="pt-pasted-image-reason">{s.reason}</p>
        <p className="truncate text-xs text-muted-foreground" title={s.src.startsWith('data:') ? undefined : s.src}>{src}</p>
      </div>
      {onChoose && <Button type="button" size="sm" variant="outline" className="shrink-0" onClick={onChoose}>Choose image</Button>}
    </div>
  )
}

function EmptyMedia({ icon, title, what, onChoose, readOnly }: { icon: LucideIcon; title: string; what: string; onChoose: () => void; readOnly?: boolean }) {
  return (
    <EmptyState icon={icon} variant="card" size="compact" className="bg-muted/30 py-8" title={`${title}: no ${what} yet`}
      action={!readOnly && <Button type="button" size="sm" variant="outline" onClick={onChoose} data-testid="pt-empty-media-choose">Choose {what}</Button>} />
  )
}

function CodePreview({ code, language, filename, title, highlightedLines }: { code: string; language?: string; filename?: string; title: string; highlightedLines?: unknown }) {
  const { text, more } = snippet(code)
  const marked = new Set(Array.isArray(highlightedLines) ? highlightedLines : [])
  return (
    <div className="overflow-hidden rounded-lg border bg-muted/40" data-testid="pt-code-preview">
      <div className="flex min-w-0 items-center gap-2 border-b px-3 py-1.5 pr-28 text-xs text-muted-foreground">
        <Code2 className="size-3.5 shrink-0" /><span className="truncate">{filename ?? title}</span>
        {language && <Badge variant="secondary" className="h-5 px-1.5 font-mono text-[11px]">{language}</Badge>}
      </div>
      {text
        ? <pre className="overflow-x-auto py-2.5 font-mono text-[13px] leading-relaxed"><HighlightedCode code={text} language={language} highlighted={marked} lineClassName="px-3" /></pre>
        : <p className="px-3 py-2.5 text-sm text-muted-foreground italic">Empty code block</p>}
      {more > 0 && <p className="px-3 pb-2 text-xs text-muted-foreground">+ {more} more line{more === 1 ? '' : 's'}</p>}
    </div>
  )
}

const DANGER = { box: 'border-red-500/35 bg-red-500/[0.06] text-red-950 dark:text-red-100', icon_: 'text-red-600 dark:text-red-400' }
const NEUTRAL = { box: 'border-border bg-muted/40', icon_: 'text-muted-foreground' }
function toneStyle(tone: Tone) {
  if (tone === 'danger') return { ...DANGER, icon: TONES.warning.icon }
  if (tone === 'neutral') return { ...NEUTRAL, icon: TONES.info.icon }
  return TONES[tone]
}

function CalloutPreview({ tone, value, fields, title }: { tone: Tone; value: Obj; fields: FieldDef[]; title: string }) {
  const f = useForm()
  const s = toneStyle(tone)
  const Icon = s.icon
  const heading = textOf(value?.title ?? value?.heading, f.locale)
  const body = firstText(value, fields, f, ['tone', 'variant', 'type', 'kind', 'title', 'heading'])
  return (
    <div role="note" aria-label={title} data-tone={tone} data-testid="pt-callout-preview" className={cn('flex gap-3 rounded-lg border px-4 py-3 pr-28', s.box)}>
      <Icon className={cn('mt-0.5 size-4 shrink-0', s.icon_)} aria-hidden />
      <div className="min-w-0 space-y-0.5">
        {heading && <p className="text-sm font-semibold">{heading}</p>}
        {body ? <p className="text-sm leading-relaxed whitespace-pre-line">{body}</p> : <p className="text-sm italic opacity-70">Empty {title.toLowerCase()}</p>}
      </div>
    </div>
  )
}

function CardPreview({ member, value, fields, icon: Icon, title }: { member: MemberDef; value: Obj; fields: FieldDef[]; icon: IconC; title: string }) {
  const f = useForm()
  const select = namedType(f.schema, member.type)?.preview?.select ?? {}
  const heading = textOf(selectPath(value, select.title), f.locale) || firstText(value, fields, f)
  const subtitle = textOf(selectPath(value, select.subtitle), f.locale) || (heading ? firstText(value, fields, f, fields.filter((fd) => textOf(value?.[fd.name], f.locale) === heading).map((fd) => fd.name)) : '')
  const mediaValue = selectPath(value, select.media) ?? fields.filter((fd) => kindOf(fd, f.schema) === 'image').map((fd) => value?.[fd.name]).find((v) => v?.asset?._ref)
  const media = mediaRef(mediaValue)
  const signed = useRefUrl(f.pid, f.ds, media?.ref, 'w=160&h=160&fit=crop&auto=format') // TES-452: private refs are signed
  const mediaUrl = media?.ref ? signed : media?.url ?? member.preview?.image ?? ''
  return (
    <div className="flex min-h-16 items-center gap-3 rounded-lg border bg-card p-3 pr-28" data-testid="pt-card-preview">
      {mediaUrl
        ? <img src={mediaUrl} alt="" draggable={false} className="size-12 shrink-0 rounded-md border object-cover" />
        : <span className="flex size-12 shrink-0 items-center justify-center rounded-md border bg-muted/50"><Icon className="size-5 text-muted-foreground" /></span>}
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{title}</p>
        {heading ? <p className="truncate text-sm font-medium">{heading}</p> : <p className="text-sm text-muted-foreground italic">Empty: choose Edit to fill it in</p>}
        {subtitle && <p className="truncate text-xs text-muted-foreground">{subtitle}</p>}
      </div>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ inline objects

export function InlineObject({ attributes, children, node, path, selected, readOnly, member }: InlineObjectRenderProps & { member: MemberDef }) {
  const f = useForm()
  const host = useContext(Host)
  const value = node as Obj
  const plug = usePluginPortableTextBlock(memberTypeName(member))
  const Icon = iconFor(member, f.schema, plug?.icon)
  const fields = resolveFields(member, f.schema)
  const title = memberTitle(member, f.schema)
  const label = firstText(value, fields, f) || title
  const blockKey = (path as any)?.[0]?._key as string | undefined
  return (
    <span {...(attributes as object)} data-testid="pt-inline-object" data-pt-type={memberTypeName(member)}>
      {children}
      <button type="button" draggable={!readOnly} disabled={readOnly} title={readOnly ? title : `${title}: edit`}
        onClick={() => { if (blockKey) host?.edit({ key: blockKey, child: String(value._key) }) }}
        className={cn('mx-0.5 inline-flex max-w-60 items-center gap-1 rounded-md border bg-muted/60 px-1.5 align-baseline text-[0.85em] leading-6 font-medium select-none hover:bg-muted',
          selected && 'ring-2 ring-ring')}>
        <Icon className="size-3.5 shrink-0 text-muted-foreground" /><span className="truncate">{label}</span>
      </button>
    </span>
  )
}

// ------------------------------------------------------------------------------------------------ insert

/**
 * Insert a block object (between blocks) or an inline object (at the caret) and open its form, as Sanity does. Use
 * inside BlockObjectHost.
 */
export function usePTInsert(): (item: { type: string; inline?: boolean; kind?: string }) => void {
  const editor = useEditor()
  const host = useContext(Host)
  return (item) => {
    // TES-722: media blocks come through the chooser: the block is added once a file is chosen.
    if (!item.inline && item.kind && MEDIA_KINDS.has(item.kind) && host) { host.choose({ kind: item.kind as MediaKind, type: item.type }); return }
    if (item.inline) editor.send({ type: 'insert.inline object', inlineObject: { name: item.type, value: {} } })
    else editor.send({ type: 'insert.block object', blockObject: { name: item.type, value: {} }, placement: 'auto' })
    editor.send({ type: 'focus' })
    const snap = editor.getSnapshot()
    if (item.inline) {
      const child = selectors.getFocusInlineObject(snap)
      const block = selectors.getFocusTextBlock(snap)
      if (child && block && child.node._type === item.type) host?.edit({ key: block.node._key, child: child.node._key })
    } else {
      const block = selectors.getFocusBlockObject(snap)
      if (block && block.node._type === item.type && host) afterInsert((k) => host.edit({ key: k }), block.node._key, item.kind)
    }
  }
}
