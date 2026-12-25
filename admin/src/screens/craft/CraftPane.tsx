// TES-1000: the right side of Craft: the plan of the conversation (the AI keeps it up to date) and every change it made or
// proposes, with its state. A click on a change goes to its card in the chat; the arrow opens the thing itself.
import { Link } from 'react-router'
import { ArrowUpRight, Ban, Check, Circle, CircleAlert, CircleCheck, CircleDashed, CircleDot, Undo2, type LucideIcon } from 'lucide-react'
import { PanelToggle } from '@/components/app/PanelToggle'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cardAnchor, planProgress, type ChangeState, type CraftChange, type CraftPlan, type PlanStepStatus } from '@/lib/craft'
import { cn } from '@/lib/utils'

const STEP: Record<PlanStepStatus, { icon: LucideIcon; word: string; tone: string }> = {
  todo: { icon: Circle, word: 'To do', tone: 'text-muted-foreground/60' },
  doing: { icon: CircleDot, word: 'In progress', tone: 'text-brand' },
  done: { icon: CircleCheck, word: 'Done', tone: 'text-emerald-600 dark:text-emerald-400' },
  blocked: { icon: CircleAlert, word: 'Blocked', tone: 'text-amber-600 dark:text-amber-400' },
}
const STATE: Record<ChangeState, { icon: LucideIcon; word: string; tone: string }> = {
  waiting: { icon: CircleDashed, word: 'Waits for you', tone: 'text-brand' },
  applied: { icon: Check, word: 'Applied', tone: 'text-emerald-600 dark:text-emerald-400' },
  undone: { icon: Undo2, word: 'Undone', tone: 'text-muted-foreground' },
  failed: { icon: CircleAlert, word: 'Failed', tone: 'text-destructive' },
  discarded: { icon: Ban, word: 'Not applied', tone: 'text-muted-foreground' },
  expired: { icon: Ban, word: 'Expired', tone: 'text-muted-foreground' },
}

/** To a change's card in the chat: in view, focused, and marked for a moment. */
function goToCard(id: string) {
  const el = document.getElementById(cardAnchor(id))
  if (!el) return
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  el.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' })
  el.focus({ preventScroll: true })
  el.animate([{ outline: '2px solid var(--ring)', outlineOffset: '2px' }, { outline: '2px solid transparent', outlineOffset: '2px' }], { duration: 1600, easing: 'ease-in' })
}

const Heading = ({ children, aside }: { children: string; aside?: string }) => (
  <div className="flex items-baseline gap-2 px-4 pb-2">
    <h2 className="text-sm font-semibold">{children}</h2>
    {aside && <span className="ml-auto text-xs text-muted-foreground tabular-nums">{aside}</span>}
  </div>
)

function Plan({ plan }: { plan: CraftPlan }) {
  const { done, total } = planProgress(plan)
  return (
    <section aria-label="Plan" data-testid="craft-plan">
      <Heading aside={`${done} of ${total} done`}>Plan</Heading>
      <div className="px-4">
        <p className="text-sm text-muted-foreground">{plan.title}</p>
        <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Plan" aria-valuenow={done} aria-valuemin={0} aria-valuemax={total}>
          <div className="h-full rounded-full bg-brand transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
        </div>
        <ol className="mt-3 space-y-2.5">
          {plan.steps.map((s) => {
            const { icon: Icon, word, tone } = STEP[s.status] ?? STEP.todo
            return (
              <li key={s.id} className="flex items-start gap-2 text-sm" data-testid="craft-plan-step" data-status={s.status} aria-current={s.status === 'doing' ? 'step' : undefined}>
                <Icon className={cn('mt-0.5 size-4 shrink-0', tone)} aria-hidden />
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <span className={cn(s.status === 'done' && 'text-muted-foreground', s.status === 'doing' && 'font-medium')}>{s.title}</span><span className="sr-only"> ({word})</span>
                  {s.note && <span className="block text-xs text-muted-foreground">{s.note}</span>}
                </span>
              </li>
            )
          })}
        </ol>
      </div>
    </section>
  )
}

function ChangeRow({ change: c, href }: { change: CraftChange; href: string | null }) {
  const { icon: Icon, word, tone } = STATE[c.state]
  return (
    <li className="group relative flex items-center rounded-md hover:bg-muted" data-testid="craft-change" data-state={c.state}>
      <button type="button" onClick={() => goToCard(c.id)} title={`Show “${c.title}” in the chat`} className="flex min-w-0 flex-1 items-start gap-2 rounded-md px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
        <Icon className={cn('mt-0.5 size-4 shrink-0', tone)} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm">{c.title}</span>
          <span className="block truncate text-xs text-muted-foreground">{word} · {c.kind}</span>
        </span>
      </button>
      {href && (
        <Tooltip><TooltipTrigger asChild>
          <Button asChild variant="ghost" size="icon-sm" className="mr-1 text-muted-foreground"><Link to={href} aria-label={`Open “${c.title}”`} data-testid="craft-change-open"><ArrowUpRight /></Link></Button>
        </TooltipTrigger><TooltipContent>Open</TooltipContent></Tooltip>
      )}
    </li>
  )
}

export function CraftPane({ plan, changes, hrefOf, onClose }: { plan: CraftPlan | null; changes: CraftChange[]; /** Where a change's thing opens; null: nowhere from here. */ hrefOf: (c: CraftChange) => string | null; onClose: () => void }) {
  const waiting = changes.filter((c) => c.state === 'waiting'), rest = changes.filter((c) => c.state !== 'waiting').reverse()
  const list = (items: CraftChange[]) => <ul className="space-y-px px-2">{items.map((c) => <ChangeRow key={c.id} change={c} href={hrefOf(c)} />)}</ul>
  return (
    <aside className="flex h-full min-w-0 flex-col bg-muted/20" aria-label="Plan and changes" data-testid="craft-pane">
      <div className="flex h-12 shrink-0 items-center justify-end px-2"><PanelToggle open side="right" label="Hide the plan and changes" onClick={onClose} data-testid="craft-pane-close" /></div>
      <div className="min-h-0 flex-1 space-y-7 overflow-y-auto pb-6">
        {plan && plan.steps.length > 0 && <Plan plan={plan} />}
        {changes.length > 0 && (
          <section aria-label="Changes" data-testid="craft-changes">
            <Heading aside={waiting.length ? `${waiting.length} ${waiting.length === 1 ? 'waits' : 'wait'} for you` : undefined}>Changes</Heading>
            <div className="space-y-px">{waiting.length > 0 && list(waiting)}{rest.length > 0 && list(rest)}</div>
          </section>
        )}
      </div>
    </aside>
  )
}
