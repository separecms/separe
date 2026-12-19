// TES-281: the steps view: the automation as an indented outline (trigger, main flow, each branch nested under its
// if/switch/forEach/parallel; parallel branches are added and removed here too). TES-825: it is no longer a tab of its
// own; the builder shows it in place of the canvas below 768 px. ↑/↓ move between rows,
// Alt+↑/↓ reorder within a branch, Enter opens the step, Delete removes it; every row has a menu for the rest.
import { useProject } from '@/lib/project'
import { useRef, type KeyboardEvent } from 'react'
import { AlertCircle, ArrowDown, ArrowUp, Columns3, CopyPlus, CornerDownRight, Eye, EyeOff, MoreHorizontal, Plus, Trash2, TriangleAlert, X } from 'lucide-react'
import { summarizeTrigger, triggerCron, type Step } from '@/lib/automations'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { useBuilder } from './context'
import { addBranch, branchesOf, duplicateStep, hasBranchList, moveStep, moveToSequence, outline, placesOf, removeBranch, toggleDisabled, TRIGGER, type Tree } from './graph'
import { groupOf, stepIcon, triggerIcon } from './meta'
import { StepStatusIcon } from './RunViews'
import { ToneBadge } from '@/components/app/ToneBadge'

export function StepsView() {
  const b = useBuilder()
  const root = useRef<HTMLDivElement>(null)
  const tree = outline(b.def, b.metas)
  const rows = () => [...(root.current?.querySelectorAll<HTMLElement>('[data-outline-row]') ?? [])]
  const focusRow = (id: string) => requestAnimationFrame(() => rows().find((r) => r.dataset.outlineRow === id)?.focus())
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement
    const id = t.dataset?.outlineRow
    if (!id) return
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.altKey) {
      if (id === TRIGGER || !b.canWrite) return
      e.preventDefault()
      b.edit((d) => moveStep(d, id, e.key === 'ArrowUp' ? -1 : 1, b.metas))
      focusRow(id)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const all = rows()
      const i = all.indexOf(t)
      all[Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus()
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && id !== TRIGGER && b.canWrite) {
      e.preventDefault()
      b.removeStep(id)
    }
  }
  return (
    <div ref={root} className="mx-auto w-full max-w-3xl space-y-2 p-3 sm:p-4" onKeyDown={onKeyDown} data-testid="steps-view">
      <p className="sr-only">Arrow keys move between steps. Alt and an arrow key reorders. Enter opens a step, Delete removes it.</p>
      <TriggerRow />
      {tree.length ? <Seq items={tree} depth={0} /> : <p className="px-2 py-3 text-sm text-muted-foreground">No steps yet. The trigger starts the run, then the steps run from top to bottom.</p>}
      {b.canWrite && <Button variant="outline" size="sm" className="w-full border-dashed" onClick={() => b.addStep({ end: true })}><Plus />Add step</Button>}
    </div>
  )
}

const rowCls = 'flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-2 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50'

function TriggerRow() {
  const b = useBuilder()
  const t = b.def.trigger
  const Icon = triggerIcon(t.type)
  const issues = b.byNode.get(TRIGGER) ?? []
  const meta = b.triggerTypes.find((x) => x.type === t.type)
  const schema = useProject().schema // TES-820: type titles in the summary
  return (
    <div className={cn('flex items-center gap-1 rounded-xl border bg-card pr-1', b.selection.node === TRIGGER && 'border-primary ring-1 ring-primary/40')}>
      <button type="button" data-outline-row={TRIGGER} className={rowCls} onClick={() => b.select(TRIGGER)} aria-current={b.selection.node === TRIGGER || undefined}>
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><Icon className="size-4" /></span>
        <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">Trigger · {meta?.title ?? t.type}</span><span className="block truncate text-xs text-muted-foreground" title={triggerCron(t)}>{summarizeTrigger(t, undefined, schema)}</span></span>
        <IssueBadge issues={issues} />
      </button>
    </div>
  )
}

function IssueBadge({ issues }: { issues: { level: string }[] }) {
  if (!issues.length) return null
  const errors = issues.filter((i) => i.level === 'error').length
  return errors
    ? <Badge variant="outline" className="shrink-0 gap-1 border-destructive/40 text-destructive"><AlertCircle className="size-3" />{errors}<span className="sr-only"> problem{errors === 1 ? '' : 's'}</span></Badge>
    : <ToneBadge tone="warn" className="shrink-0 gap-1"><TriangleAlert className="size-3" />{issues.length}<span className="sr-only"> warning{issues.length === 1 ? '' : 's'}</span></ToneBadge>
}

function Seq({ items, depth }: { items: Tree[]; depth: number }) {
  return <ul className="space-y-1.5" role="list">{items.map((t, i) => <Row key={t.id} t={t} depth={depth} first={i === 0} last={i === items.length - 1} />)}</ul>
}

function Row({ t, depth, first, last }: { t: Tree; depth: number; first: boolean; last: boolean }) {
  const b = useBuilder()
  const step = b.def.steps.find((s) => s.id === t.id)!
  const meta = b.metas.get(step.type)
  const g = groupOf(meta?.group)
  const Icon = stepIcon(step.type, meta?.group)
  const issues = b.byNode.get(step.id) ?? []
  const status = b.testStatus.get(step.id)
  const selected = b.selection.node === step.id
  const list = hasBranchList(step, meta)
  return (
    <li className={cn(depth > 0 && 'ml-3 border-l pl-3 sm:ml-5 sm:pl-4')}>
      <div className={cn('flex items-center gap-1 rounded-xl border border-l-4 bg-card pr-1', g.ring, selected && 'border-primary ring-1 ring-primary/40', step.disabled && 'opacity-60')} data-step-row={step.id}>
        <button type="button" data-outline-row={step.id} data-step-type={step.type} className={rowCls} onClick={() => b.select(step.id)} aria-current={selected || undefined}
          aria-label={`${step.title || meta?.title || step.type}, ${step.id}${step.disabled ? ', disabled' : ''}${issues.length ? `, ${issues.length} problems` : ''}`}>
          <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg', g.cls)}><Icon className="size-4" /></span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{step.title || meta?.title || step.type}</span>
            <span className="block truncate font-mono text-[11px] text-muted-foreground">{step.id} · {step.type}{typeof step.next === 'string' ? ` → ${step.next}` : step.next === null ? ' · ends branch' : ''}</span>
            {issues[0] && <span className={cn('block truncate text-[11px]', issues.some((i) => i.level === 'error') ? 'text-destructive' : 'text-amber-700 dark:text-amber-400')} data-testid="node-issue">{issues[0].message}</span>}
          </span>
          {status && <StepStatusIcon status={status} />}
          <IssueBadge issues={issues} />
        </button>
        {b.canWrite && <RowMenu step={step} first={first} last={last} />}
      </div>
      {t.branches.map((br, i) => (
        <div key={br.key} className="mt-1.5 ml-3 sm:ml-5" data-branch={`${step.id}:${br.key}`}>
          <div className="flex items-center gap-2 py-1 pl-1 text-xs font-medium text-muted-foreground">
            {list ? <Columns3 className="size-3.5" /> : <CornerDownRight className="size-3.5" />}<span className="font-mono">{br.label}</span>
            {b.canWrite && <Button size="xs" variant="ghost" className="ml-auto h-6 text-xs" onClick={() => b.addStep({ branch: { parent: step.id, key: br.key } })} aria-label={`Add step to ${br.label} of ${step.id}`}><Plus />Add</Button>}
            {b.canWrite && list && t.branches.length > 1 && (
              <Button size="icon-xs" variant="ghost" className="h-6 w-6" onClick={() => b.edit((d) => removeBranch(d, step.id, i))} aria-label={`Remove ${br.label} of ${step.id}`} title={br.items.length ? 'Remove the branch; its steps move to the main flow' : 'Remove the branch'}><X /></Button>
            )}
          </div>
          {br.items.length ? <Seq items={br.items} depth={1} /> : <p className="ml-3 border-l py-1.5 pl-3 text-xs text-muted-foreground sm:ml-5 sm:pl-4">Empty</p>}
        </div>
      ))}
      {list && b.canWrite && (
        <div className="mt-1 ml-3 sm:ml-5">
          <Button size="xs" variant="ghost" className="h-6 text-xs text-muted-foreground" onClick={() => b.edit((d) => addBranch(d, step.id))} data-testid={`add-branch-${step.id}`}><Plus />Add branch</Button>
        </div>
      )}
    </li>
  )
}

/** A step's menu: move (up, down, to a branch), add after, duplicate, disable, delete. Also on the canvas's node toolbar. */
export function RowMenu({ step, first, last }: { step: Step; first: boolean; last: boolean }) {
  const b = useBuilder()
  const places = placesOf(b.def, b.metas)
  const here = places.get(step.id)
  const targets: { label: string; parent: string | null; key: string | null }[] = [{ label: 'Main flow', parent: null, key: null }]
  for (const s of b.def.steps) if (s.id !== step.id) for (const br of branchesOf(s, b.metas.get(s.type))) targets.push({ label: `${s.title || s.id} → ${br.label}`, parent: s.id, key: br.key })
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${step.id}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuItem disabled={first} onSelect={() => b.edit((d) => moveStep(d, step.id, -1, b.metas))}><ArrowUp />Move up<span className="ml-auto text-xs text-muted-foreground">Alt ↑</span></DropdownMenuItem>
        <DropdownMenuItem disabled={last} onSelect={() => b.edit((d) => moveStep(d, step.id, 1, b.metas))}><ArrowDown />Move down<span className="ml-auto text-xs text-muted-foreground">Alt ↓</span></DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger><CornerDownRight />Move to branch</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-h-72 w-64 overflow-y-auto">
            <DropdownMenuLabel className="text-xs text-muted-foreground">Append to</DropdownMenuLabel>
            {targets.map((t) => (
              <DropdownMenuItem key={`${t.parent}:${t.key}`} disabled={here?.parent === t.parent && here?.key === t.key} onSelect={() => b.edit((d) => moveToSequence(d, step.id, { parent: t.parent, key: t.key }, b.metas))}>
                <span className="truncate">{t.label}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => b.addStep({ after: step.id })}><Plus />Add step after</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => { const r = duplicateStep(b.def, step.id, b.metas); b.edit(() => r.def); b.select(r.id) }}><CopyPlus />Duplicate</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => b.edit((d) => toggleDisabled(d, step.id))}>{step.disabled ? <><Eye />Enable</> : <><EyeOff />Disable</>}</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => b.removeStep(step.id)}><Trash2 />Delete<span className="ml-auto text-xs">Del</span></DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
