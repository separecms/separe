// TES-446: where an account connection reaches (the consent screen and personal agent tokens): every organization and
// project of the person (including ones they join later), or chosen organizations, each with all of its projects or some.
import { Building2 } from 'lucide-react'
import type { AgentAccessOrg, OrganizationsInput } from '@/lib/agent'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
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

export function ReachPicker({ organizations, projects, value, onChange, idPrefix, allHint }: {
  organizations: AgentAccessOrg[]; projects: ReachProject[]; value: Reach; onChange: (r: Reach) => void; idPrefix: string; allHint?: string
}) {
  const many = organizations.length > 1
  const set = (orgs: Reach['orgs']) => onChange({ all: false, orgs })
  const toggleOrg = (oid: string, on: boolean) => { const next = { ...value.orgs }; if (on) next[oid] = null; else delete next[oid]; set(next) }
  return (
    <fieldset className="space-y-2" data-testid={`${idPrefix}-reach`}>
      <legend className="mb-1 text-sm font-medium">{many ? 'Organizations and projects' : 'Projects'}</legend>
      <RadioGroup value={value.all ? 'all' : 'some'} onValueChange={(v) => onChange(v === 'all' ? reachAll() : { all: false, orgs: many || !organizations[0] ? value.orgs : { [organizations[0].id]: value.orgs[organizations[0].id] ?? [] } })} className="gap-2">
        <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-[[data-state=checked]]:border-foreground/30 has-[[data-state=checked]]:bg-muted/40">
          <RadioGroupItem value="all" className="mt-0.5" />
          <span className="min-w-0 flex-1"><span className="block text-sm font-medium">All my projects</span>
            <span className="block text-xs text-muted-foreground">{allHint ?? (many ? `In all ${organizations.length} organizations, including projects and organizations you join later. Your role applies in each.` : 'Including projects you join later. Your role applies in each.')}</span></span>
        </label>
        <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-[[data-state=checked]]:border-foreground/30 has-[[data-state=checked]]:bg-muted/40">
          <RadioGroupItem value="some" className="mt-0.5" />
          <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{many ? 'Choose organizations and projects' : 'Only some projects'}</span>
            <span className="block text-xs text-muted-foreground">{many ? 'Pick organizations, then all of their projects or a few.' : 'Pick the projects.'}</span></span>
        </label>
      </RadioGroup>
      {!value.all && (
        <div className="space-y-3 rounded-lg border p-3">
          {!organizations.length && <p className="text-sm text-muted-foreground">You are not in any organization yet.</p>}
          {organizations.map((o) => {
            const chosen = o.id in value.orgs
            const list = value.orgs[o.id]
            const mine = projects.filter((p) => p.organizationId === o.id && !p.archived)
            const off = !o.personalAgentAccess
            return (
              <div key={o.id} role="group" aria-labelledby={`${idPrefix}-org-${o.id}`} className="space-y-2">
                <label className={cn('flex min-w-0 items-center gap-2 text-sm', off ? 'opacity-60' : 'cursor-pointer')}>
                  {many ? <Checkbox checked={chosen} disabled={off} onCheckedChange={(v) => toggleOrg(o.id, v === true)} aria-label={o.name} /> : null}
                  <Building2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span id={`${idPrefix}-org-${o.id}`} className="truncate font-medium">{o.name}</span>
                  {o.role && <Badge variant="outline" className="h-5 shrink-0 text-[10px] font-normal capitalize">{o.role}</Badge>}
                  {off && <span className="ml-auto shrink-0 text-xs text-muted-foreground">Personal agent access is off</span>}
                </label>
                {(chosen || !many) && !off && (
                  <div className={cn('space-y-2', many && 'pl-6')}>
                    {many && (
                      <RadioGroup value={list ? 'some' : 'all'} className="flex flex-wrap gap-x-4 gap-y-2"
                        onValueChange={(v) => set({ ...value.orgs, [o.id]: v === 'all' ? null : [] })}>
                        <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="all" aria-label={`${o.name}: all projects`} />All projects</label>
                        <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="some" aria-label={`${o.name}: only these projects`} />Only these</label>
                      </RadioGroup>
                    )}
                    {list && (
                      <div className="grid gap-2 sm:grid-cols-2">
                        {mine.map((p) => (
                          <label key={p.id} className="flex min-w-0 items-center gap-2 text-sm">
                            <Checkbox checked={list.includes(p.id)} aria-label={p.name}
                              onCheckedChange={(v) => set({ ...value.orgs, [o.id]: v === true ? [...list, p.id] : list.filter((x) => x !== p.id) })} />
                            <span className="truncate">{p.name}</span>
                          </label>
                        ))}
                        {!mine.length && <p className="text-sm text-muted-foreground">No projects of yours here yet.</p>}
                        {mine.length > 0 && !list.length && <p className="text-xs text-destructive sm:col-span-2">Pick at least one project</p>}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })}
          {many && !Object.keys(value.orgs).length && <p className="text-xs text-destructive">Pick at least one organization</p>}
        </div>
      )}
    </fieldset>
  )
}
