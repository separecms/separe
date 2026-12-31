// TES-434: other people's carets and selections inside Portable Text.
// The editor (Editor.tsx) provides CaretsCtx: who else is in the document (with their presence `selection`) and `report`,
// which sends this person's own caret with the presence heartbeat. A Portable Text input calls useRemoteCarets with its
// field path (with item keys; TES-592: top-level and nested rich text alike): it reports its selection (block and span
// keys plus offsets, so it survives edits elsewhere) and gets decorations for the editor (registered with RemoteCarets
// inside it, `editor.registerDecorations`): a coloured caret with the person's name, and a tint over a selected range. The editor keeps each one (by id) at its live position
// through edits until the person's next position arrives.
// A remote point is checked against the text this person has: a block or span that is not there drops it, an offset
// past the end of the span is clamped (their typing may not have arrived yet).
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react'
import { useEditor, useEditorSelector, type Decoration, type EditorSelection } from '@portabletext/editor'
import { hue } from '@/fields/UserInput'
import { cn } from '@/lib/utils'
import { presenceName, type PresenceEntry, type PresenceSelection, type SelectionPoint } from '@/lib/realtime/presence'

export interface CaretsValue {
  /** Others in this document (not this tab), with their selections. */
  others: PresenceEntry[]
  /** This person's caret or selection in the Portable Text field at `path` (null: none there now). */
  report: (path: string, selection: PresenceSelection | null) => void
}
export const CaretsCtx = createContext<CaretsValue | null>(null)

/** A person's colour (the same hue as their avatar). */
export const caretColor = (e: Pick<PresenceEntry, 'kind' | 'id'>) => (e.kind === 'user' ? `oklch(0.6 0.16 ${hue(e.id)})` : 'oklch(0.7 0.15 70)')

type Seg = string | number | { _key: string }
type Block = { _key?: string; _type?: string; children?: { _key?: string; text?: unknown }[] }

/** The editor's selection as presence carries it (top-level blocks; a deeper selection is not shared). */
export function toPresenceSelection(sel: EditorSelection): PresenceSelection | null {
  if (!sel) return null
  const point = (p: { path: Seg[]; offset: number }): SelectionPoint | null => {
    const [b, c, s] = p.path
    if (!b || typeof b !== 'object' || typeof b._key !== 'string') return null
    if (p.path.length === 1) return { block: b._key, offset: 0 }
    if (p.path.length !== 3 || c !== 'children' || !s || typeof s !== 'object' || typeof s._key !== 'string') return null
    return { block: b._key, child: s._key, offset: Math.max(0, Math.floor(p.offset)) }
  }
  const anchor = point(sel.anchor as never), focus = point(sel.focus as never)
  return anchor && focus ? { anchor, focus } : null
}

/** A remote point in this person's text: [block index, child index, point], or null when its block or span is gone. */
function locate(blocks: Block[], p: SelectionPoint): [number, number, { path: Seg[]; offset: number }] | null {
  const bi = blocks.findIndex((b) => b?._key === p.block)
  if (bi < 0) return null
  const b = blocks[bi]
  if (!p.child) return b._type === 'block' ? null : [bi, 0, { path: [{ _key: p.block }], offset: 0 }]
  const ci = Array.isArray(b.children) ? b.children.findIndex((c) => c?._key === p.child) : -1
  if (ci < 0) return null
  const text = b.children![ci].text
  const len = typeof text === 'string' ? text.length : 0
  return [bi, ci, { path: [{ _key: p.block }, 'children', { _key: p.child }], offset: Math.min(p.offset, len) }]
}

function Caret({ name, color, children }: PropsWithChildren<{ name: string; color: string }>) {
  // The name sits above the caret, to its right; near the editor's right edge it turns to the left instead of being cut.
  const label = useRef<HTMLSpanElement>(null)
  const [flip, setFlip] = useState(false)
  useLayoutEffect(() => {
    const el = label.current
    const box = el?.closest('[data-pt-editor]')?.getBoundingClientRect()
    if (!el || !box) return
    const r = el.getBoundingClientRect()
    if (!flip && r.right > box.right - 4) setFlip(true)
    else if (flip && r.left + 2 * r.width < box.right - 4) setFlip(false)
  })
  return (
    <span className="relative" data-remote-caret={name}>
      {children}
      <span contentEditable={false} aria-hidden data-remote-caret-line="" className="pointer-events-none absolute -top-px -bottom-px -left-px w-0.5 rounded-full select-none" style={{ background: color }}>
        <span ref={label} className={cn('absolute bottom-full mb-px max-w-40 truncate rounded-[3px] px-1 py-px font-sans text-[10px] leading-3 font-medium whitespace-nowrap text-white not-italic shadow-xs', flip ? 'right-0 rounded-br-none' : 'left-0 rounded-bl-none')} style={{ background: color }}>{name}</span>
      </span>
    </span>
  )
}

/** The others' carets and selections in one Portable Text input, and the reporter of this person's own. */
export interface RemoteSelections {
  entries: PresenceEntry[]
}

/**
 * Report this input's selection; the others' selections in it (RemoteCarets draws them inside the editor). `path` is the
 * input's field path with item keys (TES-592: nested rich text too, such as `body[_key=="a1"].body`), the same in every
 * Studio that has the document open.
 */
export function useRemoteCarets(path: string): { remote: RemoteSelections; onSelection: (sel: EditorSelection) => void } {
  const ctx = useContext(CaretsCtx)
  const report = ctx?.report
  const onSelection = useCallback((sel: EditorSelection) => { report?.(path, toPresenceSelection(sel)) }, [report, path])
  const here = (ctx?.others ?? []).filter((e) => e.path === path && e.selection)
  // A new object only when a caret moves.
  const sig = here.map((e) => `${e.session}:${e.kind}:${e.id}:${e.name}:${JSON.stringify(e.selection)}`).join('|')
  const remote = useMemo(() => ({ entries: here }), [sig]) // eslint-disable-line react-hooks/exhaustive-deps -- `here` is a new list on every render; `sig` holds all that decorationsFor draws from (`self` never changes for a session)
  return { remote, onSelection }
}

/** The keys and text lengths of an editor's blocks: a caret is placed again when this changes under it. */
const shapeOf = (blocks: Block[]) => JSON.stringify(blocks.map((b) => [b?._key, b?.children?.map((c) => [c?._key, typeof c?.text === 'string' ? c.text.length : 0])]))

/** The editor decorations of the others' selections, checked against the text the editor holds now. */
function decorationsFor(entries: PresenceEntry[], blocks: Block[]): Decoration[] {
  const out: Decoration[] = []
  for (const e of entries) {
    const a = locate(blocks, e.selection!.anchor)
    if (!a) continue
    const f = locate(blocks, e.selection!.focus) ?? a
    const name = presenceName(e)
    const color = caretColor(e)
    // The tint first (outermost), then the caret at the focus.
    const collapsed = a[0] === f[0] && a[1] === f[1] && a[2].offset === f[2].offset
    if (!collapsed) {
      const forward = a[0] < f[0] || (a[0] === f[0] && (a[1] < f[1] || (a[1] === f[1] && a[2].offset <= f[2].offset)))
      const [start, end] = forward ? [a[2], f[2]] : [f[2], a[2]]
      out.push({ id: `${e.session}:selection`, type: 'range', range: { anchor: start as never, focus: end as never },
        render: ({ children }) => <span data-remote-selection={name} style={{ background: `color-mix(in oklch, ${color} 22%, transparent)` }}>{children}</span> })
    }
    out.push({ id: `${e.session}:caret`, type: 'range', range: { anchor: f[2] as never, focus: f[2] as never },
      render: ({ children }) => <Caret name={name} color={color}>{children}</Caret> })
  }
  return out
}

/**
 * Inside an EditorProvider: the others' carets and selections as registered decorations. They are placed against the
 * editor's own text once a remote change has reached it (a task later than the render that carried it), and placed
 * again when the text under them changes, so a caret that ran ahead of the text it typed lands where it belongs.
 * TES-592: the text is the editor's own value, not the input's: an editor that has just mounted (nested rich text in
 * a block's side panel remounts with each remote change) gets its blocks after the first render, and its carets then.
 */
export function RemoteCarets({ remote }: { remote: RemoteSelections }) {
  const editor = useEditor()
  const reg = useRef<ReturnType<typeof editor.registerDecorations> | null>(null)
  const latest = useRef(remote)
  latest.current = remote
  const shape = useEditorSelector(editor, (s) => (latest.current.entries.length ? shapeOf((s.context.value ?? []) as unknown as Block[]) : ''))
  const place = useCallback(() => {
    const blocks = (editor.getSnapshot().context.value ?? []) as unknown as Block[]
    reg.current?.update(decorationsFor(latest.current.entries, blocks))
  }, [editor])
  useEffect(() => {
    const r = editor.registerDecorations({ decorations: [] })
    reg.current = r
    place()
    return () => { r.unregister(); if (reg.current === r) reg.current = null }
  }, [editor, place])
  useEffect(() => {
    const t = setTimeout(place, 0)
    return () => clearTimeout(t)
  }, [remote, shape, place])
  return null
}
