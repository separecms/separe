// TES-582: Server admin › Sign-in methods: the single sign-on of each organization. Organizations set it up themselves;
// here an instance admin decides how far such a sign-in reaches, confirms a domain without DNS, and is the way back when
// an organization locked itself out.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { Building2, MoreHorizontal } from 'lucide-react'
import { toast } from 'sonner'
import { toastError } from '@/lib/toast'
import { orgSettingsPath } from '@/lib/organizations'
import { instanceSsoApi, type SsoConnectionRow } from '@/lib/sso'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/app/common'
import { EmptyState, SectionCard } from '@/components/app/layout'
import { ToneBadge } from '@/components/app/ToneBadge'
import { useStepUpRetry, type StepUpProof } from '@/components/identity/StepUp'
import { PRESET } from '@/screens/organizations/sso/SetupSteps'

const KEY = ['instance-sso'] as const
interface Ask { title: string; description: string; confirmLabel: string; destructive?: boolean }

export function SsoConnections() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: KEY, queryFn: instanceSsoApi.list })
  const stepUp = useStepUpRetry()
  const run = async (ask: Ask, fn: (proof: StepUpProof) => Promise<unknown>, done: string) => {
    try { if (await stepUp.run({ action: 'sso', always: true, ...ask }, fn) !== undefined) { toast.success(done); void qc.invalidateQueries({ queryKey: KEY }); void qc.invalidateQueries({ queryKey: ['auth-status'] }) } } catch (e) { toastError(e) }
  }
  const reach = (c: SsoConnectionRow, to: 'organization' | 'server') => run(to === 'server'
    ? { title: `Let ${c.organization.name} vouch for whole accounts?`, confirmLabel: 'Allow', description: 'Whoever controls the provider of this organization can then open everything its people can open on this server. Choose it only for your own company. People who signed in with it sign in again.' }
    : { title: `Limit it to ${c.organization.name}?`, confirmLabel: 'Limit', description: 'A sign-in with this provider then opens this organization only.' },
  (proof) => instanceSsoApi.change(c.id, { reach: to, ...proof }), 'Saved')
  const rows = q.data ?? []
  return (
    <SectionCard title="Single sign-on" description="Organizations connect their own identity provider in Organization settings › Single sign-on." data-testid="instance-sso" bodyClassName={rows.length ? 'p-0 sm:p-0' : undefined}>
      {q.error ? <ErrorState error={q.error} size="compact" onRetry={() => q.refetch()} /> : q.isLoading ? <Skeleton className="h-14" />
        : !rows.length ? <EmptyState icon={Building2} title="No organization uses it" size="compact">An administrator sets it up for their organization.</EmptyState> : (
          <ul className="divide-y">
            {rows.map((c) => {
              const waiting = c.domains.filter((d) => !d.verified)
              return (
                <li key={c.id} className="flex items-center gap-4 px-4 py-3.5 sm:px-5" data-testid={`instance-sso-${c.organization.slug}`}>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-medium"><Link to={orgSettingsPath(c.organization.id, 'single-sign-on')} className="truncate hover:underline">{c.organization.name}</Link>
                      <ToneBadge tone={c.enabled ? 'ok' : 'muted'}>{c.required ? 'Required' : c.enabled ? 'On' : 'Off'}</ToneBadge></div>
                    <p className="mt-0.5 text-sm text-muted-foreground [overflow-wrap:anywhere]">{[c.provider && PRESET[c.provider].name, c.domains.filter((d) => d.verified).map((d) => d.domain).join(', ') || 'no verified domain', `${c.people} ${c.people === 1 ? 'person' : 'people'}`].filter(Boolean).join(', ')}</p>
                  </div>
                  <Select value={c.reach} onValueChange={(x) => void reach(c, x as 'organization' | 'server')}>
                    <SelectTrigger size="sm" className="w-52" aria-label={`What a sign-in with the provider of ${c.organization.name} opens`}><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="organization">Opens this organization</SelectItem><SelectItem value="server">Opens the whole account</SelectItem></SelectContent>
                  </Select>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${c.organization.name}`} disabled={!waiting.length && !c.enabled}><MoreHorizontal /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {waiting.map((d) => <DropdownMenuItem key={d.id} onSelect={() => void run({ title: `Confirm ${d.domain} without DNS?`, confirmLabel: 'Confirm the domain', description: `You vouch that ${d.domain} belongs to ${c.organization.name}. Its provider can then sign in people with addresses at this domain.` }, (proof) => instanceSsoApi.confirmDomain(c.id, d.id, proof), `${d.domain} is confirmed`)}>Confirm {d.domain}</DropdownMenuItem>)}
                      {c.required && <DropdownMenuItem onSelect={() => void run({ title: `Stop requiring single sign-on in ${c.organization.name}?`, confirmLabel: 'Stop requiring', description: 'Its members can open it with their password or a link by email again.' }, (proof) => instanceSsoApi.change(c.id, { required: false, ...proof }), 'Single sign-on is not required any more')}>Stop requiring it</DropdownMenuItem>}
                      {c.enabled && <DropdownMenuItem variant="destructive" onSelect={() => void run({ title: `Turn off single sign-on of ${c.organization.name}?`, confirmLabel: 'Turn off', destructive: true, description: 'Sessions made with it end. The settings stay.' }, (proof) => instanceSsoApi.change(c.id, { enabled: false, ...proof }), 'Single sign-on is off')}>Turn off</DropdownMenuItem>}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              )
            })}
          </ul>
        )}
      {stepUp.dialog}
    </SectionCard>
  )
}
