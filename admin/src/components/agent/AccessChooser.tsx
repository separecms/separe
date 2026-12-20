// TES-446, TES-755, TES-758: where an account connection reaches and what it may do, chosen the same way on the OAuth
// consent screen (screens/oauth/Consent.tsx) and in the personal agent token dialog (Account › Connections):
//   - ReachChooser: "All my projects" (every organization, now and later), or chosen organizations, each with all of its
//     projects or a plain checklist of them, grouped by organization with the person's role there;
//   - PermissionList: each permission in words first, its scope code in mono, and a quiet word for the ones that change
//     what is live or how the project runs (never colour alone; TES-804: muted text, the icon in the warning colour);
//   - ChoiceOption: one row of a bordered radio group (the reach, the token's permissions, the datasets).
// The reach (Reach, its helpers, what is valid) is what both send to the server: `organizations` ('*' or a list).
import type { ReactNode } from 'react'
import { TriangleAlert } from 'lucide-react'
import type { AgentAccessOrg, OrganizationsInput } from '@/lib/agent'
import { Checkbox } from '@/components/ui/checkbox'
import { Badge } from '@/components/ui/badge'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { cn } from '@/lib/utils'

/** `orgs`: organization id → null (all of its projects) or the chosen project ids. */
export interface Reach { all: boolean; orgs: Record<string, string[] | null> }
export interface ReachProject { id: string; name: string; organizationId: string | null; archived?: boolean; role?: string | null }

export const reachAll = (): Reach => ({ all: true, orgs: {} })
export const reachInput = (r: Reach): OrganizationsInput => (r.all ? '*' : Object.entries(r.orgs).map(([id, projects]) => ({ id, projects })))
export const reachValid = (r: Reach) => r.all || (Object.keys(r.orgs).length > 0 && Object.values(r.orgs).every((p) => p === null || p.length > 0))
/** The projects a reach covers (for dataset choices). */
export const reachProjects = <P extends ReachProject>(r: Reach, projects: P[]) =>
  projects.filter((p) => r.all || (!!p.organizationId && p.organizationId in r.orgs && (r.orgs[p.organizationId] === null || r.orgs[p.organizationId]!.includes(p.id))))

/**
 * What each permission lets an agent do, in words (shown first; the scope code follows in mono). `risk` marks the ones
 * that change what is live or how the project runs, with a word, never with colour alone (TES-755).
 */
export const PERMISSIONS: Record<string, { label: string; risk?: string }> = {
  'content:read': { label: 'Read content, drafts, history and the schema' },
  'content:write': { label: 'Create and edit drafts' },
  'content:publish': { label: 'Publish, unpublish and delete documents', risk: 'Makes changes live' },
  'assets:write': { label: 'Upload and edit images and files' },
  'schema:write': { label: 'Change the content model', risk: 'Changes the structure of content' },
  'analytics:read': { label: 'Read analytics: traffic, slow queries, request log' }, // WS-N
  'activity:read': { label: 'Read the activity log: who changed what, when and how' }, // 0.34 (TES-365)
  'discussions:read': { label: 'Read the project\'s discussions' }, // TES-585
  'discussions:write': { label: 'Start discussions and reply in them as you' }, // TES-585
  'preview:share': { label: 'Share preview links of drafts and releases with people outside' }, // TES-561
  'content:private-fields': { label: 'Read and write private fields (internal notes, budgets, contacts) and form submissions' }, // TES-858, TES-865
  'firewall:write': { label: 'Change the firewall', risk: 'Can block traffic to the website' }, // TES-257
  'automations:read': { label: 'Read automations and their run history' }, // TES-281
  'automations:write': { label: 'Build, save and enable automations', risk: 'Acts on content and calls other services' }, // TES-281
  'automations:run': { label: 'Run automations, retry and cancel runs' }, // TES-281
  'email:read': { label: 'Read the email log and email settings' }, // WS-N
  'email:manage': { label: 'Change email settings, send test emails and resend emails', risk: 'Sends email' }, // WS-N
  'files:manage': { label: 'Read and delete comment attachments, form uploads and other private files', risk: 'Can delete files' }, // TES-587
  'dictionary:register': { label: 'Add missing UI strings to the dictionary (never changes existing ones)' }, // WS-I 0.15
  admin: { label: 'Manage the project: settings, members, tokens, webhooks, backups', risk: 'Full control of the project' },
}
/** Every permission an agent connection can be limited to, in the order the choosers list them. */
export const PERMISSION_IDS = Object.keys(PERMISSIONS)

/**
 * TES-791: what a connection or token may do, as the permissions' words (never the scope codes, which stay in the
 * tooltip). The ones that change what is live or how the project runs are outlined and say so to screen readers.
 */
export function PermissionBadges({ perms, className, testId }: { perms: readonly string[]; className?: string; testId?: string }) {
  return (
    <ul className={cn('flex flex-wrap gap-1.5', className)} data-testid={testId}>
      {perms.map((perm) => {
        const p = PERMISSIONS[perm]
        return (
          <li key={perm}>
            <Badge variant={p?.risk ? 'outline' : 'secondary'} title={p?.risk ? `${perm}: ${p.risk}` : perm} data-perm={perm}
              className={cn('h-auto min-h-5 py-0.5 text-[11px] font-normal whitespace-normal', p?.risk && 'border-amber-500/50 text-amber-700 dark:text-amber-400')}>
              {p?.label ?? perm}{p?.risk && <span className="sr-only"> ({p.risk})</span>}
            </Badge>
          </li>
        )
      })}
    </ul>
  )
}

/** One option row of a bordered radio group (a radio with its title and hint). */
export function ChoiceOption({ value, title, hint, id }: { value: string; title: string; hint?: string; id: string }) {
  return (
    <label htmlFor={id} className="flex cursor-pointer items-start gap-3 px-3.5 py-3 transition-colors hover:bg-muted/40">
      <RadioGroupItem id={id} value={value} className="mt-0.5" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{title}</span>
        {hint && <span className="mt-0.5 block text-sm text-muted-foreground">{hint}</span>}
      </span>
    </label>
  )
}

/** Where the connection reaches. `idPrefix` keeps the ids and test ids apart ("consent", "pat"). */
export function ReachChooser({ organizations, projects, value, onChange, allHint, idPrefix }: {
  organizations: AgentAccessOrg[]; projects: ReachProject[]; value: Reach; onChange: (r: Reach) => void; allHint?: string; idPrefix: string
}) {
  const many = organizations.length > 1
  const set = (orgs: Reach['orgs']) => onChange({ all: false, orgs })
  const toggleOrg = (oid: string, on: boolean) => { const next = { ...value.orgs }; if (on) next[oid] = null; else delete next[oid]; set(next) }
  const noOrg = many && !value.all && !Object.keys(value.orgs).length
  return (
    <fieldset className="min-w-0 space-y-2.5" data-testid={`${idPrefix}-reach`}>
      <legend className="mb-2.5 text-sm font-semibold">{many ? 'Organizations and projects' : 'Projects'}</legend>
      <div className="overflow-hidden rounded-lg border">
        <RadioGroup value={value.all ? 'all' : 'some'} className="gap-0 divide-y"
          onValueChange={(v) => onChange(v === 'all' ? reachAll() : { all: false, orgs: many || !organizations[0] ? value.orgs : { [organizations[0].id]: value.orgs[organizations[0].id] ?? [] } })}>
          <ChoiceOption id={`${idPrefix}-reach-all`} value="all" title="All my projects"
            hint={allHint ?? (many ? `In all ${organizations.length} organizations, including projects and organizations you join later. Your role applies in each.` : 'Including projects you join later. Your role applies in each.')} />
          <ChoiceOption id={`${idPrefix}-reach-some`} value="some" title={many ? 'Choose organizations and projects' : 'Only some projects'}
            hint={many ? 'Pick organizations, then all of their projects or a few.' : 'Pick the projects.'} />
        </RadioGroup>
        {!value.all && (
          <div className="border-t px-3.5 pt-2 pb-3" data-testid={`${idPrefix}-reach-list`}>
            {noOrg && <p className="mb-1 text-sm text-destructive" role="status">Pick at least one organization</p>}
            {!organizations.length && <p className="py-1 text-sm text-muted-foreground">You are not in any organization yet.</p>}
            <div className="relative -mx-1 max-h-72 space-y-3 overflow-y-auto px-1">
              {organizations.map((o) => (
                <OrgGroup key={o.id} org={o} many={many} chosen={o.id in value.orgs} list={value.orgs[o.id]} idPrefix={idPrefix}
                  projects={projects.filter((p) => p.organizationId === o.id && !p.archived)}
                  onToggle={(on) => toggleOrg(o.id, on)} onList={(list) => set({ ...value.orgs, [o.id]: list })} />
              ))}
            </div>
          </div>
        )}
      </div>
    </fieldset>
  )
}

function OrgGroup({ org: o, many, chosen, list, projects, onToggle, onList, idPrefix }: {
  org: AgentAccessOrg; many: boolean; chosen: boolean; list: string[] | null | undefined; projects: ReachProject[]
  onToggle: (on: boolean) => void; onList: (list: string[] | null) => void; idPrefix: string
}) {
  const off = !o.personalAgentAccess
  const labelId = `${idPrefix}-org-${o.id}`
  const errorId = `${idPrefix}-org-${o.id}-error`
  const missing = !!list && projects.length > 0 && !list.length
  // The organization's name and the person's role there; a note or the error goes beside them (below on a phone).
  const head = (
    <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
      <span id={labelId} className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{o.name}</span>
      {o.role && <span className="shrink-0 text-sm text-muted-foreground capitalize">{o.role}</span>}
      {off && <span className="shrink-0 text-sm text-muted-foreground sm:ml-auto">Personal agent access is off</span>}
      {missing && <span id={errorId} role="status" className="shrink-0 text-sm text-destructive sm:ml-auto">Pick at least one project</span>}
    </span>
  )
  // The header stays in view while the projects under it scroll (TES-755: long lists scroll inside the group).
  const sticky = 'sticky top-0 z-10 -mx-1 bg-card px-1 py-1'
  return (
    <div role="group" aria-labelledby={labelId} aria-describedby={missing ? errorId : undefined} className={cn('space-y-1.5', off && 'opacity-60')}>
      {many
        ? <label className={cn(sticky, 'flex min-w-0 items-start gap-2.5 [&>button]:mt-0.5', !off && 'cursor-pointer')}>
            <Checkbox checked={chosen} disabled={off} onCheckedChange={(v) => onToggle(v === true)} aria-label={o.name} />{head}
          </label>
        : <div className={cn(sticky, 'flex min-w-0')}>{head}</div>}
      {(chosen || !many) && !off && (
        <div className={cn('space-y-2', many && 'pl-6.5')}>
          {many && (
            <RadioGroup value={list ? 'some' : 'all'} className="flex flex-wrap gap-x-5 gap-y-2" aria-label={`${o.name}: projects`}
              onValueChange={(v) => onList(v === 'all' ? null : [])}>
              <label className="flex cursor-pointer items-center gap-2 text-sm"><RadioGroupItem value="all" aria-label={`${o.name}: all projects`} />All projects</label>
              <label className="flex cursor-pointer items-center gap-2 text-sm"><RadioGroupItem value="some" aria-label={`${o.name}: only these projects`} />Only these</label>
            </RadioGroup>
          )}
          {list && (
            projects.length
              ? <ul className="space-y-0.5">
                  {projects.map((p) => (
                    <li key={p.id}>
                      <label className="-mx-1.5 flex min-w-0 cursor-pointer items-start gap-2.5 [&>button]:mt-0.5 rounded-md px-1.5 py-1.5 text-sm hover:bg-muted/60">
                        <Checkbox checked={list.includes(p.id)} aria-label={p.name}
                          onCheckedChange={(v) => onList(v === true ? [...list, p.id] : list.filter((x) => x !== p.id))} />
                        <span className="min-w-0 [overflow-wrap:anywhere]">{p.name}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              : <p className="text-sm text-muted-foreground">No projects of yours here yet.</p>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * The permissions as one bordered list. `content:read` is always included. `available`: what the person may grant in
 * the chosen projects (the rest is shown greyed, "Not available with your role"); undefined: every one. `after`: a
 * row under a ticked permission (the consent screen's "Ask me before admin changes"). TES-899: `marked` permissions get a
 * tinted row and the `markLabel` badge (the consent of a step-up: "Newly requested").
 */
export function PermissionList({ perms, checked, onToggle, available, idPrefix, after, marked, markLabel }: {
  perms: readonly string[]; checked: readonly string[]; onToggle: (perm: string, on: boolean) => void; available?: ReadonlySet<string>; idPrefix: string
  after?: (perm: string) => ReactNode; marked?: ReadonlySet<string>; markLabel?: string
}) {
  return (
    <ul className="divide-y overflow-hidden rounded-lg border" data-testid={`${idPrefix}-perm-list`}>
      {perms.map((perm) => {
        const has = !available || available.has(perm)
        const fixed = perm === 'content:read'
        const p = PERMISSIONS[perm]
        const on = fixed || checked.includes(perm)
        const mark = !!marked?.has(perm)
        return (
          <li key={perm} data-testid={`${idPrefix}-perm-${perm}`} data-marked={mark || undefined} className={cn(mark && 'bg-primary/[0.04] shadow-[inset_3px_0_0_var(--color-primary)]')}>
            <label className={cn('flex items-start gap-3 px-3.5 py-3 transition-colors', has && !fixed ? 'cursor-pointer hover:bg-muted/40' : '', !has && 'opacity-55')}>
              <Checkbox className="mt-0.5" disabled={!has || fixed} checked={on} onCheckedChange={(v) => onToggle(perm, v === true)} />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-sm leading-snug font-medium" data-testid={`${idPrefix}-perm-label`}>{p?.label ?? perm}</span>
                  {mark && markLabel && <Badge variant="outline" className="border-primary/40 font-normal text-primary" data-testid={`${idPrefix}-perm-marked`}>{markLabel}</Badge>}
                </span>
                <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                  <code className="font-mono text-muted-foreground">{perm}</code>
                  {fixed && <span className="text-muted-foreground">Always included</span>}
                  {!has && <span className="text-muted-foreground">Not available with your role</span>}
                  {has && p?.risk && <span className="inline-flex items-center gap-1 text-muted-foreground"><TriangleAlert className="size-3.5 shrink-0 text-warning" aria-hidden />{p.risk}</span>}
                </span>
              </span>
            </label>
            {on && has && after?.(perm)}
          </li>
        )
      })}
    </ul>
  )
}
