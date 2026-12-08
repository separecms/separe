// L2 (TES-181): message = a callout for editors (no value). `description` is Markdown (paragraphs, lists, **bold**,
// *italic*, `code`, [links](https://…)); tone info / warning / success. A tiny renderer keeps it out of the
// Markdown chunk used by Help.
import { Fragment, type ReactNode } from 'react'
import { CircleCheck, Info, TriangleAlert } from 'lucide-react'
import { opt } from '@/lib/fieldtypes'
import { cn } from '@/lib/utils'
import { safeHref } from '@/lib/urls'
import type { WidgetProps } from './context'

export const TONES = {
  info: { icon: Info, box: 'border-sky-500/30 bg-sky-500/[0.06] text-sky-950 dark:text-sky-100', icon_: 'text-sky-600 dark:text-sky-400' },
  warning: { icon: TriangleAlert, box: 'border-amber-500/40 bg-amber-500/[0.07] text-amber-950 dark:text-amber-100', icon_: 'text-amber-600 dark:text-amber-400' },
  success: { icon: CircleCheck, box: 'border-emerald-500/30 bg-emerald-500/[0.06] text-emerald-950 dark:text-emerald-100', icon_: 'text-emerald-600 dark:text-emerald-400' },
} as const

/** Inline Markdown: **bold**, *italic* / _italic_, `code`, [text](url). */
export function inlineMd(text: string): ReactNode[] {
  const out: ReactNode[] = []
  const re = /(\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*([^*]+)\*|_([^_]+)_)/g
  let last = 0
  let m: RegExpExecArray | null
  let k = 0
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    if (m[2]) out.push(<strong key={k++} className="font-semibold">{m[2]}</strong>)
    else if (m[3]) out.push(<code key={k++} className="rounded bg-foreground/10 px-1 py-px font-mono text-[0.85em]">{m[3]}</code>)
    else if (m[4]) out.push(safeHref(m[5]) ? <a key={k++} href={safeHref(m[5])} target={m[5].startsWith('http') ? '_blank' : undefined} rel="noreferrer" className="font-medium underline underline-offset-2">{m[4]}</a> : m[4])
    else out.push(<em key={k++}>{m[6] ?? m[7]}</em>)
    last = m.index + m[0].length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}
/** Block Markdown: paragraphs (blank-line separated) and `-` / `1.` lists. */
export function MiniMarkdown({ text, className }: { text: string; className?: string }) {
  const blocks = text.trim().split(/\n{2,}/)
  return (
    <div className={cn('space-y-2 text-sm leading-relaxed', className)}>
      {blocks.map((b, i) => {
        const lines = b.split('\n')
        if (lines.every((l) => /^\s*[-*]\s+/.test(l))) return <ul key={i} className="list-disc space-y-0.5 pl-5">{lines.map((l, j) => <li key={j}>{inlineMd(l.replace(/^\s*[-*]\s+/, ''))}</li>)}</ul>
        if (lines.every((l) => /^\s*\d+\.\s+/.test(l))) return <ol key={i} className="list-decimal space-y-0.5 pl-5">{lines.map((l, j) => <li key={j}>{inlineMd(l.replace(/^\s*\d+\.\s+/, ''))}</li>)}</ol>
        return <p key={i}>{lines.map((l, j) => <Fragment key={j}>{j > 0 && <br />}{inlineMd(l)}</Fragment>)}</p>
      })}
    </div>
  )
}

export function MessageInput({ field }: WidgetProps) {
  const tone = TONES[(opt<string>(field, 'tone') ?? 'info') as keyof typeof TONES] ?? TONES.info
  const Icon = tone.icon
  const body = String(field.description ?? opt(field, 'message') ?? '')
  return (
    <div role="note" aria-label={field.title ?? 'Note'} className={cn('flex gap-3 rounded-lg border px-4 py-3', tone.box)}>
      <Icon className={cn('mt-0.5 size-4 shrink-0', tone.icon_)} aria-hidden />
      <div className="min-w-0 space-y-1">
        {field.title && <p className="text-sm font-semibold">{field.title}</p>}
        {body && <MiniMarkdown text={body} className="text-[13px] opacity-90" />}
      </div>
    </div>
  )
}
