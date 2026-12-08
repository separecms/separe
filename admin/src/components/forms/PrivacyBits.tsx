// WS-I: small building blocks: submission status pill + picker, Submissions nav count (the private lock: components/app/Private.tsx).
import { Link } from 'react-router'
import { Inbox } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useOptionalProject } from '@/lib/project'
import { isFormType, label, statusTone, type FormStatus } from '@/lib/forms'
import type { TypeDef } from '@/lib/types'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'

export function StatusPill({ status, statuses, locale, className }: { status?: string; statuses: FormStatus[]; locale: string; className?: string }) {
  const s = statuses.find((x) => x.value === status) ?? statuses[0]
  const tone = statusTone(s?.color)
  return (
    <span className={cn('inline-flex h-5 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[11px] font-medium', tone.badge, className)}>
      <span className={cn('size-1.5 rounded-full', tone.dot)} />{label(s?.title, locale, s?.value ?? status ?? '')}
    </span>
  )
}

/** Radio-style status switcher (arrow keys move, Space/Enter selects). */
export function StatusPicker({ value, statuses, locale, onChange, disabled, size = 'sm' }: { value?: string; statuses: FormStatus[]; locale: string; onChange: (v: string) => void; disabled?: boolean; size?: 'sm' | 'default' }) {
  return (
    <ToggleGroup type="single" variant="outline" size={size} value={value ?? statuses[0]?.value} disabled={disabled}
      onValueChange={(v) => { if (v && v !== value) onChange(v) }} aria-label="Submission status" className="flex-wrap">
      {statuses.map((s) => (
        <ToggleGroupItem key={s.value} value={s.value} aria-label={label(s.title, locale, s.value)} className="gap-1.5 px-2.5 text-xs">
          <span className={cn('size-1.5 rounded-full', statusTone(s.color).dot)} />{label(s.title, locale, s.value)}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

/**
 * In the desk, form types are navigated through the structure (WS-J "Submissions" group). The Submissions screen adds what a
 * plain list cannot: bulk status changes, export, attachments and the form settings snippets.
 */
export function SubmissionsShortcut({ typeDef }: { typeDef?: TypeDef | null }) {
  const p = useOptionalProject()
  if (!p || !isFormType(typeDef) || !p.moduleOn('forms')) return null // 0.54: no Submissions screen while the forms module is off
  return (
    <Tooltip>
      <TooltipTrigger asChild><Button variant="ghost" size="icon-sm" asChild aria-label="Open in Submissions"><Link to={p.to('submissions', typeDef!.name)}><Inbox /></Link></Button></TooltipTrigger>
      <TooltipContent>Submissions: bulk actions, export, form settings</TooltipContent>
    </Tooltip>
  )
}

/**
 * 0.12.1: a form type's list in the desk shows the same submissions as the Submissions screen. One line says so and links there,
 * so the desk group and the Submissions screen read as one place.
 */
export function SubmissionsNote({ typeDef }: { typeDef?: TypeDef | null }) {
  const p = useOptionalProject()
  if (!p || !isFormType(typeDef)) return null
  if (!p.moduleOn('forms')) { // 0.54
    return (
      <p className="flex shrink-0 items-start gap-1.5 border-b bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground" data-testid="desk-submissions-note" data-module-off="forms">
        <Inbox className="mt-px size-3.5 shrink-0" aria-hidden />
        <span>Submissions from your website's forms. Forms and submissions is off, so the website's form accepts no new ones and the Submissions screen is hidden; the submissions stay readable here.</span>
      </p>
    )
  }
  return (
    <p className="flex shrink-0 items-start gap-1.5 border-b bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground" data-testid="desk-submissions-note">
      <Inbox className="mt-px size-3.5 shrink-0" aria-hidden />
      <span>Submissions from your website's forms. Work through them in the <Link className="font-medium text-foreground underline underline-offset-2" to={p.to('submissions', typeDef!.name)}>Submissions</Link>.</span>
    </p>
  )
}
