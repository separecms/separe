// TES-723: toggle headings, as in Notion: a heading with `toggle: true` folds the blocks after it, up to the next heading
// of the same or a higher level (the stored text stays flat; the website renders the section as <details>). In the
// editor the heading shows a chevron; a closed section's blocks are hidden. Sections are closed when the text loads (as
// toggles are), a heading made a toggle heading here starts open, and a section opens by itself when the caret moves
// into it (arrow keys, a search, a link to a block), so text is never edited unseen. ⌘↵ in the heading opens or closes it.
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { useEditor, useEditorSelector } from '@portabletext/editor'
import * as selectors from '@portabletext/editor/selectors'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'

type Obj = Record<string, any>
const HEADING = /^h([1-6])$/

/** Whether a block is a toggle heading. */
export const isToggleHeading = (b: Obj | undefined) => !!b && b._type === 'block' && b.toggle === true && !b.listItem && HEADING.test(b.style ?? '')
const headingLevel = (b: Obj | undefined) => (b && b._type === 'block' && !b.listItem ? Number(HEADING.exec(b.style ?? '')?.[1] ?? 0) : 0)

// ------------------------------------------------------------------------------------------------ open sections

/** The toggle headings that are open, kept while the page is open. */
const open = new Set<string>()
let version = 0
const listeners = new Set<() => void>()
const emit = () => { version++; for (const l of listeners) l() }
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
export const isHeadingOpen = (key: string) => open.has(key)
export function setHeadingOpen(key: string, on: boolean) {
  if (open.has(key) === on) return
  if (on) open.add(key)
  else open.delete(key)
  emit()
}
const useOpenVersion = () => useSyncExternalStore(subscribe, () => version)

/**
 * For each block of the text: the key of the closed toggle heading that hides it, if any; and for each toggle heading
 * the number of blocks it folds.
 */
export function foldSections(value: Obj[], isOpen: (key: string) => boolean): { hiddenBy: Map<string, string>; size: Map<string, number>; owners: Map<string, string[]> } {
  const hiddenBy = new Map<string, string>()
  const size = new Map<string, number>()
  const owners = new Map<string, string[]>() // block → the toggle headings around it, outermost first
  const stack: { level: number; key: string }[] = []
  for (const b of value) {
    const key = String(b?._key ?? '')
    const level = headingLevel(b)
    if (level) while (stack.length && stack[stack.length - 1].level >= level) stack.pop()
    if (stack.length) {
      owners.set(key, stack.map((s) => s.key))
      for (const s of stack) size.set(s.key, (size.get(s.key) ?? 0) + 1)
      const closed = stack.find((s) => !isOpen(s.key))
      if (closed) hiddenBy.set(key, closed.key)
    }
    if (level && isToggleHeading(b)) { stack.push({ level, key }); if (!size.has(key)) size.set(key, 0) }
  }
  return { hiddenBy, size, owners }
}

interface FoldCtx { hiddenBy: Map<string, string>; size: Map<string, number>; owners: Map<string, string[]> }
const Fold = createContext<FoldCtx | null>(null)

/** Inside EditorProvider: which blocks are folded away, and opens a section the caret moves into. */
export function ToggleHeadingsProvider({ children }: { children: ReactNode }) {
  const editor = useEditor()
  const value = useEditorSelector(editor, (s) => s.context.value) as Obj[]
  const v = useOpenVersion()
  const fold = useMemo(() => foldSections(value ?? [], isHeadingOpen), [value, v])
  const focusKey = useEditorSelector(editor, (s) => (s.context.selection?.focus?.path?.[0] as { _key?: string } | undefined)?._key)
  useEffect(() => {
    if (!focusKey || !fold.hiddenBy.has(focusKey)) return
    for (const k of fold.owners.get(focusKey) ?? []) setHeadingOpen(k, true)
  }, [focusKey, fold])
  const ctx = useMemo(() => ({ hiddenBy: fold.hiddenBy, size: fold.size, owners: fold.owners }), [fold])
  return <Fold.Provider value={ctx}>{children}</Fold.Provider>
}

/** Whether a block is in a closed section (it renders hidden). */
export function useFolded(key: string | undefined): boolean {
  const ctx = useContext(Fold)
  return !!key && !!ctx?.hiddenBy.has(key)
}

/** The chevron of a toggle heading: opens and closes its section. */
export function HeadingToggle({ blockKey, label, writing }: { blockKey: string; label: string; writing?: boolean }) {
  const ctx = useContext(Fold)
  const editor = useEditor()
  useOpenVersion()
  const isOpen = isHeadingOpen(blockKey)
  const n = ctx?.size.get(blockKey) ?? 0
  const name = label.trim() || 'section'
  return (
    <button type="button" contentEditable={false} data-testid="pt-heading-toggle" aria-expanded={isOpen}
      aria-label={`${isOpen ? 'Close' : 'Open'} “${name}”${!isOpen && n ? ` (${n} block${n === 1 ? '' : 's'} inside)` : ''}`}
      title={isOpen ? 'Close the section' : n ? `Open the section (${n} block${n === 1 ? '' : 's'})` : 'Open the section'}
      onMouseDown={(e) => { e.preventDefault(); e.stopPropagation() }}
      onClick={(e) => {
        e.preventDefault(); e.stopPropagation()
        // Closing a section with the caret inside it: the caret goes to the heading (else the section would open again).
        if (isOpen) {
          const focus = (editor.getSnapshot().context.selection?.focus?.path?.[0] as { _key?: string } | undefined)?._key
          if (focus && ctx?.owners.get(focus)?.includes(blockKey)) editor.send({ type: 'select.block', at: [{ _key: blockKey }], select: 'end' } as never)
        }
        setHeadingOpen(blockKey, !isOpen)
      }}
      className={cn('absolute top-[0.15em] left-0 flex size-[1.35em] max-h-8 max-w-8 min-h-6 min-w-6 select-none items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none', writing ? '-ml-0.5' : '')}>
      <ChevronRight className={cn('size-[0.8em] min-h-4 min-w-4 transition-transform motion-reduce:transition-none', isOpen && 'rotate-90')} aria-hidden />
    </button>
  )
}

/** ⌘↵ in a toggle heading opens or closes its section; false when the caret is elsewhere. */
export function toggleFocusedHeading(editor: { getSnapshot: () => any } | null): boolean {
  if (!editor) return false
  const node = selectors.getFocusTextBlock(editor.getSnapshot())?.node as Obj | undefined
  if (!isToggleHeading(node)) return false
  const key = String(node!._key)
  setHeadingOpen(key, !isHeadingOpen(key))
  return true
}

/** The heading levels offered as toggle headings (Notion has three). */
export const toggleHeadingStyles = (styles: string[]) => styles.filter((s) => /^h[1-3]$/.test(s))
