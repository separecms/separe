// 0.54 (TES-443): one property row of the page editor: the type icon and name on the left, the compact value on the
// right (a narrower name column below 30rem of block width, stacked below 20rem), validation issues under the value. `data-path` makes it a jump target
// for the issues popover.
import type { ReactNode } from 'react'
import { AlertCircle, CircleAlert, type LucideIcon } from 'lucide-react'
import type { ValidationIssue } from '@/lib/types'
import { cn } from '@/lib/utils'
import { IssueList } from '../Field'

export function PropertyRow({ path, icon: Icon, name, nameFor, required, issues = [], children, menu, testId }: {
  path: string
  icon: LucideIcon
  /** The visible name (or a rename input). */
  name: ReactNode
  /** The input the name labels (schema properties); per-document properties put a menu button there instead. */
  nameFor?: string
  required?: boolean
  issues?: ValidationIssue[]
  children: ReactNode
  /** Replaces the label with a menu trigger (per-document properties); gets the label's content. */
  menu?: (head: ReactNode) => ReactNode
  testId?: string
}) {
  const error = issues.some((i) => i.level === 'error')
  const warning = !error && issues.length > 0
  const head = (
    <>
      <Icon className={cn('size-4 shrink-0', error ? 'text-destructive' : 'text-muted-foreground/80')} aria-hidden />
      <span className="min-w-0 truncate" title={typeof name === 'string' ? name : undefined}>{name}</span>
      {required && <span className="text-xs text-destructive" aria-label="required">*</span>}
      {error && <AlertCircle className="ml-auto size-3.5 shrink-0 text-destructive" aria-label="Has errors" />}
      {warning && <CircleAlert className="ml-auto size-3.5 shrink-0 text-amber-500" aria-label="Has warnings" />}
    </>
  )
  return (
    <div data-path={path} data-testid={testId} className="group/row grid scroll-mt-24 grid-cols-1 items-start gap-x-1 @min-[20rem]/props:grid-cols-[minmax(0,8rem)_minmax(0,1fr)] @min-[30rem]/props:grid-cols-[minmax(0,11rem)_minmax(0,1fr)]">
      {menu ? menu(head) : (
        <label htmlFor={nameFor} className={cn('flex h-8 min-w-0 items-center gap-2 rounded-md px-2 text-sm text-muted-foreground', error && 'text-destructive')}>{head}</label>
      )}
      <div className="min-w-0">
        {children}
        {issues.length > 0 && <IssueList issues={issues} className="px-2 pt-0.5 pb-1.5" />}
      </div>
    </div>
  )
}

/** The name cell of a per-document property as a menu trigger, looking like a schema property's label. */
export function rowHeadClass(error?: boolean) {
  return cn('flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none data-[state=open]:bg-accent', error && 'text-destructive')
}
