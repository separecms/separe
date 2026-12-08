// 0.28 W1: editor plugins of writing mode, rendered inside the Portable Text EditorProvider:
//  - the slash menu ("/" at the start of an empty block, or the "+" on an empty line): text styles, lists and the
//    field's block types, filtered as you type (@portabletext/plugin-typeahead-picker);
//  - the floating toolbar on a text selection (decorators and link, shared with the toolbar);
//  - focus on open.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useEditor, useEditorSelector } from '@portabletext/editor'
import { effect, raise } from '@portabletext/editor/behaviors'
import * as selectors from '@portabletext/editor/selectors'
import { defineTypeaheadPicker, useTypeaheadPicker } from '@portabletext/plugin-typeahead-picker'
import { ChevronRight, FileSymlink, FileText, Heading1, Heading2, Heading3, Heading4, Heading5, Heading6, List, ListOrdered, ListTodo, Pilcrow, Plus, TextQuote } from 'lucide-react'
import { cn } from '@/lib/utils'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { DecoratorButtons, STYLE_LABEL, blockText } from './format'
import { LinkControl } from './links'
import { useDocumentComments } from '@/lib/comments' // TES-521
import type { WritingInsertItem } from './WritingModeItems'
import { MEDIA_KINDS } from './MediaChooser'
import type { SlashAction } from './slash-actions'
import { setHeadingOpen, toggleHeadingStyles } from './toggle-headings' // TES-723

// ---------------------------------------------------------------- slash menu

export interface SlashItem {
  id: string
  /** TES-722: `action` runs something (a new child page, the page picker) instead of changing the line. */
  kind: 'style' | 'list' | 'block' | 'action'
  value: string
  title: string
  /** What a block is, under its title. */
  description?: string
  /** The typing shortcut, at the right ("#", "-", "[]", "---"). */
  hint?: string
  keywords: string
  group: string
  icon: ComponentType<{ className?: string }>
  /** The block's kind (media kinds open the chooser). */
  blockKind?: string
  /** TES-723: a style item that makes the line a toggle heading. */
  toggle?: boolean
}

const STYLE_ICON: Record<string, ComponentType<{ className?: string }>> = { normal: Pilcrow, h1: Heading1, h2: Heading2, h3: Heading3, h4: Heading4, h5: Heading5, h6: Heading6, blockquote: TextQuote }
const STYLE_HINT: Record<string, string> = { h1: '#', h2: '##', h3: '###', h4: '####', blockquote: '>' }
/** TES-722: typing shortcuts of blocks, shown at the right of their item. */
const BLOCK_HINT: Record<string, string> = { divider: '---' }
/** TES-722: Notion's order of its basic blocks (the blocks' own ranks come from NOTION_SLOTS in insert-items.ts). */
const BASIC = 'Basic blocks'
const STYLE_RANK: Record<string, number> = { normal: 0, h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6, blockquote: 23 }

/**
 * TES-722: the slash menu in Notion's order: Basic blocks (Text, Heading 1-4, Bulleted, Numbered and To-do list,
 * Toggle, Page, Callout, Quote, Table, Divider, Link to page), then Media, Database, Advanced and the field's other
 * blocks (schema objects, plugin blocks). Only what the field allows is listed.
 */
export function slashItems(styles: string[], lists: string[], blocks: WritingInsertItem[], actions: SlashAction[] = []): SlashItem[] {
  const basic: (SlashItem & { rank: number })[] = styles.map((s) => ({
    id: 'style:' + s, kind: 'style' as const, value: s, title: s === 'normal' ? 'Text' : STYLE_LABEL[s] ?? s, hint: STYLE_HINT[s],
    keywords: `${s} ${STYLE_LABEL[s] ?? ''} ${s === 'normal' ? 'paragraph text plain' : s === 'blockquote' ? 'quote citation' : 'heading title'}`.toLowerCase(),
    group: BASIC, icon: STYLE_ICON[s] ?? Pilcrow, rank: STYLE_RANK[s] ?? 7,
  }))
  // TES-723: toggle headings 1 to 3, after Link to page (so "/toggle" still finds the toggle list first).
  toggleHeadingStyles(styles).forEach((s, i) => basic.push({ id: 'toggle:' + s, kind: 'style', value: s, toggle: true, title: `Toggle ${(STYLE_LABEL[s] ?? s).toLowerCase()}`, description: 'A heading that folds the text below it',
    keywords: "toggle heading collapse fold expand section details accordion", group: BASIC, icon: STYLE_ICON[s] ?? Pilcrow, rank: 27 + i }))
  if (lists.includes('bullet')) basic.push({ id: 'list:bullet', kind: 'list', value: 'bullet', title: 'Bulleted list', hint: '-', keywords: 'bullet list unordered ul', group: BASIC, icon: List, rank: 10 })
  if (lists.includes('number')) basic.push({ id: 'list:number', kind: 'list', value: 'number', title: 'Numbered list', hint: '1.', keywords: 'number numbered list ordered ol', group: BASIC, icon: ListOrdered, rank: 11 })
  if (lists.includes('todo')) basic.push({ id: 'list:todo', kind: 'list', value: 'todo', title: 'To-do list', hint: '[]', keywords: 'todo to-do task checkbox check list', group: BASIC, icon: ListTodo, rank: 12 })
  if (actions.includes('page')) basic.push({ id: 'action:page', kind: 'action', value: 'page', title: 'Page', description: 'A new page under this one, linked here', keywords: 'page subpage child new', group: BASIC, icon: FileText, rank: 21 })
  if (actions.includes('link')) basic.push({ id: 'action:link', kind: 'action', value: 'link', title: 'Link to page', hint: '[[', description: 'Mention a page, kept up to date', keywords: 'link page mention reference', group: BASIC, icon: FileSymlink, rank: 26 })
  const rest: SlashItem[] = []
  // TES-351: blocks come in heading order (Media, Structure, Callouts …) and match their description and keywords.
  for (const b of blocks) {
    const item: SlashItem = { id: 'block:' + b.type, kind: 'block', value: b.type, title: b.title, description: b.description, hint: BLOCK_HINT[b.kind ?? ''], keywords: `${b.type} ${b.title} ${b.description ?? ''} ${b.group ?? ''} ${b.keywords ?? ''}`.toLowerCase(), group: b.category ?? 'Blocks', icon: b.icon ?? Pilcrow, blockKind: b.kind }
    if (item.group === BASIC) basic.push({ ...item, rank: b.rank ?? 30 })
    else rest.push(item)
  }
  return [...basic.sort((a, b) => a.rank - b.rank).map(({ rank: _r, ...it }) => it), ...rest]
}

const filterItems = (items: SlashItem[], keyword: string) => {
  const k = keyword.trim().toLowerCase()
  if (!k) return items
  const starts = items.filter((i) => i.title.toLowerCase().startsWith(k))
  const rest = items.filter((i) => !starts.includes(i) && (i.title.toLowerCase().includes(k) || i.keywords.includes(k)))
  return [...starts, ...rest]
}

export function SlashMenu({ items, onBlock, onAction, onMedia }: { items: SlashItem[]; /** TES-351: a block was inserted (its panel opens). */ onBlock?: (key: string, kind?: string) => void
  /** TES-722: an action item was picked. */ onAction?: (action: SlashAction) => void
  /** TES-722: a media block was picked: the chooser opens, and the block is added once a file is chosen. */ onMedia?: (item: { type: string; kind: string }) => void }) {
  const onBlockRef = useRef(onBlock)
  onBlockRef.current = onBlock
  const onActionRef = useRef(onAction)
  onActionRef.current = onAction
  const onMediaRef = useRef(onMedia)
  onMediaRef.current = onMedia
  // The picker definition closes over the items; a new definition per field is fine (the menu is idle then).
  const picker = useMemo(() => defineTypeaheadPicker<SlashItem>({
    trigger: /^\//,
    keyword: /[\w-]*/,
    getMatches: ({ keyword }) => filterItems(items, keyword),
    // Only on an empty line, so a path like "/blog" typed into a paragraph stays text.
    guard: ({ snapshot }) => {
      const block = selectors.getFocusTextBlock(snapshot)
      const text = block ? blockText(block.node) : null
      return text === '' || text === '/'
    },
    onSelect: [({ event, snapshot }) => {
      const m = event.match
      const del = raise({ type: 'delete', at: event.patternSelection })
      if (m.kind === 'style') {
        const list = selectors.getActiveListItem(snapshot)
        const key = selectors.getFocusTextBlock(snapshot)?.node._key
        // TES-723: a toggle heading starts open (its section is empty yet); another style is not a toggle heading.
        const toggle = key ? [m.toggle
          ? raise({ type: 'block.set', at: [{ _key: key }], props: { toggle: true } } as never)
          : raise({ type: 'block.unset', at: [{ _key: key }], props: ['toggle'] } as never)] : []
        return [del, ...(list ? [raise({ type: 'list item.remove', listItem: list })] : []), raise({ type: 'style.add', style: m.value }), ...toggle,
          ...(m.toggle && key ? [effect(() => setHeadingOpen(key, true))] : [])]
      }
      if (m.kind === 'list') {
        // A to-do item starts not done; another list keeps no check mark (and a list item is no toggle heading).
        const key = selectors.getFocusTextBlock(snapshot)?.node._key
        return [del, raise({ type: 'list item.add', listItem: m.value }), ...(key ? [raise({ type: 'block.unset', at: [{ _key: key }], props: ['checked', 'toggle'] } as never)] : [])]
      }
      if (m.kind === 'action') return [del, effect(() => onActionRef.current?.(m.value as SlashAction))]
      if (m.blockKind && MEDIA_KINDS.has(m.blockKind) && onMediaRef.current) return [del, effect(() => onMediaRef.current?.({ type: m.value, kind: m.blockKind! }))]
      const key = snapshot.context.keyGenerator()
      // A block inserted on the last line gets an empty line after it, so writing can go on below it.
      const focus = selectors.getFocusTextBlock(snapshot)
      const value = snapshot.context.value
      const last = !!focus && value[value.length - 1]?._key === focus.node._key
      const line = { _type: 'block', _key: snapshot.context.keyGenerator(), style: 'normal', markDefs: [], children: [{ _type: 'span', _key: snapshot.context.keyGenerator(), text: '', marks: [] }] }
      return [del, raise({ type: 'insert.block', block: { _type: m.value, _key: key }, placement: 'auto', select: 'end' }),
        ...(last ? [raise({ type: 'insert.block', block: line, placement: 'after', select: 'none' })] : []),
        effect(() => onBlockRef.current?.(key, m.blockKind))]
    }],
  }), [items])
  const tp = useTypeaheadPicker(picker)
  const active = !tp.snapshot.matches('idle')
  const { matches, selectedIndex, keyword } = tp.snapshot.context
  const [pos, setPos] = useState<{ top: number; left: number; up: boolean; max: number } | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // Place the menu under the caret (above it when there is no room), inside the viewport.
  const [retry, setRetry] = useState(0)
  const [scrolled, setScrolled] = useState(0)
  useLayoutEffect(() => {
    if (!active) { setPos(null); return }
    const sel = window.getSelection()
    // The browser may not have the caret yet (the menu opened from a button): look again on the next frame.
    if (!sel || !sel.rangeCount) { if (retry < 10) { const f = requestAnimationFrame(() => setRetry((n) => n + 1)); return () => cancelAnimationFrame(f) } return }
    let r = sel.getRangeAt(0).getBoundingClientRect()
    if (!r.width && !r.height) r = (sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement)?.getBoundingClientRect() ?? r
    // The menu is up to 320 px tall plus a 6 px gap; it opens on the side with room, and never runs past the viewport.
    const below = window.innerHeight - r.bottom - 22, above = r.top - 22
    const up = below < 320 && above > below
    setPos({ top: up ? r.top - 6 : r.bottom + 6, left: Math.max(16, Math.min(r.left, window.innerWidth - 16 - Math.min(320, window.innerWidth - 32))), up, max: Math.max(160, Math.min(320, up ? above : below)) })
  }, [active, keyword, retry, scrolled])
  // The text scrolled under the menu (the browser keeps the caret in view): the menu follows the caret.
  useEffect(() => {
    if (!active) return
    const on = () => setScrolled((n) => n + 1)
    window.addEventListener('scroll', on, true)
    return () => window.removeEventListener('scroll', on, true)
  }, [active])
  useEffect(() => { listRef.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }) }, [selectedIndex])

  if (!active || !pos) return null
  const groups = [...new Set(matches.map((m) => m.group))]
  return createPortal(
    <div ref={listRef} role="listbox" aria-label="Insert" data-pt-slash-menu data-testid="pt-slash-menu" onMouseDown={(e) => e.preventDefault()}
      className="fixed z-[70] max-h-80 w-80 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg animate-in fade-in-0 zoom-in-95 motion-reduce:animate-none"
      style={{ left: pos.left, maxHeight: pos.max, ...(pos.up ? { bottom: window.innerHeight - pos.top } : { top: pos.top }) }}>
      {matches.length === 0 ? <p className="px-2 py-3 text-center text-sm text-muted-foreground">No matches for “{keyword}”</p> : groups.map((g) => (
        <div key={g} role="group" aria-label={g}>
          <p className="px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground">{g}</p>
          {matches.map((m, i) => m.group !== g ? null : (
            <div key={m.id} role="option" aria-selected={i === selectedIndex} data-value={m.id}
              onMouseEnter={() => tp.send({ type: 'navigate to', index: i })} onClick={() => tp.send({ type: 'select' })}
              className={cn('flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm', i === selectedIndex && 'bg-accent text-accent-foreground')}>
              <span className="flex size-7 shrink-0 items-center justify-center rounded-md border bg-background"><m.icon className="size-4 text-muted-foreground" /></span>
              <span className="min-w-0 flex-1"><span className="block truncate">{m.title}</span>{m.description && <span className="block truncate text-xs text-muted-foreground">{m.description}</span>}</span>
              {m.hint && <kbd className="shrink-0 font-mono text-xs text-muted-foreground">{m.hint}</kbd>}
            </div>
          ))}
        </div>
      ))}
    </div>,
    document.body,
  )
}

/** The "+" on an empty line: types the "/" that opens the slash menu. */
export function EmptyLineInsert() {
  const editor = useEditor()
  return (
    <button type="button" contentEditable={false} aria-label="Insert a block or style" title="Insert (or type /)" data-testid="pt-empty-insert"
      onMouseDown={(e) => { e.preventDefault(); editor.send({ type: 'focus' }); editor.send({ type: 'insert.text', text: '/' }) }}
      className="absolute top-1/2 -translate-y-1/2 select-none max-sm:right-0 sm:-left-10 flex size-7 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-xs transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">
      <Plus className="size-4" />
    </button>
  )
}

// ---------------------------------------------------------------- selection toolbar

const LIST_NAMES: Record<string, string> = { bullet: 'Bulleted list', number: 'Numbered list', todo: 'To-do list' }
const LIST_ICONS: Record<string, ComponentType<{ className?: string }>> = { bullet: List, number: ListOrdered, todo: ListTodo }
const STYLE_ICONS: Record<string, ComponentType<{ className?: string }>> = { normal: Pilcrow, h1: Heading1, h2: Heading2, h3: Heading3, h4: Heading4, h5: Heading5, h6: Heading6, blockquote: TextQuote }

/** The kind of the block with the selection (Text, Heading 2, Bulleted list, …) as a menu that turns it into another. */
function TurnInto({ styles, lists }: { styles: string[]; lists: string[] }) {
  const editor = useEditor()
  const style = useEditorSelector(editor, selectors.getActiveStyle) ?? 'normal'
  const listItem = useEditorSelector(editor, selectors.getActiveListItem)
  const Kind = listItem ? LIST_ICONS[listItem] ?? List : STYLE_ICONS[style] ?? Pilcrow
  // TES-723: whether the block is a toggle heading (the property is set or unset with the style).
  const focusBlock = useEditorSelector(editor, (s) => selectors.getFocusTextBlock(s)?.node as Record<string, any> | undefined)
  const isToggle = focusBlock?.toggle === true && /^h[1-6]$/.test(style)
  const label = listItem ? LIST_NAMES[listItem] ?? 'List' : style === 'normal' ? 'Text' : isToggle ? `Toggle ${(STYLE_LABEL[style] ?? style).toLowerCase()}` : STYLE_LABEL[style] ?? style
  const setStyle = (s: string, toggle = false) => {
    if (listItem) editor.send({ type: 'list item.toggle', listItem })
    if (s !== style) editor.send({ type: 'style.toggle', style: s })
    const key = focusBlock?._key as string | undefined
    if (key) {
      editor.send((toggle ? { type: 'block.set', at: [{ _key: key }], props: { toggle: true } } : { type: 'block.unset', at: [{ _key: key }], props: ['toggle'] }) as never)
      if (toggle) setHeadingOpen(key, true)
    }
    editor.send({ type: 'focus' })
  }
  const setList = (l: string) => { if (l !== listItem) editor.send({ type: 'list item.toggle', listItem: l }); editor.send({ type: 'focus' }) }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label="Text style" title="Turn into" data-testid="pt-selection-turn-into" className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 data-[state=open]:bg-accent">
          <Kind className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1 truncate">{label}</span><ChevronRight className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="right" align="start" sideOffset={10} className="z-[70] w-48" onCloseAutoFocus={(e) => e.preventDefault()}>
        {styles.map((s) => { const Icon = STYLE_ICONS[s] ?? Pilcrow; return <DropdownMenuItem key={s} onSelect={() => setStyle(s)} data-active={!listItem && !isToggle && s === style || undefined} className="data-[active]:bg-accent/60"><Icon />{s === 'normal' ? 'Text' : STYLE_LABEL[s] ?? s}</DropdownMenuItem> })}
        {toggleHeadingStyles(styles).map((s) => { const Icon = STYLE_ICONS[s] ?? Pilcrow; return <DropdownMenuItem key={`toggle-${s}`} onSelect={() => setStyle(s, true)} data-active={!listItem && isToggle && s === style || undefined} className="data-[active]:bg-accent/60"><Icon />Toggle {(STYLE_LABEL[s] ?? s).toLowerCase()}</DropdownMenuItem> })}
        {lists.length > 0 && <DropdownMenuSeparator />}
        {lists.map((l) => { const Icon = LIST_ICONS[l] ?? List; return <DropdownMenuItem key={l} onSelect={() => setList(l)} data-active={l === listItem || undefined} className="data-[active]:bg-accent/60"><Icon />{LIST_NAMES[l] ?? l}</DropdownMenuItem> })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Bold, italic, … and link above a non-empty text selection. */
/**
 * `extra`: more buttons (TES-521: comment on the selection). Read-only, only those show, when there are any.
 * `turnInto`: the block's kind first, as a menu (the body of a Notion-style page, which has no fixed toolbar).
 */
export function SelectionToolbar({ readOnly, extra, turnInto }: { readOnly?: boolean; extra?: ReactNode; turnInto?: { styles: string[]; lists: string[] } } = {}) {
  const editor = useEditor()
  const comments = useDocumentComments()
  const expanded = useEditorSelector(editor, selectors.isSelectionExpanded)
  const text = useEditorSelector(editor, selectors.getSelectionText)
  const selection = useEditorSelector(editor, (s) => s.context.selection)
  const [rect, setRect] = useState<DOMRect | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const show = expanded && !!text.trim()

  useLayoutEffect(() => {
    if (!show) { setRect(null); return }
    const measure = () => {
      const sel = window.getSelection()
      if (!sel || !sel.rangeCount || sel.isCollapsed) return // focus moved into the toolbar (link field): keep the last place
      const r = sel.getRangeAt(0).getBoundingClientRect()
      if (r.width || r.height) setRect(r)
    }
    measure()
    window.addEventListener('scroll', measure, true)
    window.addEventListener('resize', measure)
    return () => { window.removeEventListener('scroll', measure, true); window.removeEventListener('resize', measure) }
  }, [show, selection])

  if (!show || !rect || (readOnly && !comments)) return null
  const w = ref.current?.offsetWidth ?? (turnInto ? 208 : 240)
  const h = ref.current?.offsetHeight ?? 150
  // A page's card sits under the selection, from its start (above only when there is no room below); the row sits above.
  const left = Math.max(8, Math.min(turnInto ? rect.left : rect.left + rect.width / 2 - w / 2, window.innerWidth - w - 8))
  const below = turnInto ? rect.bottom + 8 + h < window.innerHeight || rect.top < h + 16 : rect.top < 112
  return createPortal(
    <div ref={ref} role="toolbar" aria-label="Format selection" data-testid="pt-selection-toolbar" onMouseDown={(e) => { if (!(e.target as HTMLElement).closest('input')) e.preventDefault() }}
      className={cn('fixed z-[65] border bg-popover text-popover-foreground shadow-lg animate-in fade-in-0 motion-reduce:animate-none',
        turnInto ? 'w-52 rounded-xl p-1.5' : 'flex max-w-[calc(100vw-1rem)] items-center gap-0.5 overflow-x-auto rounded-lg p-1 [scrollbar-width:none]')}
      style={{ left, top: below ? rect.bottom + 8 : rect.top - 8, transform: below ? undefined : 'translateY(-100%)' }}>
      {turnInto ? (
        <>
          {!readOnly && <><TurnInto {...turnInto} /><div aria-hidden className="-mx-1.5 my-1.5 h-px bg-border" /></>}
          {!readOnly && <div className="grid grid-cols-6 place-items-center gap-0.5 px-0.5"><DecoratorButtons /><LinkControl side={below ? 'bottom' : 'top'} /></div>}
          {comments && !readOnly && <div aria-hidden className="-mx-1.5 my-1.5 h-px bg-border" />}
          {extra}
        </>
      ) : (
        <>
          {!readOnly && <DecoratorButtons />}
          {!readOnly && <LinkControl side={below ? 'bottom' : 'top'} />}
          {extra}
        </>
      )}
    </div>,
    document.body,
  )
}

/** Focus the editor once, when writing mode opens. */
export function AutoFocus() {
  const editor = useEditor()
  useEffect(() => {
    // After the editor has mounted; DOM focus as a fallback while it is still setting up.
    const t = setTimeout(() => {
      editor.send({ type: 'focus' })
      const el = document.querySelector<HTMLElement>('[data-testid=pt-writing-editor] [data-pt-editor]')
      if (el && document.activeElement !== el) el.focus({ preventScroll: true })
    }, 30)
    return () => clearTimeout(t)
  }, [editor])
  return null
}
