// TES-883: what the open Content list remembers while a document opens, closes and the next one opens. The wide list
// (screens/pages/Database.tsx) and the pane beside the editor (DocumentList.tsx) are two components over the same rows:
// the URL carries the search, the filters, the sort and the view (lib/content-screens.ts), React Query the loaded pages,
// and this memory the rest: the picked rows, a view's unsaved layout and columns, expanded sub-pages, a calendar's
// month, where the list was scrolled to and the document opened last. The desk (Desk.tsx) keeps one memory for the list
// on its path and starts a new one for another list. Without a provider (a linked view inside a page) it is plain state.
import { createContext, useContext, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction, type UIEvent } from 'react'

export type ListMemory = Map<string, unknown>
const Ctx = createContext<ListMemory | null>(null)
export const ListMemoryProvider = Ctx.Provider

/** `useState` whose value the other width of the same list starts with. */
export function useListState<T>(name: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const mem = useContext(Ctx)
  const [value, setValue] = useState<T>(() => (mem?.has(name) ? (mem.get(name) as T) : initial))
  useEffect(() => { mem?.set(name, value) }, [mem, name, value])
  return [value, setValue]
}

/** The document the desk opened last from this list. */
export const LAST_OPENED = 'last'

/** Marks the scroll container of a list's layout. */
export const LIST_SCROLL = '[data-list-scroll]'

const inView = (el: HTMLElement, box: HTMLElement) => { const a = el.getBoundingClientRect(), b = box.getBoundingClientRect(); return a.top >= b.top + 36 && a.bottom <= b.bottom } // 36: the table's sticky header

/**
 * The list's place. Coming back, the list is scrolled where it was, with the document opened last in view; `focus`
 * (the wide list) also puts the keyboard on its row, unless something else has the focus. Beside the editor, the open
 * document's row is kept in view. Returns the scroll handler for the list's root element.
 */
export function useListPlace(root: RefObject<HTMLElement | null>, { name, ready, open, focus = false }: { name: string; ready: boolean; open?: string; focus?: boolean }) {
  const mem = useContext(Ctx)
  const restored = useRef(false)
  useEffect(() => {
    if (!mem || !ready) return
    const first = !restored.current
    const id = open ?? (first ? (mem.get(LAST_OPENED) as string | undefined) : undefined)
    const saved = first ? (mem.get(`scroll.${name}`) as { top: number; left: number } | undefined) : undefined
    if (!id && !saved) { restored.current = true; return }
    // The layout may still be loading its code: wait for its rows for up to a second.
    let frames = 60, raf = 0
    const run = () => {
      const box = root.current?.querySelector<HTMLElement>(LIST_SCROLL)
      const row = id ? box?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`) : null
      if (!box || (!box.querySelector('[data-id]') && frames > 0)) { if (frames-- > 0) raf = requestAnimationFrame(run); return }
      restored.current = true
      if (saved) { box.scrollTop = saved.top; box.scrollLeft = saved.left }
      if (row && !inView(row, box)) {
        const r = row.getBoundingClientRect(), b = box.getBoundingClientRect()
        box.scrollTop += r.top - b.top - (box.clientHeight - r.height) / 2
      }
      if (focus && first && row && (!document.activeElement || document.activeElement === document.body)) {
        (row.querySelector<HTMLElement>('[data-testid=view-title-cell]') ?? row.querySelector<HTMLElement>('[data-desk-item], a'))?.focus({ preventScroll: true })
      }
    }
    run()
    return () => cancelAnimationFrame(raf)
  }, [mem, ready, open]) // eslint-disable-line react-hooks/exhaustive-deps
  return (e: UIEvent<HTMLElement>) => {
    const box = e.target as HTMLElement
    if (mem && restored.current && box instanceof HTMLElement && box.matches(LIST_SCROLL)) mem.set(`scroll.${name}`, { top: box.scrollTop, left: box.scrollLeft })
  }
}
