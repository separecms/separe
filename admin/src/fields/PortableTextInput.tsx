// WYSIWYG Portable Text editing with @portabletext/editor (native PT, no conversion).
// Text blocks: styles, bullet/number lists, decorators, link annotations. Custom members (inlineImage, callout…) are block
// objects with previews, and inline objects chips (0.28 W2: pt/BlockObject.tsx, the insert menu in pt/InsertMenu.tsx).
// 0.28 W1: grows with its content and resizes from its bottom edge; Markdown shortcuts and safe typography while typing;
// the expand button (and ⌘↵) opens writing mode, which renders this same input with `variant="writing"`.
// 0.54 (TES-443): `variant="page"` is the body of a Notion-style page: writing mode's editor (slash menu, selection
// toolbar, article typography) inline in the page, without taking the focus on open; ⌘↵ opens writing mode.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { EditorProvider, PortableTextEditable, defineAnnotation, defineBlockObject, defineDecorator, defineInlineObject, defineSchema, defineTextBlock, useEditor, useEditorSelector, type BlockObjectRenderProps, type InlineObjectRenderProps, type TextBlockRenderProps } from '@portabletext/editor'
import { EventListenerPlugin, NodePlugin } from '@portabletext/editor/plugins'
import * as selectors from '@portabletext/editor/selectors'
import { ClipboardPaste, List, ListOrdered, ListTodo, Maximize2 } from 'lucide-react'
import { kindOf, memberTypeName, resolveFields, fieldTitle } from '@/lib/schema'
import { markdownToBlocks, newKey } from '@/lib/pt'
import { isLive, ptPatches } from '@/lib/realtime/pt-patches' // TES-434
import { RemoteCarets, useRemoteCarets } from '@/components/realtime/Carets' // TES-434: the others' carets and selections
import { keyedPath } from '@/lib/realtime/presence-core' // TES-592
import type { MemberDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Separator } from '@/components/ui/separator'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { safeHref } from '@/lib/urls'
import { useForm, issuesUnder, type WidgetProps } from './context'
import { IssueList } from './Field'
import { BlockObject, BlockObjectHost, InlineObject, afterInsert, usePTChooseMedia, usePTEditBlock, usePTInsert } from './pt/BlockObject'
import type { MediaKind } from './pt/MediaChooser'
import { slashActionsFor, useSlashActions } from './pt/slash-actions' // TES-722
import { InsertMenu, usePTInsertItems } from './pt/InsertMenu'
import type { PTInsertItem } from './pt/insert-items'
import { DecoratorButtons, STYLE_LABEL, ToolbarButton, TypingPlugins, blockText } from './pt/format'
import { CopyBlockLink, InternalLink, LinkControl, MentionChip, MentionMenu, PTLinksProvider, ptLinkConfig, useBlockHighlight } from './pt/links'
import { useWritingMode } from './pt/WritingModeContext'
import { AutoFocus, EmptyLineInsert, SelectionToolbar, SlashMenu, slashItems } from './pt/WritingModeEditor'
import { writingInsertItems } from './pt/WritingModeItems'
import { BlockDropsAndPastes } from './pt/BlockDrops'
import { TodoBehaviors, TodoCheck, toggleFocusedTodo } from './pt/todo' // TES-722
import { HeadingToggle, ToggleHeadingsProvider, isToggleHeading, toggleFocusedHeading, useFolded } from './pt/toggle-headings' // TES-723
import { BlockHandle } from './pt/BlockHandle'
import { CommentOnBlock } from './pt/comments' // TES-521
import { CommentMarker, useBlockThreads, useCommentHighlights } from '@/components/comments/inline' // feat/comment-attachments
import { modKey } from '@/components/app/common'

const DECORATOR_NAMES = ['strong', 'em', 'underline', 'strike-through', 'code']
type PTField = 'string' | 'number' | 'boolean' | 'object' | 'array'
const ptType = (t: string): PTField => (t === 'number' ? 'number' : t === 'boolean' ? 'boolean' : t === 'array' ? 'array' : ['string', 'text', 'url', 'email', 'date', 'datetime', 'color', 'country'].includes(t) ? 'string' : 'object')
/** TES-434: hands the editor to the input, which sends it remote patches. */
function EditorHandle({ into }: { into: { current: { send: (e: never) => void } | null } }) {
  const editor = useEditor()
  useEffect(() => { into.current = editor as never; return () => { if (into.current === (editor as never)) into.current = null } }, [editor, into])
  return null
}

/** The keys of an image or a file value that are not schema fields of the member. */
const ASSET_BLOCK_FIELDS: Record<string, { name: string; type: PTField }[]> = {
  image: [{ name: 'asset', type: 'object' }, { name: 'hotspot', type: 'object' }, { name: 'crop', type: 'object' }, { name: 'alt', type: 'string' }],
  file: [{ name: 'asset', type: 'object' }],
}

/** TES-351: the properties of the built-in article blocks, declared to the editor like an object type's fields. */
const VALUE_BLOCK_FIELDS: Record<string, { name: string; type: PTField }[]> = {
  gallery: [{ name: 'images', type: 'array' }, { name: 'display', type: 'string' }],
  code: [{ name: 'code', type: 'string' }, { name: 'language', type: 'string' }, { name: 'filename', type: 'string' }, { name: 'highlightedLines', type: 'array' }],
  table: [{ name: 'rows', type: 'array' }, { name: 'caption', type: 'string' }, { name: 'headerRow', type: 'boolean' }],
  // TES-522 (0.77): a linked view names its view (src/schema/fields/types/database-view.ts).
  databaseView: [{ name: 'view', type: 'string' }, { name: 'filter', type: 'array' }, { name: 'sort', type: 'array' }, { name: 'filterMode', type: 'string' }], // TES-522: and its own filters and sort
  syncedBlock: [{ name: '_ref', type: 'string' }, { name: '_weak', type: 'boolean' }], // TES-482 (N4): the original's id only
  embed: ['url', 'provider', 'title', 'thumbnailUrl', 'html', 'fetchedAt', 'authorName'].map((name) => ({ name, type: 'string' as PTField })).concat([{ name: 'width', type: 'number' }, { name: 'height', type: 'number' }, { name: 'thumbnailWidth', type: 'number' }, { name: 'thumbnailHeight', type: 'number' }]),
  // TES-391: the video field type as a block (src/schema/fields/types/video.ts has the value's keys).
  video: [
    ...(['asset', 'embed', 'poster'] as const).map((name) => ({ name, type: 'object' as PTField })),
    { name: 'tracks', type: 'array' },
    ...(['url', 'provider', 'alt', 'description', 'codec', 'mimeType'] as const).map((name) => ({ name, type: 'string' as PTField })),
    ...(['duration', 'width', 'height', 'posterTime'] as const).map((name) => ({ name, type: 'number' as PTField })),
    ...(['autoplay', 'loop', 'muted', 'controls', 'playsInline'] as const).map((name) => ({ name, type: 'boolean' as PTField })),
  ],
  // TES-722: Notion's basic blocks (src/schema/fields/types/notion-blocks.ts) and audio (audio.ts).
  audio: [
    ...(['asset', 'cover'] as const).map((name) => ({ name, type: 'object' as PTField })),
    ...(['title', 'description', 'mimeType', 'codec'] as const).map((name) => ({ name, type: 'string' as PTField })),
    { name: 'duration', type: 'number' }, { name: 'transcript', type: 'array' },
  ],
  divider: [{ name: 'style', type: 'string' }],
  callout: [{ name: 'tone', type: 'string' }, { name: 'text', type: 'string' }],
  toggle: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array' }],
  tableOfContents: [],
  // TES-723
  columns: [{ name: 'columns', type: 'array' }],
  equation: [{ name: 'latex', type: 'string' }],
  button: [{ name: 'label', type: 'string' }, { name: 'link', type: 'object' }, { name: 'style', type: 'string' }],
  breadcrumb: [],
}

export function PortableTextInput({ field, value, onChange, path, readOnly, variant = 'form' }: Omit<WidgetProps, 'variant'> & { variant?: 'form' | 'writing' | 'page' }) {
  const f = useForm()
  const writing = variant === 'writing'
  const page = variant === 'page'
  const rich = writing || page // writing mode's editor: slash menu, selection toolbar, article typography
  const wm = useWritingMode()
  const canExpand = !writing && !!wm?.canOpen(path)
  const of: MemberDef[] = field.of ?? []
  const blockMember = of.find((m) => m.type === 'block')!
  const styles: string[] = blockMember.options?.styles ?? ['normal', 'h1', 'h2', 'h3', 'h4', 'blockquote']
  const lists: string[] = blockMember.options?.lists ?? ['bullet', 'number', 'todo'] // TES-722: to-do lists by default
  const custom = of.filter((m) => m.type !== 'block')
  const inline: MemberDef[] = Array.isArray(blockMember.of) ? blockMember.of : []
  // TES-482: the mention member is a chip with the target's live title; the other inline members are edited in a sheet.
  const isMention = (m: MemberDef) => m.type === 'mention' && !m.name
  const inlineObjects = inline.filter((m) => !isMention(m))
  const linkConfig = useMemo(() => ptLinkConfig(blockMember), [JSON.stringify(blockMember)]) // eslint-disable-line react-hooks/exhaustive-deps
  const rootRef = useRef<HTMLDivElement>(null)
  const insertItems = usePTInsertItems(field, f.schema)
  const blocks: any[] = Array.isArray(value) ? value : []
  // Remount the editor when the value changes from outside (locale switch, reload, restore, paste markdown).
  // TES-434: a change someone else made (or a merge with it) goes into the editor as patches instead, so the caret and
  // the typing of the person stay (lib/realtime/pt-patches.ts); the editor remounts only when they cannot describe it.
  const emitted = useRef<string>(JSON.stringify(blocks))
  const editorRef = useRef<{ send: (e: never) => void } | null>(null)
  const [gen, setGen] = useState(0)
  const current = JSON.stringify(blocks)
  if (current !== emitted.current) {
    const before = emitted.current
    emitted.current = current
    const patches = isLive(value) && editorRef.current ? ptPatches(JSON.parse(before), blocks) : null
    if (patches) { if (patches.length) queueMicrotask(() => editorRef.current?.send({ type: 'patches', patches, snapshot: blocks } as never)) }
    else queueMicrotask(() => setGen((g) => g + 1))
  }

  const schemaDefinition = useMemo(() => defineSchema({
    decorators: DECORATOR_NAMES.map((name) => ({ name })),
    styles: styles.map((name) => ({ name })),
    lists: lists.map((name) => ({ name })),
    // TES-722: a to-do item's check mark is a property of its text block.
    // TES-723: a heading that folds what follows it (a toggle heading) is a property of its text block too.
    ...(lists.includes('todo') || styles.some((s) => /^h[1-6]$/.test(s)) ? { block: { fields: [
      ...(lists.includes('todo') ? [{ name: 'checked', type: 'boolean' as PTField }] : []),
      ...(styles.some((s) => /^h[1-6]$/.test(s)) ? [{ name: 'toggle', type: 'boolean' as PTField }] : []),
    ] } } : {}),
    // TES-482: an internal link keeps _type "link": { kind: "internal", reference: { _ref, _weak }, block? }.
    annotations: [{ name: 'link', fields: [{ name: 'href', type: 'string' }, { name: 'kind', type: 'string' }, { name: 'reference', type: 'object' }, { name: 'block', type: 'string' }] }],
    blockObjects: custom.map((m) => {
      const kind = kindOf(m, f.schema)
      const own = resolveFields(m, f.schema).map((fd) => ({ name: fd.name, type: ptType(kindOf(fd, f.schema)) }))
      // An image or file block also holds its asset (and an image its focal point and crop): without them declared, a
      // block inserted with its file (a drop, a paste) arrives empty.
      return { name: memberTypeName(m), fields: VALUE_BLOCK_FIELDS[kind] ?? [...(ASSET_BLOCK_FIELDS[kind] ?? []).filter((x) => !own.some((o) => o.name === x.name)), ...own] }
    }),
    inlineObjects: inline.map((m) => ({ name: memberTypeName(m), fields: isMention(m)
      ? [{ name: '_ref', type: 'string' as PTField }, { name: '_weak', type: 'boolean' as PTField }, { name: 'block', type: 'string' as PTField }, { name: 'user', type: 'string' as PTField }] // TES-482 (N3): user, a person
      : resolveFields(m, f.schema).map((fd) => ({ name: fd.name, type: ptType(kindOf(fd, f.schema)) })) })),
  }), [JSON.stringify(of)])

  const nodes = useMemo(() => [
    defineTextBlock({ type: 'block', render: (p: TextBlockRenderProps) => <TextBlock {...p} writing={rich} field={path} /> }),
    defineDecorator({ type: 'strong', render: ({ children }) => <strong className="font-semibold">{children}</strong> }),
    defineDecorator({ type: 'em', render: ({ children }) => <em>{children}</em> }),
    defineDecorator({ type: 'underline', render: ({ children }) => <u>{children}</u> }),
    defineDecorator({ type: 'strike-through', render: ({ children }) => <s>{children}</s> }),
    defineDecorator({ type: 'code', render: ({ children }) => <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">{children}</code> }),
    defineAnnotation({ type: 'link', render: ({ children, annotation }) => (annotation as { kind?: string }).kind === 'internal' || (annotation as { reference?: unknown }).reference
      ? <InternalLink annotation={annotation as never}>{children}</InternalLink>
      : <a href={safeHref((annotation as { href?: string }).href)} onClick={(e) => e.preventDefault()} className="text-primary underline decoration-primary/40 underline-offset-2" title={(annotation as { href?: string }).href}>{children}</a> }),
    ...custom.map((m) => defineBlockObject({ type: memberTypeName(m), render: (p: BlockObjectRenderProps) => <BlockObject {...p} member={m} /> })),
    ...inline.map((m) => defineInlineObject({ type: memberTypeName(m), render: (p: InlineObjectRenderProps) => (isMention(m) ? <MentionChip {...p} /> : <InlineObject {...p} member={m} />) })),
  ], [JSON.stringify(of), rich, path])
  // The slash menu offers the same blocks as "+ Insert" (W2's ptInsertItems, Studio plugins included).
  // TES-722: and "Page" and "Link to page" where they work.
  const actions = slashActionsFor(f.typeDef, typeof f.doc?._id === 'string' ? f.doc._id : undefined, linkConfig)
  const slash = useMemo(() => (rich ? slashItems(styles, lists, writingInsertItems(insertItems), actions) : []), [rich, insertItems, actions.join()]) // eslint-disable-line react-hooks/exhaustive-deps

  const pasteMarkdown = (text: string, mode: 'append' | 'replace') => onChange(withMarkdown(blocks, text, mode, lists))
  const issues = issuesUnder(f.issueMap, path).filter((i) => i.path !== path)

  // ⌘↵ / Ctrl+Enter: open writing mode for this field (and close it from there), instead of the editor's publish shortcut.
  const onKeyDownCapture = (e: ReactKeyboardEvent) => {
    if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return
    // TES-722: in a to-do item ⌘↵ ticks it, as in Notion; TES-723: in a toggle heading it opens or closes the section.
    if (!readOnly && toggleFocusedTodo(editorRef.current as never)) { e.preventDefault(); e.stopPropagation(); return }
    if (toggleFocusedHeading(editorRef.current as never)) { e.preventDefault(); e.stopPropagation(); return }
    if (writing) { e.preventDefault(); e.stopPropagation(); wm?.close() }
    else if (canExpand) { e.preventDefault(); e.stopPropagation(); wm!.open(path) }
  }
  // An editor that goes away hands its batched changes over as it unmounts (or they are gone with it).
  const editingRef = useRef(f.editing)
  editingRef.current = f.editing
  useEffect(() => () => editingRef.current?.(path, false), [path, gen])
  // TES-592: carets travel with item keys, so the editor of nested rich text (a toggle's content, a block's text field,
  // an array item's body) and the same editor in another person's Studio agree on where it is.
  const carets = useRemoteCarets(keyedPath(f.doc, path))
  const editorBody = (
    <>
      <EventListenerPlugin on={(e) => {
        if (e.type === 'selection') { carets.onSelection(e.selection); return }
        // The editor batches its changes into `mutation` events (up to a second later); the form knows at once.
        if (e.type === 'patch') { f.editing?.(path, true); return }
        if (e.type !== 'mutation') return
        const v = (e.value ?? []) as any[]
        const json = JSON.stringify(v)
        if (json === emitted.current) { f.editing?.(path, false); return } // TES-434: what the form has already (remote patches applied)
        emitted.current = json
        onChange(v.length ? v : undefined)
        f.editing?.(path, false)
      }} />
      <EditorHandle into={editorRef} />
      <RemoteCarets remote={carets.remote} />
      <NodePlugin nodes={nodes} />
      {!readOnly && <TypingPlugins />}
      {!readOnly && lists.includes('todo') && <TodoBehaviors />}
      {!readOnly && <BlockDropsAndPastes items={insertItems} />}
      {rich && <SelectionToolbar readOnly={readOnly} turnInto={page ? { styles, lists } : undefined} extra={<CommentOnBlock field={path} quote labelled={page} />} />}{/* TES-521: comment on the selection (also read-only) */}
      {!readOnly && (linkConfig.mention || linkConfig.people) && <MentionMenu trigger="@" />}{/* TES-482 (N3): "@" mentions people too */}
      {!readOnly && linkConfig.mention && <MentionMenu trigger="[[" />}
      {writing && !readOnly && <AutoFocus />}
    </>
  )
  useBlockHighlight(rootRef, blocks.map((b) => String(b?._key ?? '')), gen)
  useCommentHighlights(rootRef, path) // feat/comment-attachments: the words open threads quote, highlighted
  const issueList = issues.length > 0 && <IssueList issues={issues.map((i) => ({ ...i, message: `${i.path.slice(path.length).replace(/^\./, '') || 'block'}: ${i.message}` }))} />

  // Writing mode, and (0.54) the same editor as the body of a Notion-style page. A page has no fixed toolbar: a text
  // selection shows the floating one (the block's kind, formatting, link, comment), "/" and the block handle insert
  // and arrange blocks, and the bar above the body opens writing mode.
  if (rich) return (
    <div ref={rootRef} onKeyDownCapture={onKeyDownCapture} data-testid={page ? 'pt-page-editor' : 'pt-writing-editor'} data-presence-path={path} className={page ? 'group/body' : undefined}>
      <EditorProvider key={gen} initialConfig={{ schemaDefinition, initialValue: blocks as any, readOnly, keyGenerator: () => newKey() }}>
        <PTLinksProvider config={linkConfig} readOnly={readOnly}>
        <ToggleHeadingsProvider>
        {editorBody}
        <BlockObjectHost members={[...custom, ...inlineObjects]} basePath={path} readOnly={readOnly} handle>
        {!readOnly && <SlashMenuWithPanel items={slash} actions={actions.length > 0} />}
        {!readOnly && <BlockHandle root={rootRef} styles={styles} lists={lists} field={path} />}{/* TES-722 */}
        {!readOnly && !page && <Toolbar styles={styles} lists={lists} field={field} path={path} insertItems={insertItems} onPaste={pasteMarkdown} writing />}
        <PortableTextEditable aria-label={fieldTitle(field)} spellCheck
          className={cn('pt-article outline-none', page ? 'min-h-32 pt-3 pb-16' : 'min-h-[50vh] pt-6 pb-[35vh]')}
          renderPlaceholder={() => <span className="pointer-events-none text-muted-foreground">{readOnly ? 'Nothing written yet.' : 'Start writing, or type / for headings, lists and blocks…'}</span>} />
        </BlockObjectHost>
        </ToggleHeadingsProvider>
        </PTLinksProvider>
      </EditorProvider>
      {issueList && <div className="border-t py-3">{issueList}</div>}
    </div>
  )

  return (
    <div ref={rootRef} onKeyDownCapture={onKeyDownCapture} data-presence-path={path} className={cn('rounded-lg border bg-background shadow-xs focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30', issues.some((i) => i.level === 'error') && 'border-destructive/50')}>
      <EditorProvider key={gen} initialConfig={{ schemaDefinition, initialValue: blocks as any, readOnly, keyGenerator: () => newKey() }}>
        <PTLinksProvider config={linkConfig} readOnly={readOnly}>
        <ToggleHeadingsProvider>
        {editorBody}
        <BlockObjectHost members={[...custom, ...inlineObjects]} basePath={path} readOnly={readOnly}>
        {!readOnly && <Toolbar styles={styles} lists={lists} field={field} path={path} insertItems={insertItems} onPaste={pasteMarkdown} onExpand={canExpand ? () => wm!.open(path) : undefined} />}
        <ResizableArea label={fieldTitle(field)}>
          <PortableTextEditable aria-label={fieldTitle(field)} spellCheck
            className="min-h-32 flex-1 px-4 py-3 text-[15px] leading-7 outline-none [&_[data-slot=pt-block]+[data-slot=pt-block]]:mt-2"
            renderPlaceholder={() => <span className="pointer-events-none text-muted-foreground">Start writing… (paste Markdown, drop images or use the toolbar)</span>} />
        </ResizableArea>
        </BlockObjectHost>
        </ToggleHeadingsProvider>
        </PTLinksProvider>
      </EditorProvider>
      {issueList && <div className="border-t px-4 py-2">{issueList}</div>}
    </div>
  )
}

/**
 * The in-form editing area: grows with its content from 8 rem up to 70 % of the viewport, then scrolls inside. Dragging
 * the bottom edge (or arrow keys on it) sets a fixed height; a double click goes back to growing with the content.
 */
function ResizableArea({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState<number | null>(null)
  const clamp = (h: number) => Math.round(Math.max(128, Math.min(h, window.innerHeight * 0.9)))
  const current = () => ref.current?.getBoundingClientRect().height ?? 128
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const startY = e.clientY
    const startH = current()
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => setHeight(clamp(startH + ev.clientY - startY))
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up) }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const step = e.shiftKey ? 96 : 32
    if (e.key === 'ArrowDown') { e.preventDefault(); setHeight(clamp(current() + step)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHeight(clamp(current() - step)) }
    else if (e.key === 'Home') { e.preventDefault(); setHeight(null) }
  }
  return (
    <>
      <div ref={ref} data-testid="pt-editor-area" className="flex flex-col overflow-y-auto overscroll-contain" style={height ? { height } : { minHeight: '8rem', maxHeight: '70vh' }}>{children}</div>
      <div role="separator" aria-orientation="horizontal" aria-label={`Resize ${label}`} tabIndex={0} title="Drag to resize · double-click to fit the content"
        aria-valuemin={128} aria-valuenow={height ?? undefined}
        onPointerDown={onPointerDown} onDoubleClick={() => setHeight(null)} onKeyDown={onKeyDown}
        className="group/resize flex h-3 cursor-row-resize touch-none items-center justify-center rounded-b-lg focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
        <span className="h-1 w-10 rounded-full bg-border transition-colors group-hover/resize:bg-muted-foreground/50" />
      </div>
    </>
  )
}

/** The slash menu; a block it inserts opens its panel, like "+ Insert" does. */
function SlashMenuWithPanel({ items, actions }: { items: ReturnType<typeof slashItems>; actions: boolean }) {
  const edit = usePTEditBlock()
  const run = useSlashActions(actions)
  const choose = usePTChooseMedia() // TES-722: media blocks through the chooser
  return <SlashMenu items={items} onBlock={(key, kind) => afterInsert(edit, key, kind)} onAction={run} onMedia={(it) => choose({ kind: it.kind as MediaKind, type: it.type })} />
}

function TextBlock({ attributes, children, node, focused, readOnly, writing, field }: TextBlockRenderProps & { writing?: boolean; field?: string }) {
  const n = node as any
  const threads = useBlockThreads(field, n._key) // feat/comment-attachments: the open threads on this block
  const style = n.style ?? 'normal'
  // Numbers and bullets come from CSS counters on these attributes (index.css, "Portable Text lists").
  const level = Math.min(Math.max(Number(n.level) || 1, 1), 3)
  const cls = writing ? cn('relative', n.listItem && 'pl-7') : cn('relative',
    style === 'h1' && 'text-3xl font-bold leading-tight tracking-tight',
    style === 'h2' && 'text-2xl font-semibold leading-snug tracking-tight',
    style === 'h3' && 'text-xl font-semibold',
    style === 'h4' && 'text-lg font-semibold',
    style === 'blockquote' && 'border-l-2 pl-4 text-muted-foreground italic',
    n.listItem && 'pl-6')
  const done = n.listItem === 'todo' && n.checked === true // TES-722: a done to-do reads as done
  const indent = n.listItem ? { marginLeft: `${((n.level ?? 1) - 1) * 1.5}rem` } : undefined
  const emptyLine = writing && focused && !readOnly && style === 'normal' && !n.listItem && !blockText(n)
  // TES-723: a toggle heading has a chevron; the blocks of a closed section are hidden.
  const toggle = isToggleHeading(n)
  const folded = useFolded(n._key)
  return (
    <div {...(attributes as object)} data-slot="pt-block" data-block-key={n._key} data-style={style} data-list-item={n.listItem || undefined} data-level={n.listItem ? level : undefined} data-checked={n.listItem === 'todo' && n.checked === true ? '' : undefined}
      data-toggle-heading={toggle || undefined} data-folded={folded || undefined} hidden={folded || undefined}
      className={cn(cls, done && 'text-muted-foreground line-through decoration-muted-foreground/50', toggle && 'pl-[1.6em]')} style={indent}>
      {toggle && <HeadingToggle blockKey={n._key} label={blockText(n)} writing={writing} />}
      {n.listItem === 'todo'
        ? <TodoCheck checked={n.checked === true} blockKey={n._key} readOnly={readOnly} writing={writing} />
        : n.listItem && <span contentEditable={false} className={cn('pt-marker absolute left-0 select-none text-right text-muted-foreground tabular-nums', writing ? 'w-5' : 'w-4')} data-marker={n.listItem} aria-hidden />}
      {emptyLine && <EmptyLineInsert />}
      {children}
      {threads.length > 0 && <CommentMarker threads={threads} inline />}
    </div>
  )
}

function Toolbar({ styles, lists, field, path, insertItems, onPaste, onExpand, writing, className }: { styles: string[]; lists: string[]; field: WidgetProps['field']; path: string; insertItems: PTInsertItem[]; onPaste: (text: string, mode: 'append' | 'replace') => void; onExpand?: () => void; writing?: boolean; className?: string }) {
  const editor = useEditor()
  const insert = usePTInsert()
  const style = useEditorSelector(editor, selectors.getActiveStyle)
  const listItem = useEditorSelector(editor, selectors.getActiveListItem)
  const [pasteOpen, setPasteOpen] = useState(false)
  const focus = () => editor.send({ type: 'focus' })
  return (
    <div role="toolbar" aria-label="Formatting" className={cn(writing
      ? 'sticky top-0 z-10 -mx-2 flex items-center gap-0.5 overflow-x-auto [&>*]:shrink-0 border-b bg-background/95 px-1 py-1.5 backdrop-blur [scrollbar-width:none] supports-[backdrop-filter]:bg-background/80'
      : 'sticky top-0 z-10 flex flex-wrap items-center gap-0.5 rounded-t-lg border-b bg-background/95 px-1.5 py-1 backdrop-blur', className)}>
      <Select value={style ?? 'normal'} onValueChange={(s) => { editor.send({ type: 'style.toggle', style: s }); focus() }}>
        <SelectTrigger size="sm" className="h-8 w-36 border-0 shadow-none" aria-label="Text style"><SelectValue /></SelectTrigger>
        <SelectContent>{styles.map((s) => <SelectItem key={s} value={s}>{STYLE_LABEL[s] ?? s}</SelectItem>)}</SelectContent>
      </Select>
      <Separator orientation="vertical" className="mx-1 h-5" />
      <DecoratorButtons />
      <Separator orientation="vertical" className="mx-1 h-5" />
      {lists.includes('bullet') && <ToolbarButton label="Bulleted list" active={listItem === 'bullet'} onClick={() => { editor.send({ type: 'list item.toggle', listItem: 'bullet' }); focus() }}><List className="size-4" /></ToolbarButton>}
      {lists.includes('number') && <ToolbarButton label="Numbered list" active={listItem === 'number'} onClick={() => { editor.send({ type: 'list item.toggle', listItem: 'number' }); focus() }}><ListOrdered className="size-4" /></ToolbarButton>}
      {lists.includes('todo') && <ToolbarButton label="To-do list" active={listItem === 'todo'} onClick={() => { editor.send({ type: 'list item.toggle', listItem: 'todo' }); focus() }}><ListTodo className="size-4" /></ToolbarButton>}
      <LinkControl />
      <CopyBlockLink />
      <CommentOnBlock field={path} />{/* TES-521 */}
      <div className="flex-1" />
      <InsertMenu field={field} items={insertItems} onInsert={insert} />
      <Tooltip><TooltipTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label="Paste markdown" onClick={() => setPasteOpen(true)}><ClipboardPaste /></Button></TooltipTrigger><TooltipContent>Paste Markdown</TooltipContent></Tooltip>
      {onExpand && <Tooltip><TooltipTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label="Open writing mode" data-testid="pt-expand" onClick={onExpand}><Maximize2 /></Button></TooltipTrigger><TooltipContent>Open writing mode <span className="opacity-70">{modKey}↵</span></TooltipContent></Tooltip>}
      <PasteMarkdownDialog open={pasteOpen} onOpenChange={setPasteOpen} onApply={onPaste} />
    </div>
  )
}

/** The blocks after Paste Markdown: the text's blocks appended, or in place of all of them (undefined when none are left). */
function withMarkdown(blocks: unknown[], text: string, mode: 'append' | 'replace', lists: string[]) {
  const nb = markdownToBlocks(text, { todo: lists.includes('todo') })
  const next = mode === 'replace' ? nb : [...blocks, ...nb]
  return next.length ? next : undefined
}

/**
 * TES-724: Paste Markdown on a Notion-style page, which has no fixed toolbar: a button of the body's bar (next to
 * Writing mode) opens the same dialog as the toolbar's button of a rich-text field.
 */
export function PasteMarkdownButton({ field, value, onChange }: { field: WidgetProps['field']; value: unknown; onChange: (v: unknown) => void }) {
  const [open, setOpen] = useState(false)
  const lists: string[] = (field.of as MemberDef[] | undefined)?.find((m) => m.type === 'block')?.options?.lists ?? ['bullet', 'number', 'todo']
  return (
    <>
      <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={() => setOpen(true)} title="Paste Markdown" aria-label="Paste Markdown" data-testid="page-paste-markdown"><ClipboardPaste /><span className="@max-[34rem]/pagebar:sr-only">Paste Markdown</span></Button>
      <PasteMarkdownDialog open={open} onOpenChange={setOpen} onApply={(text, mode) => onChange(withMarkdown(Array.isArray(value) ? value : [], text, mode, lists))} />
    </>
  )
}

function PasteMarkdownDialog({ open, onOpenChange, onApply }: { open: boolean; onOpenChange: (o: boolean) => void; onApply: (t: string, mode: 'append' | 'replace') => void }) {
  const [text, setText] = useState('')
  const n = text.trim() ? markdownToBlocks(text).length : 0
  const apply = (mode: 'append' | 'replace') => { onApply(text, mode); setText(''); onOpenChange(false) }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader><DialogTitle>Paste Markdown</DialogTitle><DialogDescription>Headings, quotes, bullet and numbered lists, **bold**, *italic*, `code`, ~~strike~~ and [links](https://…) become Portable Text.</DialogDescription></DialogHeader>
        <Textarea autoFocus rows={14} className="font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} placeholder={'# Title\n\nSome **bold** text.\n\n- one\n- two'} />
        <DialogFooter className="items-center sm:justify-between">
          <span className="text-xs text-muted-foreground">{n} block{n === 1 ? '' : 's'}</span>
          <div className="flex gap-2"><Button variant="outline" disabled={!n} onClick={() => apply('replace')}>Replace all</Button><Button disabled={!n} onClick={() => apply('append')}>Append</Button></div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
