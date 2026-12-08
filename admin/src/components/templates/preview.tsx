// TES-482 (N1): how a template looks before it is used: its icon, title, description, the properties it sets (with
// placeholders as plain words: "Today + 7 days", "You", "The parent page"), the start of its body and its child pages.
import { CalendarDays, Clock, CornerDownRight, FileText, LayoutTemplate, User } from 'lucide-react'
import type { TemplateSummary } from '@/lib/templates'
import { cn } from '@/lib/utils'

/** A placeholder as plain words, or null for an ordinary value. */
export function placeholderLabel(v: string): { label: string; Icon: typeof User } | null {
  if (v === '@me') return { label: 'You', Icon: User }
  if (v === '@now') return { label: 'Now', Icon: Clock }
  if (v === '$parent') return { label: 'Parent page', Icon: CornerDownRight }
  const m = /^@today(?:([+-])(\d{1,4})d)?$/.exec(v)
  if (m) return { label: m[1] ? `Today ${m[1] === '+' ? '+' : '−'} ${m[2]} day${m[2] === '1' ? '' : 's'}` : 'Today', Icon: CalendarDays }
  return null
}

/** A template's icon: its page emoji, else the template mark. */
export function TemplateIcon({ t, className }: { t: Pick<TemplateSummary, 'icon'>; className?: string }) {
  return t.icon
    ? <span className={cn('flex size-5 shrink-0 items-center justify-center text-[15px] leading-none', className)} aria-hidden>{t.icon}</span>
    : <LayoutTemplate className={cn('size-4 shrink-0 text-muted-foreground', className)} aria-hidden />
}

function Value({ value, list }: { value: string; list?: boolean }) {
  const parts = list ? value.split(', ') : [value]
  return (
    <span className="flex min-w-0 flex-wrap gap-1">
      {parts.map((v, i) => {
        const ph = placeholderLabel(v)
        return ph
          ? <span key={i} className="inline-flex h-5 items-center gap-1 rounded-md bg-primary/10 px-1.5 text-xs font-medium text-primary" data-testid="template-placeholder"><ph.Icon className="size-3" aria-hidden />{ph.label}</span>
          : <span key={i} className={list ? 'truncate' : 'line-clamp-2 break-words'}>{v}</span>
      })}
    </span>
  )
}

/** The preview of one template (the New menu's side panel and the Templates dialog). */
export function TemplatePreview({ t, compact }: { t: TemplateSummary; compact?: boolean }) {
  const pv = t.preview
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="template-preview">
      <div className="flex items-start gap-2.5">
        <TemplateIcon t={t} className={compact ? 'mt-0.5' : 'mt-0.5 size-7 text-2xl'} />
        <div className="min-w-0 flex-1">
          <p className={cn('font-semibold tracking-tight break-words', compact ? 'text-sm' : 'text-lg')}>{t.title}</p>
          {t.description && <p className="mt-0.5 text-sm text-muted-foreground">{t.description}</p>}
        </div>
      </div>
      {pv.properties.length > 0 && (
        <dl className="grid grid-cols-[minmax(5rem,auto)_1fr] gap-x-3 gap-y-1.5 text-sm">
          {pv.properties.map((x) => (
            <div key={x.name} className="contents">
              <dt className="truncate text-muted-foreground">{x.title}</dt>
              <dd className="min-w-0"><Value value={x.value} list={x.list} /></dd>
            </div>
          ))}
        </dl>
      )}
      {pv.text
        ? <p className={cn('rounded-md border bg-muted/30 px-3 py-2 text-sm leading-relaxed text-muted-foreground', compact && 'line-clamp-4')}>{pv.text}</p>
        : !pv.properties.length && !pv.children.length && <p className="text-sm text-muted-foreground italic">An empty page.</p>}
      {pv.children.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">{t.pages - 1} child page{t.pages === 2 ? '' : 's'} come along</p>
          <ul className="space-y-0.5 text-sm">
            {pv.children.map((c, i) => <li key={i} className="flex items-center gap-1.5 truncate"><FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />{c}</li>)}
            {t.pages - 1 > pv.children.length && <li className="text-xs text-muted-foreground">and {t.pages - 1 - pv.children.length} more</li>}
          </ul>
        </div>
      )}
    </div>
  )
}
