// TES-692: the named steps of a connection check or a test email (src/email/check.ts): one row per step with its status,
// title and message, and for a step that failed or warns the next step. Shared by Server admin › Email, Organization
// settings › Email and a project's Settings › Email, with the verdict words that agree with the steps. The raw
// conversation with the mail service stays under "Technical details", with a Copy button.
import { AlertTriangle, CheckCircle2, CircleMinus, CircleX } from 'lucide-react'
import type { CheckStep } from '@/lib/email'
import { CopyButton } from '@/components/app/common'
import { cn } from '@/lib/utils'

const STATUS: Record<CheckStep['status'], { icon: typeof CheckCircle2; className: string; label: string }> = {
  ok: { icon: CheckCircle2, className: 'text-emerald-600', label: 'Passed' },
  warn: { icon: AlertTriangle, className: 'text-amber-600', label: 'Warning' },
  fail: { icon: CircleX, className: 'text-destructive', label: 'Failed' },
  skipped: { icon: CircleMinus, className: 'text-muted-foreground', label: 'Not checked' },
}

export type Verdict = 'ok' | 'warn' | 'fail'
/** Fail when a step failed, warn when one warns, else ok (skipped steps do not count). */
export const verdictOf = (steps: CheckStep[] = []): Verdict => (steps.some((s) => s.status === 'fail') ? 'fail' : steps.some((s) => s.status === 'warn') ? 'warn' : 'ok')

/** The verdict of a connection check in words: what works, what is limited, or where it stopped. */
export function checkTitle(steps: CheckStep[] = []): string {
  const failed = steps.find((s) => s.status === 'fail')
  if (failed) return `The check stopped at ${failed.title.toLowerCase()}`
  const warns = steps.filter((s) => s.status === 'warn').map((s) => `the ${s.title.toLowerCase()}`)
  return warns.length ? `The connection works; check ${warns.join(' and ')}` : 'The connection works'
}

export function CheckSteps({ steps, prefix, className }: { steps: CheckStep[]; prefix: string; className?: string }) {
  if (!steps.length) return null
  return (
    <ol className={cn('mt-1 space-y-2 text-foreground', className)} aria-label="Steps" data-testid={`${prefix}-email-steps`}>
      {steps.map((s) => {
        const st = STATUS[s.status]
        const Icon = st.icon
        return (
          <li key={s.id} className="flex min-w-0 gap-2" data-step={s.id} data-status={s.status}>
            <Icon className={cn('mt-0.5 size-4 shrink-0', st.className)} aria-hidden />
            <div className="min-w-0 text-sm">
              <p className="break-words">
                <span className="sr-only">{st.label}: </span>
                <span className="font-medium">{s.title}</span>{' '}
                <span className={cn(s.status === 'skipped' ? 'text-muted-foreground' : s.status === 'fail' ? 'text-destructive' : '')}>{s.message}</span>
              </p>
              {s.hint && (s.status === 'fail' || s.status === 'warn') && <p className="mt-0.5 text-xs break-words text-muted-foreground">{s.hint}</p>}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

/** The raw conversation (SMTP lines, or the API request and answer), folded away, with a Copy button. */
export function Transcript({ lines, prefix }: { lines: string[]; prefix: string }) {
  if (!lines.length) return null
  return (
    <details className="mt-2 text-xs">
      <summary className="cursor-pointer text-muted-foreground select-none">Technical details ({lines.length} {lines.length === 1 ? 'line' : 'lines'} of the conversation with the mail service)</summary>
      <div className="mt-2 space-y-1.5">
        <div className="flex justify-end"><CopyButton text={lines.join('\n')} label="Copy" size="xs" variant="ghost" /></div>
        <pre className="max-h-64 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-foreground" data-testid={`${prefix}-email-transcript`}>{lines.join('\n')}</pre>
      </div>
    </details>
  )
}
