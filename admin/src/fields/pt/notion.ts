// TES-722: what the Studio knows about Notion's basic blocks (src/schema/fields/types/notion-blocks.ts on the server):
// the callout's tones and their colours, the divider's styles, and the headings a table of contents lists; (TES-723) the
// column count and the button styles.
import { CircleCheck, Info, StickyNote, TriangleAlert, type LucideIcon } from 'lucide-react'
import { blockText } from './format'

export type CalloutTone = 'info' | 'note' | 'success' | 'warning'
export const CALLOUT_TONES: { value: CalloutTone; title: string; icon: LucideIcon; box: string; icon_: string }[] = [
  { value: 'info', title: 'Info', icon: Info, box: 'border-sky-500/30 bg-sky-500/[0.06] text-sky-950 dark:text-sky-100', icon_: 'text-sky-600 dark:text-sky-400' },
  { value: 'note', title: 'Note', icon: StickyNote, box: 'border-border bg-muted/50', icon_: 'text-muted-foreground' },
  { value: 'success', title: 'Success', icon: CircleCheck, box: 'border-emerald-500/30 bg-emerald-500/[0.06] text-emerald-950 dark:text-emerald-100', icon_: 'text-emerald-600 dark:text-emerald-400' },
  { value: 'warning', title: 'Warning', icon: TriangleAlert, box: 'border-amber-500/40 bg-amber-500/[0.07] text-amber-950 dark:text-amber-100', icon_: 'text-amber-600 dark:text-amber-400' },
]
export const calloutTone = (v: unknown) => CALLOUT_TONES.find((t) => t.value === v) ?? CALLOUT_TONES[0]

// TES-723: columns and buttons (src/schema/fields/types/notion-layout.ts)
export const COLUMNS_MIN = 2
export const COLUMNS_MAX = 4
/** A columns block's columns (objects only). */
export const columnsOf = (v: Record<string, any> | undefined): Record<string, any>[] => (Array.isArray(v?.columns) ? v.columns.filter((c: unknown) => c && typeof c === 'object') : [])
export const BUTTON_STYLES = [
  { value: 'primary', title: 'Primary', variant: 'default' },
  { value: 'secondary', title: 'Secondary', variant: 'secondary' },
  { value: 'outline', title: 'Outline', variant: 'outline' },
] as const
export const buttonStyle = (v: unknown) => BUTTON_STYLES.find((s) => s.value === v) ?? BUTTON_STYLES[0]

export const DIVIDER_STYLES = [
  { value: 'line', title: 'Line' },
  { value: 'dots', title: 'Dots' },
  { value: 'space', title: 'Space' },
] as const

export interface Heading { key: string; level: number; text: string }

/** The headings (h1 to h4) of rich text, for a table of contents: what the SDK's headingsOf lists. */
export function headingsOf(blocks: unknown): Heading[] {
  const out: Heading[] = []
  for (const b of Array.isArray(blocks) ? blocks : []) {
    const m = typeof b?.style === 'string' ? /^h([1-4])$/.exec(b.style) : null
    if (b?._type !== 'block' || !m) continue
    const text = blockText(b).trim()
    if (text) out.push({ key: String(b._key ?? ''), level: Number(m[1]), text })
  }
  return out
}
