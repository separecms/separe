// feat/org-roles: pieces the role screens share. Role selects with their source (built-in, the project's own roles,
// the organization's roles), the permission checklist of a custom role, the preview of a bulk role change (an
// AlertDialog: who gets what, and what blocks it), the multi-address field of bulk invitations with its preview, and
// the dialog that edits a custom role in a project or an organization.
import type { ReactNode } from 'react'
import { AlertTriangle, ArrowRight, Building2, Check, CheckCircle2, CircleSlash, FolderKanban, Loader2, MailCheck, MailPlus, MailWarning, Minus, MoreHorizontal, Pencil, Trash2, UserCheck, UserMinus, UserPlus } from 'lucide-react'
import { PERMISSION_INFO, MAX_BULK_INVITES, parseEmailList, type CustomRole, type InviteLine, type MemberChange, type MemberPlan, type RoleSource } from '@/lib/identity'
import { describeError } from '@/lib/api'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Textarea } from '@/components/ui/textarea'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { SelectGroup, SelectItem, SelectLabel, SelectSeparator } from '@/components/ui/select'
import { ConfirmDialog } from '@/components/app/confirm'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { ErrorState } from '@/components/app/StateScreen' // TES-808
import { CodeBlock } from '@/components/app/common'
import type { Column } from '@/components/app/data-table'
import { ScopeChips } from './badges'

export const roleTitle = (r: string) => r.charAt(0).toUpperCase() + r.slice(1)

/** "Organization" or "Project" next to a custom role. */
export function RoleSourceBadge({ source, className }: { source: RoleSource | 'builtin' | null | undefined; className?: string }) {
  if (!source || source === 'builtin') return null
  const org = source === 'organization'
  return (
    <Badge variant="outline" className={cn('h-5 gap-1 px-1.5 text-[10px] font-normal', org && 'border-sky-500/30 text-sky-700 dark:text-sky-400', className)}
      title={org ? 'Defined by the organization: the same in all its projects' : 'Defined by this project'}>
      {org ? <Building2 className="size-3" aria-hidden /> : <FolderKanban className="size-3" aria-hidden />}{org ? 'Organization' : 'Project'}
    </Badge>
  )
}

/** TES-824: one cell of the permission matrix: a check (amber with "scoped" when the role is limited to some types) or a dash. */
export function PermissionMark({ on, scoped }: { on: boolean; scoped?: boolean }) {
  if (!on) return <Minus className="mx-auto size-4 text-muted-foreground/40" aria-label="No" />
  return <span className="inline-flex items-center gap-1" aria-label={scoped ? 'Yes, limited' : 'Yes'}><Check className={cn('size-4', scoped ? 'text-amber-600' : 'text-emerald-600')} />{scoped && <span className="text-[10px] text-amber-700 dark:text-amber-400">scoped</span>}</span>
}

/**
 * TES-824: the one role row of the roles tables (a project's Roles, the organization's Roles): the name with its source
 * and use, the description, then the dataset and type scopes. `datasets` is left out where roles have none.
 */
export function RoleCell({ name, source, builtin, used, description, datasets, types, limit }: {
  name: string; source?: RoleSource | null; builtin?: boolean; used?: string; description?: string
  datasets?: string[] | null; types?: { read: string[] | null; write: string[] | null }
  /** TES-583: the write limit in words. */
  limit?: string
}) {
  if (builtin) return <div className="flex items-center gap-2 font-medium capitalize">{name}<Badge variant="outline" className="h-5 px-1.5 text-[10px] font-normal normal-case">built-in</Badge></div>
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5 font-medium [overflow-wrap:anywhere]">{name}<RoleSourceBadge source={source} />{used && <span className="text-xs font-normal text-muted-foreground">{used}</span>}</div>
      {description && <div className="line-clamp-2 max-w-xs text-xs text-muted-foreground [overflow-wrap:anywhere]" title={description}>{description}</div>}
      {types && (
        <div className="mt-1 flex flex-col gap-0.5">
          {datasets !== undefined && <ScopeChips label="Datasets" values={datasets} />}
          <ScopeChips label="Reads" values={types.read} empty="All types" none="No types" />
          <ScopeChips label="Writes" values={types.write} empty="All types" none="No types" />
          {limit && <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]" data-testid="role-limit">Changes: <span className="text-foreground">{limit}</span></span>}
        </div>
      )}
    </>
  )
}

/** Edit and Delete of a custom role: the last column of a roles table. */
export function RoleActions({ name, onEdit, onDelete }: { name: string; onEdit: () => void; onDelete: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${name}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onEdit}><Pencil />Edit</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={onDelete}><Trash2 />Delete</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The permissions a type scope limits: a role that writes only some types shows them as "scoped". */
const TYPE_SCOPED = ['content:write', 'content:publish']

/** TES-824: the permission columns of a roles table, one per permission; `mark` draws a cell (PermissionMark by default). */
export function permissionColumns<R extends { permissions: string[]; types?: { write: string[] | null }; writeScope?: unknown }>(opts: { only?: string[]; mark?: (r: R, perm: string) => ReactNode } = {}): Column<R>[] {
  const has = (r: R, id: string) => r.permissions.includes(id) || r.permissions.includes('admin')
  return PERMISSION_INFO.filter((x) => !opts.only || opts.only.includes(x.id)).map((x) => ({
    id: `perm:${x.id}`, header: <span title={x.desc}>{x.label}</span>, align: 'center' as const, className: 'align-top', headerClassName: 'text-xs',
    cell: (r: R) => <span data-perm={x.id}>{opts.mark?.(r, x.id) ?? <PermissionMark on={has(r, x.id)} scoped={(!!r.types?.write || !!r.writeScope) && TYPE_SCOPED.includes(x.id)} />}</span>,
  }))
}

/**
 * The items of a role Select: built-in roles, the project's own roles, the organization's roles. Values are a built-in
 * name or a custom role id (rol_…, orl_…). `current` keeps a value the lists do not hold (shown as it is).
 */
export function RoleOptionItems({ builtin, project = [], organization = [], current, titleCase = false }: { builtin: string[]; project?: CustomRole[]; organization?: CustomRole[]; current?: { value: string; label: string }
  /** Built-in names as words ("Editor"); otherwise the name itself, capitalized by CSS (its accessible name stays "editor"). */
  titleCase?: boolean }) {
  const known = builtin.includes(current?.value ?? '') || [...project, ...organization].some((r) => r.id === current?.value)
  return (
    <>
      {current && !known && <SelectItem value={current.value}>{current.label}</SelectItem>}
      <SelectGroup><SelectLabel>Built-in</SelectLabel>{builtin.map((r) => <SelectItem key={r} value={r} className={titleCase ? undefined : 'capitalize'}>{titleCase ? roleTitle(r) : r}</SelectItem>)}</SelectGroup>
      {project.length > 0 && <><SelectSeparator /><SelectGroup><SelectLabel>Project roles</SelectLabel>{project.map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}</SelectGroup></>}
      {organization.length > 0 && <><SelectSeparator /><SelectGroup><SelectLabel>Organization roles</SelectLabel>{organization.map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}</SelectGroup></>}
    </>
  )
}

/** The permissions a custom role may grant (never admin): one card per permission. Reading is always included. */
export function PermissionChecklist({ value, onChange, disabled, allowed }: { value: string[]; onChange: (v: string[]) => void; disabled?: boolean; allowed?: string[] }) {
  const items = PERMISSION_INFO.filter((x) => x.id !== 'admin' && (!allowed || allowed.includes(x.id)))
  return (
    <fieldset className="space-y-2" disabled={disabled}>
      <legend className="text-sm font-medium">Permissions</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {items.map((x) => (
          <label key={x.id} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-[[data-state=checked]]:border-foreground/30 has-[[data-state=checked]]:bg-muted/40">
            <Checkbox className="mt-0.5" checked={value.includes(x.id)} disabled={disabled || x.id === 'content:read'} data-perm={x.id}
              onCheckedChange={(c) => onChange(c === true ? [...new Set([...value, x.id])] : value.filter((y) => y !== x.id))} />
            <span className="space-y-0.5"><span className="block text-sm font-medium">{x.label}</span><span className="block text-xs text-muted-foreground">{x.desc}</span></span>
          </label>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">Reading is always included. Project administration stays with the built-in admin and owner roles.</p>
    </fieldset>
  )
}

// ---------------------------------------------------------------- the role editor

/** What the role editor edits in every scope; the scope adds its fields (datasets, document types) as children. */
export interface RoleDraftBase { name: string; description: string; permissions: string[] }

/**
 * The dialog that creates or edits a custom role, for a project (Settings › Roles) and for an organization
 * (Organization › Roles): name, description and permissions, then the scope's own fields (`children`), Cancel and Save.
 * `editing`: the name of the role being edited (else it is new). `idPrefix` keeps the field ids apart.
 */
export function RoleEditorDialog<D extends RoleDraftBase>({ open, onClose, editing, title, description, draft, onChange, allowed, idPrefix, placeholders, busy, onSubmit, testId, saveTestId, children }: {
  open: boolean; onClose: () => void; editing: string | null; title: string; description: ReactNode
  draft: D; onChange: (patch: Partial<D>) => void; allowed?: string[]; idPrefix: string
  placeholders: { name: string; description: string }; busy: boolean; onSubmit: () => void
  testId?: string; saveTestId?: string; children?: ReactNode
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg" data-testid={testId}>
        <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); onSubmit() }}>
          <DialogHeader><DialogTitle>{editing ? `Edit ${editing}` : title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
          <div className="grid gap-4">
            <div className="space-y-2"><Label htmlFor={`${idPrefix}-name`}>Name</Label><Input id={`${idPrefix}-name`} required autoFocus maxLength={64} value={draft.name} onChange={(e) => onChange({ name: e.target.value } as Partial<D>)} placeholder={placeholders.name} /></div>
            <div className="space-y-2"><Label htmlFor={`${idPrefix}-desc`}>Description <span className="font-normal text-muted-foreground">(optional)</span></Label><Textarea id={`${idPrefix}-desc`} rows={2} maxLength={500} value={draft.description} onChange={(e) => onChange({ description: e.target.value } as Partial<D>)} placeholder={placeholders.description} /></div>
          </div>
          <PermissionChecklist value={draft.permissions} onChange={(permissions) => onChange({ permissions } as Partial<D>)} allowed={allowed} />
          {children}
          <DialogFooter sticky><Button type="button" variant="outline" onClick={onClose}>Cancel</Button><Button disabled={busy || !draft.name.trim()} data-testid={saveTestId}>{busy && <Loader2 className="animate-spin" />}{editing ? 'Save role' : 'Create role'}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// ---------------------------------------------------------------- bulk role change preview

const ACTION: Record<MemberChange['action'], { label: string; icon: typeof UserPlus; className: string }> = {
  change: { label: 'Changes', icon: UserCheck, className: 'text-foreground' },
  add: { label: 'Joins', icon: UserPlus, className: 'text-emerald-700 dark:text-emerald-400' },
  remove: { label: 'Removed', icon: UserMinus, className: 'text-destructive' },
  unchanged: { label: 'No change', icon: Minus, className: 'text-muted-foreground' },
  skip: { label: 'Skipped', icon: CircleSlash, className: 'text-amber-700 dark:text-amber-400' },
}

/** One project's plan: each person with from → to, and the problems that block the project. */
export function MemberPlanView({ plan, showProject }: { plan: MemberPlan; showProject?: boolean }) {
  return (
    <section className="space-y-2" aria-label={showProject ? plan.project.name : 'Changes'} data-testid="member-plan" data-project={plan.project.id} data-ok={plan.ok ? 'true' : 'false'}>
      {showProject && (
        <h3 className="flex min-w-0 items-center gap-2 text-sm font-medium">
          {plan.ok ? <CheckCircle2 className="size-4 shrink-0 text-emerald-600" aria-label="Will apply" /> : <AlertTriangle className="size-4 shrink-0 text-destructive" aria-label="Blocked" />}
          <span className="min-w-0 truncate">{plan.project.name}</span>
          <span className="ml-auto shrink-0 text-xs font-normal text-muted-foreground">{plan.ok ? summary(plan) : 'Nothing changes here'}</span>
        </h3>
      )}
      {plan.problems.length > 0 && (
        <Alert variant="destructive" className="py-2">
          <AlertTriangle />
          <AlertTitle>{plan.problems.length === 1 ? 'This blocks the change' : `${plan.problems.length} problems block the change`}</AlertTitle>
          <AlertDescription><ul className="list-disc space-y-1 pl-4">{plan.problems.map((p, i) => <li key={i}>{p.message}{p.hint && <span className="block text-xs opacity-80">{p.hint}</span>}</li>)}</ul></AlertDescription>
        </Alert>
      )}
      {plan.changes.length > 0 && (
        <ul className="divide-y rounded-lg border text-sm">
          {plan.changes.map((c) => {
            const a = ACTION[c.action]
            return (
              <li key={c.userId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2" data-testid="member-change" data-email={c.email ?? ''} data-action={c.action}>
                <a.icon className={cn('size-4 shrink-0', a.className)} aria-hidden />
                <span className="min-w-0 flex-1"><span className="block truncate font-medium">{c.name || c.email || c.userId}</span>{c.name && c.email && <span className="block truncate text-xs text-muted-foreground">{c.email}</span>}</span>
                <span className="flex w-full min-w-0 items-center gap-1.5 pl-7 text-xs sm:w-auto sm:pl-0">
                  <span className="sr-only">{a.label}: </span>
                  <span className={cn('truncate', !c.from && 'text-muted-foreground')}>{c.from ? roleTitle(c.from) : 'Not a member'}</span>
                  <ArrowRight className="size-3 shrink-0 text-muted-foreground" aria-label="to" />
                  <span className={cn('truncate font-medium', a.className)}>{c.action === 'remove' ? 'Removed' : c.action === 'skip' ? 'Skipped (account not activated)' : roleTitle(c.to ?? '')}</span>
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
const summary = (p: MemberPlan) => {
  const n = p.counts
  const parts = [n.change && `${n.change} change`, n.add && `${n.add} join`, n.remove && `${n.remove} removed`, n.unchanged && `${n.unchanged} unchanged`, n.skip && `${n.skip} skipped`].filter(Boolean)
  return parts.join(' · ') || 'No changes'
}

/**
 * The preview of a bulk role change: a ConfirmDialog with the dry run's plans; Confirm applies them (one request). While
 * the dry run loads it shows skeletons, an error shows with Retry. Confirm stays off when nothing would change.
 */
export function BulkPreviewDialog({ open, onOpenChange, title, description, plans, loading, error, onRetry, confirmLabel, destructive, busy, onConfirm, children }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: string; description?: ReactNode
  plans: MemberPlan[] | null; loading: boolean; error: unknown; onRetry?: () => void
  confirmLabel: string; destructive?: boolean; busy: boolean; onConfirm: () => void; children?: ReactNode
}) {
  const many = (plans?.length ?? 0) > 1
  const applies = (plans ?? []).some((p) => p.ok && p.changes.some((c) => c.action === 'change' || c.action === 'add' || c.action === 'remove'))
  const blocked = (plans ?? []).filter((p) => !p.ok).length
  const err = error ? describeError(error) : null
  return (
    <ConfirmDialog open={open} onOpenChange={onOpenChange} className="max-h-[90svh] overflow-y-auto sm:max-w-xl" testId="bulk-preview" title={title} description={description ?? 'Check who gets what. Nothing has changed yet.'}
      confirmLabel={confirmLabel} destructive={destructive} confirmTestId="bulk-confirm" busy={busy} disabled={loading || !!err || !applies || (!many && blocked > 0)} onConfirm={onConfirm}>
      {children}
      {err ? (
        <ErrorState size="compact" error={error} onRetry={onRetry} />
      ) : loading || !plans ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading the preview"><Skeleton className="h-9 rounded-lg" /><Skeleton className="h-9 rounded-lg" /><Skeleton className="h-9 rounded-lg" /></div>
      ) : (
        <div className="min-w-0 space-y-4">
          {plans.map((p) => <MemberPlanView key={p.project.id} plan={p} showProject={many} />)}
          {many && blocked > 0 && <p className="text-xs text-muted-foreground">Each project changes completely or not at all: {blocked} blocked project{blocked === 1 ? '' : 's'} stay{blocked === 1 ? 's' : ''} as {blocked === 1 ? 'it is' : 'they are'}; the others apply.</p>}
        </div>
      )}
    </ConfirmDialog>
  )
}

// ---------------------------------------------------------------- bulk invitations

/** The multi-address field: a pasted list (commas, new lines, spaces), with a count and the cap. */
export function EmailListField({ id, value, onChange, autoFocus }: { id: string; value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  const n = parseEmailList(value).length
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Email addresses</Label>
      <Textarea id={id} rows={4} value={value} onChange={(e) => onChange(e.target.value)} autoFocus={autoFocus} spellCheck={false} autoComplete="off"
        placeholder={'ann@example.com, ben@example.com\nor one address per line'} aria-describedby={`${id}-hint`} className="font-mono text-sm" />
      <p id={`${id}-hint`} className={cn('text-xs text-muted-foreground', n > MAX_BULK_INVITES && 'text-destructive')}>
        {n ? `${n} address${n === 1 ? '' : 'es'}` : 'Paste a list: commas, spaces and new lines separate addresses'}{n > MAX_BULK_INVITES ? ` · at most ${MAX_BULK_INVITES} per invitation` : ''}
      </p>
    </div>
  )
}

const LINE: Record<InviteLine['status'], { label: string; icon: typeof MailPlus; className: string }> = {
  invite: { label: 'New invitation', icon: MailPlus, className: 'text-emerald-700 dark:text-emerald-400' },
  add: { label: 'Added now (has an account)', icon: UserPlus, className: 'text-emerald-700 dark:text-emerald-400' },
  member: { label: 'Already a member', icon: UserCheck, className: 'text-muted-foreground' },
  invited: { label: 'Already invited', icon: MailCheck, className: 'text-muted-foreground' },
  invalid: { label: 'Not an email address', icon: MailWarning, className: 'text-destructive' },
  disabled: { label: 'Account disabled', icon: CircleSlash, className: 'text-destructive' },
  rate_limited: { label: 'Too many invitations this hour', icon: MailWarning, className: 'text-amber-700 dark:text-amber-400' },
}
const minutes = (s?: number) => (s ? ` · try in ${Math.max(1, Math.ceil(s / 60))} min` : '')

/** One line per address: what the invitation does with it (the dry run), or what it did. */
export function InvitePreviewList({ lines, done }: { lines: InviteLine[]; done?: boolean }) {
  return (
    <>
    <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border text-sm" data-testid="invite-preview">
      {lines.map((l) => {
        const s = LINE[l.status]
        return (
          <li key={l.email} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2" data-testid="invite-line" data-email={l.email} data-status={l.status}>
            <s.icon className={cn('size-4 shrink-0', s.className)} aria-hidden />
            <span className="min-w-0 flex-1 font-mono text-xs [overflow-wrap:anywhere]">{l.email}</span>
            <span className={cn('text-xs', s.className)}>{l.error ? l.error.message : done && l.status === 'invite' ? (l.emailSent === false ? 'Invited (email not sent)' : 'Invited') : s.label}{l.status === 'rate_limited' ? minutes(l.retryAfter) : ''}</span>
          </li>
        )
      })}
    </ul>
    {done && lines.filter((l) => l.inviteUrl).map((l) => <div key={l.email} className="space-y-1"><div className="text-xs font-medium">{l.email}</div><CodeBlock code={l.inviteUrl!} /></div>)}
    </>
  )
}
/** How many addresses get an invitation (or are added) in a preview. */
export const sendable = (lines: InviteLine[]) => lines.filter((l) => l.status === 'invite' || l.status === 'add').length
