// TES-755: where an OAuth connection reaches, as one group on the consent screen: "All my projects", or the projects
// chosen from a plain checklist grouped by organization (with the person's role there). The reach itself (Reach, the
// helpers, what is valid) is the shared one of components/agent/ReachPicker.tsx, so the grant is the same as before.
import type { AgentAccessOrg } from '@/lib/agent'
import { Checkbox } from '@/components/ui/checkbox'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { reachAll, type Reach, type ReachProject } from '@/components/agent/ReachPicker'
import { cn } from '@/lib/utils'

/** One option row of a consent group (a radio with its title and hint). */
export function ConsentOption({ value, title, hint, id }: { value: string; title: string; hint?: string; id: string }) {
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

export function ConsentReach({ organizations, projects, value, onChange, allHint }: {
  organizations: AgentAccessOrg[]; projects: ReachProject[]; value: Reach; onChange: (r: Reach) => void; allHint?: string
}) {
  const many = organizations.length > 1
  const set = (orgs: Reach['orgs']) => onChange({ all: false, orgs })
  const toggleOrg = (oid: string, on: boolean) => { const next = { ...value.orgs }; if (on) next[oid] = null; else delete next[oid]; set(next) }
  const noOrg = many && !value.all && !Object.keys(value.orgs).length
  return (
    <fieldset className="min-w-0 space-y-2.5" data-testid="consent-reach">
      <legend className="mb-2.5 text-sm font-semibold">{many ? 'Organizations and projects' : 'Projects'}</legend>
      <div className="overflow-hidden rounded-lg border">
        <RadioGroup value={value.all ? 'all' : 'some'} className="gap-0 divide-y"
          onValueChange={(v) => onChange(v === 'all' ? reachAll() : { all: false, orgs: many || !organizations[0] ? value.orgs : { [organizations[0].id]: value.orgs[organizations[0].id] ?? [] } })}>
          <ConsentOption id="consent-reach-all" value="all" title="All my projects"
            hint={allHint ?? (many ? `In all ${organizations.length} organizations, including projects and organizations you join later. Your role applies in each.` : 'Including projects you join later. Your role applies in each.')} />
          <ConsentOption id="consent-reach-some" value="some" title={many ? 'Choose organizations and projects' : 'Only some projects'}
            hint={many ? 'Pick organizations, then all of their projects or a few.' : 'Pick the projects.'} />
        </RadioGroup>
        {!value.all && (
          <div className="border-t px-3.5 pt-2 pb-3" data-testid="consent-reach-list">
            {noOrg && <p className="mb-1 text-sm text-destructive" role="status">Pick at least one organization</p>}
            {!organizations.length && <p className="py-1 text-sm text-muted-foreground">You are not in any organization yet.</p>}
            <div className="relative -mx-1 max-h-72 space-y-3 overflow-y-auto px-1">
              {organizations.map((o) => (
                <OrgGroup key={o.id} org={o} many={many} chosen={o.id in value.orgs} list={value.orgs[o.id]}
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

function OrgGroup({ org: o, many, chosen, list, projects, onToggle, onList }: {
  org: AgentAccessOrg; many: boolean; chosen: boolean; list: string[] | null | undefined; projects: ReachProject[]
  onToggle: (on: boolean) => void; onList: (list: string[] | null) => void
}) {
  const off = !o.personalAgentAccess
  const labelId = `consent-org-${o.id}`
  const errorId = `consent-org-${o.id}-error`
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
