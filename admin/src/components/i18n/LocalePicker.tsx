// The one way the Studio shows and picks a language: the code in small capitals, then the name ("EN English"), and
// one compact picker for screens that show one language at a time (the editor, the page tree).
import type { ReactNode } from 'react'
import { Languages, Lock } from 'lucide-react'
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select'
import { useProject } from '@/lib/project'
import { cn } from '@/lib/utils'

type LocaleLike = { id: string; title?: string | null }

/** A language in a list, a select or a menu: its code, then its name; `isDefault` adds a quiet "default". */
export function LocaleLabel({ locale, isDefault }: { locale: LocaleLike; isDefault?: boolean }) {
  return (
    <>
      <span className="w-7 shrink-0 font-mono text-xs font-semibold uppercase">{locale.id}</span>
      <span className="min-w-0 truncate">{locale.title || locale.id}</span>
      {isDefault && <span className="text-xs text-muted-foreground">default</span>}
    </>
  )
}

/** The status of a language in a picker: a status dot (its tone class) and the words a screen reader says. */
export interface LocaleState { dot: string; label: string }

/**
 * The language switcher of a screen that shows one language at a time: the language icon and the code, the menu
 * lists the project's languages. `state` gives each language a status dot (the editor: complete, missing
 * translations, errors); `label` names the control for assistive technology.
 */
export function LocalePicker({ value, onChange, label, title, state, readOnly, testId, className }: {
  value: string; onChange: (id: string) => void; label: string; title?: string
  state?: (id: string) => LocaleState; /** TES-583: languages the person may only read */ readOnly?: (id: string) => boolean; testId?: string; className?: string
}) {
  const p = useProject()
  const dot = (id: string): ReactNode => {
    const s = state?.(id)
    return s ? <span className={cn('size-1.5 shrink-0 rounded-full', s.dot)} /> : null
  }
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger size="sm" className={cn('h-8 w-auto gap-1.5 px-2 font-medium', className)} aria-label={label} title={title} data-testid={testId}>
        <Languages className="size-4" aria-hidden />
        <span className="font-mono text-xs font-semibold uppercase">{value}</span>
        {readOnly?.(value) && <Lock className="size-3 text-muted-foreground" aria-hidden />}
        {dot(value)}
      </SelectTrigger>
      <SelectContent position="popper" align="end">
        {p.locales.map((l) => {
          const s = state?.(l.id)
          return (
            <SelectItem key={l.id} value={l.id} aria-label={s || readOnly?.(l.id) ? [l.title ?? l.id, s?.label, readOnly?.(l.id) && 'read-only'].filter(Boolean).join(', ') : undefined}>
              {dot(l.id)}
              <LocaleLabel locale={l} isDefault={l.id === p.defaultLocale} />
              {readOnly?.(l.id) && <><Lock className="size-3 text-muted-foreground" aria-hidden /><span className="sr-only">read-only</span></>}
            </SelectItem>
          )
        })}
      </SelectContent>
    </Select>
  )
}
