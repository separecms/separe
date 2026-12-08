// TES-722: Notion's block handle for the page body and writing mode. Hovering a block shows "+" and a six-dot grip at its
// left: "+" adds a line below and opens the slash menu; dragging the grip moves the block (a line shows where it lands);
// a click on the grip (or ⌘/ in the text) opens the block's menu: Turn into, Move up and down, Duplicate, Copy link to
// block, Delete (and Edit for blocks with a panel). ⌘⇧↑ and ⌘⇧↓ move the block with the caret, ⌘D duplicates it.
// Text blocks and block objects get the same handle and menu; a block object's own toolbar stays for its panel.
// On narrow screens and touch the handle shows for the block with the caret, inside the content's right edge.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useEditor, useEditorSelector } from '@portabletext/editor'
import { ArrowDown, ArrowUp, Copy, GripVertical, Hash, MessageSquarePlus, Pencil, Plus, Repeat2, Trash2 } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { newKey } from '@/lib/pt'
import { cn } from '@/lib/utils'
import { modKey } from '@/components/app/common'
import { STYLE_LABEL, blockText } from './format'
import { setHeadingOpen, toggleHeadingStyles } from './toggle-headings' // TES-723
import { useBlockLink } from './links'
import { useDocumentComments } from '@/lib/comments' // TES-521: comment on a block
import { emptyLine, usePTEditBlock } from './BlockObject'

type Obj = Record<string, any>
const BLOCK = '[data-slot="pt-block"], [data-pt-block="object"]'
const LIST_LABEL: Record<string, string> = { bullet: 'Bulleted list', number: 'Numbered list', todo: 'To-do list' }
/** The gutter the handle needs at the left of a block; with less room it sits inside the content's right edge. */
const GUTTER = 54

const keyOf = (el: Element) => el.getAttribute('data-block-key') ?? el.getAttribute('data-pt-key') ?? ''
/** The top-level blocks of the editable (not the blocks of an editor inside a block). */
function topBlocks(editable: Element): HTMLElement[] {
  // TES-723: not the blocks of a closed toggle heading's section (hidden).
  return [...editable.querySelectorAll<HTMLElement>(BLOCK)].filter((el) => el.closest('[data-pt-editor]') === editable && !el.parentElement?.closest(BLOCK) && !el.hasAttribute('data-folded'))
}
const blockEl = (editable: Element | null, key: string) => (editable && key ? topBlocks(editable).find((el) => keyOf(el) === key) ?? null : null)
function scrollParent(el: Element | null): HTMLElement | null {
  for (let p = el?.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowY; if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p }
  return document.scrollingElement as HTMLElement | null
}

/** A copy of a block with new keys (its spans too), for Duplicate. */
function duplicate(b: Obj): Obj {
  return { ...b, _key: newKey(), ...(Array.isArray(b.children) ? { children: b.children.map((c: Obj) => ({ ...c, _key: newKey() })) } : {}) }
}

export function BlockHandle({ root, styles, lists, field }: { root: RefObject<HTMLElement | null>; styles: string[]; lists: string[]; /** the field's path, for a comment on a block */ field?: string }) {
  const editor = useEditor()
  const comments = useDocumentComments()
  /** A new comment thread on the block, quoting the start of its text. */
  const comment = (key: string) => {
    if (!comments || !field) return
    const b = ((editor.getSnapshot().context.value ?? []) as Obj[]).find((x) => x._key === key)
    const words = (Array.isArray(b?.children) ? b.children.map((c: Obj) => (typeof c.text === 'string' ? c.text : '')).join('') : '').replace(/\s+/g, ' ').trim()
    const text = words.length > 120 ? `${words.slice(0, 119)}…` : words
    comments.start({ field, block: key, ...(text ? { text } : {}) })
  }
  const edit = usePTEditBlock()
  const copyLink = useBlockLink()
  const value = useEditorSelector(editor, (s) => s.context.value as Obj[] | undefined) ?? []
  const focusKey = useEditorSelector(editor, (s) => (s.context.selection?.focus.path[0] as { _key?: string } | undefined)?._key ?? '')
  const [hoverKey, setHoverKey] = useState('')
  const [menu, setMenu] = useState<string>('') // the key of the block whose menu is open
  const [drag, setDrag] = useState<{ key: string; gap: number; y: number; left: number; width: number } | null>(null)
  const [, setTick] = useState(0)
  const [coarse, setCoarse] = useState(() => typeof window !== 'undefined' && window.matchMedia('(hover: none)').matches)
  const leave = useRef<ReturnType<typeof setTimeout>>(undefined)
  const editable = () => root.current?.querySelector<HTMLElement>('[data-pt-editor]') ?? null

  // Hover: the block under the pointer; leaving the text hides the handle a moment later (unless the pointer is on it).
  useEffect(() => {
    const el = root.current
    if (!el) return
    const move = (e: MouseEvent) => {
      const ed = editable()
      const t = (e.target as Element | null)?.closest?.(BLOCK)
      const top = t && ed && topBlocks(ed).includes(t as HTMLElement) ? t : null
      // Between blocks (margins) keep the last one; a block nested in another resolves to its top-level block.
      const nested = !top && t && ed ? topBlocks(ed).find((b) => b.contains(t)) : null
      const k = top ? keyOf(top) : nested ? keyOf(nested) : ''
      if (k) { clearTimeout(leave.current); setHoverKey(k) }
    }
    const out = () => { clearTimeout(leave.current); leave.current = setTimeout(() => setHoverKey(''), 250) }
    el.addEventListener('mousemove', move)
    el.addEventListener('mouseleave', out)
    return () => { el.removeEventListener('mousemove', move); el.removeEventListener('mouseleave', out); clearTimeout(leave.current) }
  }, [root]) // eslint-disable-line react-hooks/exhaustive-deps

  // Follow scrolling and resizing; follow touch versus mouse.
  useEffect(() => {
    const tick = () => setTick((n) => n + 1)
    const mq = window.matchMedia('(hover: none)')
    const onMq = () => setCoarse(mq.matches)
    window.addEventListener('scroll', tick, true)
    window.addEventListener('resize', tick)
    mq.addEventListener('change', onMq)
    return () => { window.removeEventListener('scroll', tick, true); window.removeEventListener('resize', tick); mq.removeEventListener('change', onMq) }
  }, [])

  const index = (key: string) => value.findIndex((b) => b?._key === key)
  const at = (key: string) => [{ _key: key }] as never
  const sel = (key: string) => ({ anchor: { path: [{ _key: key }], offset: 0 }, focus: { path: [{ _key: key }], offset: 0 } })
  const focus = () => editor.send({ type: 'focus' })
  const moveBy = (key: string, d: -1 | 1) => { editor.send({ type: d < 0 ? 'move.block up' : 'move.block down', at: at(key) } as never); focus() }
  const dup = (key: string) => {
    const b = value[index(key)]
    if (!b) return
    editor.send({ type: 'insert.block', block: duplicate(b), placement: 'after', at: sel(key), select: 'none' } as never)
    focus()
  }
  const remove = (key: string) => { editor.send({ type: 'delete.block', at: at(key) } as never); focus() }
  const turnInto = (key: string, to: { style?: string; list?: string; toggle?: boolean }) => {
    const b = value[index(key)]
    if (!b || b._type !== 'block') return
    if (to.style) {
      // TES-723: a toggle heading (it starts open); any other style is not one.
      editor.send({ type: 'block.set', at: at(key), props: { style: to.style, ...(to.toggle ? { toggle: true } : {}) } } as never)
      editor.send({ type: 'block.unset', at: at(key), props: ['listItem', 'level', 'checked', ...(to.toggle ? [] : ['toggle'])] } as never)
      if (to.toggle) setHeadingOpen(key, true)
    } else if (to.list) {
      editor.send({ type: 'block.set', at: at(key), props: { style: 'normal', listItem: to.list, level: b.level ?? 1 } } as never)
      editor.send({ type: 'block.unset', at: at(key), props: [...(to.list !== 'todo' ? ['checked'] : []), 'toggle'] } as never)
    }
    focus()
  }
  /** "+": a new line below the block, with the slash menu open on it. */
  const plus = (key: string) => {
    const line = emptyLine()
    editor.send({ type: 'insert.block', block: line, placement: 'after', at: sel(key), select: 'start' } as never)
    editor.send({ type: 'focus' })
    // Once the browser has the caret on the new line (the slash menu opens at the caret).
    requestAnimationFrame(() => editor.send({ type: 'insert.text', text: '/' }))
  }

  // Keyboard: ⌘/ opens the menu of the block with the caret; ⌘⇧↑/↓ move it; ⌘D duplicates it.
  useEffect(() => {
    const el = root.current
    if (!el) return
    const down = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || !(e.target as Element | null)?.closest?.('[data-pt-editor]')) return
      if ((e.target as Element).closest('[data-pt-editor]') !== editable()) return
      const key = (editor.getSnapshot().context.selection?.focus.path[0] as { _key?: string } | undefined)?._key
      if (!key) return
      if (e.key === '/' && !e.shiftKey) { e.preventDefault(); setHoverKey(''); setMenu(key) }
      else if (e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); moveBy(key, e.key === 'ArrowUp' ? -1 : 1) }
      else if (!e.shiftKey && e.key.toLowerCase() === 'd') { e.preventDefault(); dup(key) }
    }
    el.addEventListener('keydown', down, true)
    return () => el.removeEventListener('keydown', down, true)
  }) // eslint-disable-line react-hooks/exhaustive-deps

  // The block the handle is for: the open menu's, the dragged one, the hovered one; on touch the one with the caret.
  const key = menu || drag?.key || (coarse ? focusKey : hoverKey || '')
  const ed = editable()
  const el = blockEl(ed, key)
  const node = value[index(key)]
  // An empty line with the caret has its own "+" (EmptyLineInsert): no handle there.
  const emptyFocused = !!node && node._type === 'block' && !node.listItem && (node.style ?? 'normal') === 'normal' && blockText(node) === '' && key === focusKey && !menu
  const [pos, setPos] = useState<{ top: number; left: number; inside: boolean } | null>(null)
  useLayoutEffect(() => {
    const next = (() => {
      if (!el || !ed || emptyFocused) return null
      const r = el.getBoundingClientRect()
      if (r.bottom < 0 || r.top > window.innerHeight) return null
      const er = ed.getBoundingClientRect()
      const textual = el.matches('[data-slot="pt-block"]')
      const lh = textual ? parseFloat(getComputedStyle(el).lineHeight) || 24 : 28
      const inside = coarse || er.left < GUTTER
      // Inside the edge a block object keeps its own toolbar (Edit and the same menu), which sits there.
      if (inside && !textual) return null
      return { top: Math.round(r.top + (textual ? lh / 2 : 14) - 12), left: Math.round(inside ? Math.min(er.right, window.innerWidth - 8) - 50 : r.left - GUTTER + 2), inside }
    })()
    // Only a change re-renders (this runs after every render).
    setPos((p) => (p === next || (p && next && p.top === next.top && p.left === next.left && p.inside === next.inside) ? p : next))
  })

  // Drag with the grip: a line shows where the block lands; the editor moves it on release.
  const startDrag = (e: React.PointerEvent<HTMLButtonElement>, k: string) => {
    if (e.button !== 0) return
    const btn = e.currentTarget
    const x0 = e.clientX, y0 = e.clientY
    let dragging = false
    let gap = -1
    btn.setPointerCapture(e.pointerId)
    const blocks = () => (ed ? topBlocks(ed) : [])
    const scroller = scrollParent(ed)
    const moveTo = (ev: PointerEvent) => {
      if (!dragging && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return
      if (!dragging) { dragging = true; el?.setAttribute('data-dragging', '') }
      const list = blocks()
      if (!list.length || !ed) return
      // The gap nearest the pointer: before the first block whose middle is below it.
      let g = list.findIndex((b) => { const r = b.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2 })
      if (g < 0) g = list.length
      gap = g
      const er = ed.getBoundingClientRect()
      const y = g < list.length ? list[g].getBoundingClientRect().top - 4 : list[list.length - 1].getBoundingClientRect().bottom + 4
      setDrag({ key: k, gap: g, y, left: er.left, width: er.width })
      // Near the top or bottom edge the page scrolls.
      if (scroller) { if (ev.clientY < 64) scroller.scrollBy(0, -12); else if (ev.clientY > window.innerHeight - 64) scroller.scrollBy(0, 12) }
    }
    const up = () => {
      btn.removeEventListener('pointermove', moveTo)
      btn.removeEventListener('pointerup', up)
      btn.removeEventListener('pointercancel', cancel)
      el?.removeAttribute('data-dragging')
      setDrag(null)
      if (!dragging) { setMenu(k); return }
      const list = blocks().map(keyOf)
      const from = list.indexOf(k)
      if (from < 0 || gap < 0 || gap === from || gap === from + 1) return
      const to = gap < from ? list[gap] : list[gap - 1]
      if (to) { editor.send({ type: 'move.block', at: at(k), to: at(to) } as never); focus() }
    }
    const cancel = () => { dragging = false; gap = -1; up() }
    btn.addEventListener('pointermove', moveTo)
    btn.addEventListener('pointerup', up)
    btn.addEventListener('pointercancel', cancel)
  }

  if (!pos || !node) return drag ? createPortal(<DropLine drag={drag} />, document.body) : null
  const i = index(key)
  const textual = node._type === 'block'
  const styleLabel = node.style ? STYLE_LABEL[node.style] ?? node.style : 'Text'
  const label = textual ? (node.listItem ? LIST_LABEL[node.listItem] ?? 'List item' : node.style && node.style !== 'normal' ? (node.toggle === true && /^h[1-6]$/.test(node.style) ? `Toggle ${styleLabel.toLowerCase()}` : styleLabel) : 'Text') : String(node._type)
  return createPortal(
    <>
      <div data-testid="pt-block-handle" data-key={key} data-caret={focusKey || undefined} data-inside={pos.inside || undefined}
        onMouseEnter={() => clearTimeout(leave.current)} onMouseLeave={() => { if (!menu) { clearTimeout(leave.current); leave.current = setTimeout(() => setHoverKey(''), 250) } }}
        className={cn('fixed z-[62] flex items-center gap-0.5 rounded-md', pos.inside && 'border bg-background/95 p-0.5 shadow-xs backdrop-blur')}
        style={{ top: pos.top, left: pos.left }}>
        <button type="button" aria-label="Add a block below" title="Add a block below" data-testid="pt-handle-plus" tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()} onClick={() => plus(key)}
          className="flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
          <Plus className="size-4" />
        </button>
        <DropdownMenu open={menu === key} onOpenChange={(o) => setMenu(o ? key : '')} modal={false}>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label={`Drag to move, or open the menu of this ${label.toLowerCase()} block`} title={`Drag to move · click for the menu (${modKey}/)`} data-testid="pt-handle-grip"
              onPointerDown={(e) => { e.preventDefault(); startDrag(e, key) }}
              onClick={(e) => { if (e.detail === 0) setMenu(key) }}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') { e.preventDefault(); setMenu(key) } }}
              className="flex h-6 w-5 cursor-grab touch-none items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground active:cursor-grabbing focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
              <GripVertical className="size-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side={pos.inside ? 'bottom' : 'left'} className="w-56" data-testid="pt-handle-menu"
            onCloseAutoFocus={(e) => { e.preventDefault(); focus() }}>
            <p className="px-2 py-1 text-xs font-medium text-muted-foreground">{label}</p>
            {textual && (styles.length > 1 || lists.length > 0) && (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger><Repeat2 />Turn into</DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-48" data-testid="pt-handle-turn-into">
                  {styles.map((s) => <DropdownMenuItem key={s} onSelect={() => turnInto(key, { style: s })} data-active={!node.listItem && !node.toggle && (node.style ?? 'normal') === s || undefined}>{s === 'normal' ? 'Text' : STYLE_LABEL[s] ?? s}</DropdownMenuItem>)}
                  {toggleHeadingStyles(styles).map((s) => <DropdownMenuItem key={`toggle-${s}`} onSelect={() => turnInto(key, { style: s, toggle: true })} data-active={!node.listItem && node.toggle === true && node.style === s || undefined}>Toggle {(STYLE_LABEL[s] ?? s).toLowerCase()}</DropdownMenuItem>)}
                  {lists.length > 0 && <DropdownMenuSeparator />}
                  {lists.map((l) => <DropdownMenuItem key={l} onSelect={() => turnInto(key, { list: l })} data-active={node.listItem === l || undefined}>{LIST_LABEL[l] ?? l}</DropdownMenuItem>)}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )}
            {!textual && <DropdownMenuItem onSelect={() => edit(key)}><Pencil />Edit</DropdownMenuItem>}
            <DropdownMenuItem disabled={i <= 0} onSelect={() => moveBy(key, -1)}><ArrowUp />Move up<span className="ml-auto text-xs text-muted-foreground">{modKey}⇧↑</span></DropdownMenuItem>
            <DropdownMenuItem disabled={i < 0 || i >= value.length - 1} onSelect={() => moveBy(key, 1)}><ArrowDown />Move down<span className="ml-auto text-xs text-muted-foreground">{modKey}⇧↓</span></DropdownMenuItem>
            <DropdownMenuItem onSelect={() => dup(key)}><Copy />Duplicate<span className="ml-auto text-xs text-muted-foreground">{modKey}D</span></DropdownMenuItem>
            {copyLink && <DropdownMenuItem onSelect={() => copyLink(key)}><Hash />Copy link to block</DropdownMenuItem>}
            {comments && field && <DropdownMenuItem onSelect={() => comment(key)} data-testid="pt-comment-block"><MessageSquarePlus />Comment</DropdownMenuItem>}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => remove(key)}><Trash2 />Delete</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {drag && <DropLine drag={drag} />}
    </>,
    document.body,
  )
}

function DropLine({ drag }: { drag: { y: number; left: number; width: number } }) {
  return <div aria-hidden data-testid="pt-drop-line" className="pointer-events-none fixed z-[63] h-0.5 rounded-full bg-primary" style={{ top: drag.y, left: drag.left, width: drag.width }} />
}
