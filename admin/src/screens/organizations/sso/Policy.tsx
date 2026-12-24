// TES-582: single sign-on once it is set up: who may join, whether it is required (and who still gets in without it),
// the people who use it, and turning it off.
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, CircleAlert, Loader2, Plus, Trash2, Unlink, UsersRound } from 'lucide-react'
import { toast } from 'sonner'
import { toastError } from '@/lib/toast'
import { orgApi, orgKeys, orgSettingsPath } from '@/lib/organizations'
import { ssoApi, type SsoMissing, type SsoView } from '@/lib/sso'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { EmptyState, SectionCard } from '@/components/app/layout'
import { ActionError, ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { PersonCell } from '@/components/app/UserAvatar'
import { SaveBar } from '@/components/app/SaveBar'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ToneBadge } from '@/components/app/ToneBadge'
import type { SsoCard } from './shared'

// ------------------------------------------------------------------------------------------------ who may join
const PROJECT_ROLES = [['viewer', 'Viewer'], ['contributor', 'Contributor'], ['editor', 'Editor'], ['developer', 'Developer']] as const
type Join = Pick<SsoView, 'joining' | 'role' | 'projects' | 'providerMfa' | 'reauthDays'>
const joinOf = (v: SsoView): Join => ({ joining: v.joining, role: v.role, projects: v.projects, providerMfa: v.providerMfa, reauthDays: v.reauthDays })

export function JoinCard({ v, oid, org, canManage, put, stepUp }: SsoCard) {
  const [d, setD] = useState<Join>(() => joinOf(v))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const saved = JSON.stringify(joinOf(v))
  useEffect(() => { setD(joinOf(v)); setError(null) }, [saved])
  const dirty = JSON.stringify(d) !== saved
  const projects = useQuery({ queryKey: orgKeys.projects(oid), queryFn: () => orgApi.projects(oid) })
  const left = (projects.data ?? []).filter((p) => !d.projects.some((x) => x.projectId === p.id))
  const save = async () => {
    setBusy(true); setError(null)
    try {
      const r = await stepUp({ action: 'sso', title: 'Save who may join?', confirmLabel: 'Save', description: 'It applies to the next sign-in.' }, (proof) => ssoApi.change(oid, { ...d, ...proof }))
      if (r) { put(r); toast.success('Saved') }
    } catch (e) { setError(e) } finally { setBusy(false) }
  }
  return (
    <SectionCard title="Rules for signing in" description="For everybody who signs in with your provider." data-testid="sso-join">
      <fieldset disabled={!canManage || busy} className="max-w-2xl space-y-6">
        <div className="space-y-3"><div><h3 className="text-sm font-medium" id="sso-new-people">New people</h3><p className="text-sm text-muted-foreground">What happens when somebody signs in who is not in {org.name} yet.</p></div>
        <RadioGroup value={d.joining} onValueChange={(x) => setD({ ...d, joining: x as Join['joining'] })} aria-labelledby="sso-new-people" className="gap-3">
          <label className="flex items-start gap-2.5 text-sm"><RadioGroupItem value="invited" className="mt-0.5" /><span><span className="block font-medium">Only invited people</span><span className="block text-muted-foreground">Everybody else is refused, and you see it in Sign-ins.</span></span></label>
          <label className="flex items-start gap-2.5 text-sm"><RadioGroupItem value="open" className="mt-0.5" data-testid="sso-joining-open" /><span><span className="block font-medium">Everybody your provider lets in</span><span className="block text-muted-foreground">They join with the roles below. Somebody you removed stays out until you invite them again.</span></span></label>
        </RadioGroup></div>
        {d.joining === 'open' && (
          <div className="space-y-4 border-l-2 pl-4">
            <div className="space-y-1.5"><Label htmlFor="sso-role">Role in {org.name}</Label>
              <Select value={d.role} onValueChange={(x) => setD({ ...d, role: x as Join['role'] })}><SelectTrigger id="sso-role" className="w-48"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="member">Member</SelectItem><SelectItem value="developer">Developer</SelectItem></SelectContent></Select>
            </div>
            <div className="space-y-2">
              <div className="text-sm font-medium">Projects they get</div>
              {!d.projects.length && <p className="text-sm text-muted-foreground">None: they see no project until somebody adds them to one.</p>}
              {d.projects.map((p, i) => (
                <div key={p.projectId} className="flex items-center gap-2" data-testid="sso-join-project">
                  <span className="min-w-0 flex-1 truncate text-sm">{projects.data?.find((x) => x.id === p.projectId)?.name ?? p.projectId}</span>
                  <Select value={p.role} onValueChange={(role) => setD({ ...d, projects: d.projects.map((x, n) => (n === i ? { ...x, role } : x)) })}><SelectTrigger size="sm" className="w-36" aria-label="Role in the project"><SelectValue /></SelectTrigger><SelectContent>{PROJECT_ROLES.map(([id, label]) => <SelectItem key={id} value={id}>{label}</SelectItem>)}</SelectContent></Select>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label="Leave this project out" onClick={() => setD({ ...d, projects: d.projects.filter((_, n) => n !== i) })}><Trash2 /></Button>
                </div>
              ))}
              {left.length > 0 && (
                <Select value="" onValueChange={(projectId) => setD({ ...d, projects: [...d.projects, { projectId, role: 'viewer' }] })}><SelectTrigger size="sm" className="w-56" aria-label="Add a project"><span className="flex items-center gap-2"><Plus className="size-4" />Add a project</span></SelectTrigger><SelectContent>{left.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent></Select>
              )}
            </div>
          </div>
        )}
        <div className="flex items-start justify-between gap-6 border-t pt-5">
          <div className="space-y-0.5"><Label htmlFor="sso-mfa">Your provider asks for a second factor</Label><p className="text-sm text-muted-foreground">Turn it on only when it does so for everybody. Then a two-factor rule of {org.name} counts as met after single sign-on.</p></div>
          <Switch id="sso-mfa" checked={d.providerMfa} onCheckedChange={(on) => setD({ ...d, providerMfa: on })} />
        </div>
        <div className="flex items-start justify-between gap-6">
          <div className="space-y-0.5"><Label htmlFor="sso-reauth">Ask people to sign in again after</Label><p className="text-sm text-muted-foreground">At the latest then, somebody who left your company is out. Agents they connected stop at the same time while single sign-on is required.</p></div>
          <div className="flex shrink-0 items-center gap-2"><Input id="sso-reauth" type="number" min={1} max={90} value={d.reauthDays || ''} onChange={(e) => setD({ ...d, reauthDays: Number(e.target.value) })} className="w-20 tabular-nums" /><span className="text-sm text-muted-foreground">days</span></div>
        </div>
      </fieldset>
      {!!error && <ActionError error={error} title="Could not save" className="mt-4" />}
      {canManage && dirty && <SaveBar dirty saving={busy} onSave={() => void save()} onReset={() => setD(joinOf(v))} />}
    </SectionCard>
  )
}

// ------------------------------------------------------------------------------------------------ required
const MISSING: Record<SsoMissing, string> = {
  enabled: 'Single sign-on is on', domain: 'A domain is verified', test: 'You tested it with your own account in the last 24 hours', emergency: 'An emergency administrator with two-factor authentication is chosen',
}
export function RequireCard({ v, oid, org, canManage, put, stepUp }: SsoCard) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const members = useQuery({ queryKey: orgKeys.members(oid), queryFn: () => orgApi.members(oid) })
  const admins = (members.data?.members ?? []).filter((m) => m.role === 'administrator')
  const chosen = v.emergency.map((e) => e.userId)
  const change = async (id: string, body: object, ask: { title: string; description: string; confirmLabel: string; destructive?: boolean }, done: string) => {
    setBusy(id); setError(null)
    try {
      const r = await stepUp({ action: 'sso', always: true, ...ask }, (proof) => ssoApi.change(oid, { ...body, ...proof }))
      if (r) { put(r); toast.success(done) }
    } catch (e) { setError(e) } finally { setBusy(null) }
  }
  const ready = v.requireMissing.length === 0
  return (
    <SectionCard title="Require single sign-on" description={v.required ? `${org.name} opens only after a sign-in at your provider.` : `Then ${org.name} opens only after a sign-in at your provider. Passwords and links by email still open everything else.`} data-testid="sso-require"
      actions={canManage && (v.required
        ? <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void change('required', { required: false }, { title: 'Stop requiring single sign-on?', description: 'Members can open the organization with their password or a link by email again.', confirmLabel: 'Stop requiring' }, 'Single sign-on is not required any more')}>Stop requiring</Button>
        : <Button size="sm" disabled={!ready || !!busy} data-testid="sso-require-button" onClick={() => void change('required', { required: true }, { title: `Require single sign-on in ${org.name}?`, confirmLabel: 'Require', description: `Members have to sign in at your provider at once. If you did not sign in with single sign-on yourself, your own session ends here, too: you continue with your provider. Only an emergency administrator who used a second factor stays in. Agents and apps that people connected work again after their person signed in that way.${v.people.connected ? '' : ' Nobody has used it so far.'}` }, 'Single sign-on is required now')}>{busy === 'required' && <Loader2 className="animate-spin" />}Require it</Button>)}>
      <div className="max-w-2xl space-y-5">
        {!v.required && (
          <ul className="space-y-2" data-testid="sso-require-checks">
            {(Object.keys(MISSING) as SsoMissing[]).map((id) => { const ok = !v.requireMissing.includes(id); return (
              <li key={id} className="flex items-start gap-2.5 text-sm" data-check={id} data-ok={ok}>{ok ? <Check className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden />}<span>{MISSING[id]}<span className="sr-only">{ok ? ': done' : ': missing'}</span></span></li>
            ) })}
          </ul>
        )}
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Emergency administrators</h3>
          <p className="text-sm text-muted-foreground">They can still sign in the old way, with their own second factor, when your provider fails. Every use is recorded and mailed to the administrators.</p>
          {members.error ? <ErrorState error={members.error} size="compact" onRetry={() => members.refetch()} /> : members.isLoading ? <Skeleton className="h-16" /> : (
            <ul className="divide-y rounded-lg border" data-testid="sso-emergency">
              {admins.map((m) => {
                const on = chosen.includes(m.userId), e = v.emergency.find((x) => x.userId === m.userId)
                return (
                  <li key={m.userId} className="flex items-center gap-3 px-3 py-2.5">
                    <Checkbox id={`sso-e-${m.userId}`} checked={on} disabled={!canManage || !!busy || (!on && !m.twoFactor)} aria-label={`${m.email} is an emergency administrator`}
                      onCheckedChange={(x) => void change(m.userId, { emergency: x === true ? [...chosen, m.userId] : chosen.filter((c) => c !== m.userId) }, x === true
                        ? { title: `Let ${m.email} in without single sign-on?`, description: 'For the case that your provider fails. They need their own second factor.', confirmLabel: 'Allow' }
                        : { title: `Stop letting ${m.email} in without single sign-on?`, description: 'They sign in with your provider like everybody else.', confirmLabel: 'Stop' }, 'Saved')} />
                    <div className="min-w-0 flex-1"><PersonCell name={m.name} email={m.email} /></div>
                    {on && e && !e.ready ? <ToneBadge tone="bad" title={e.explanation ?? undefined}>Cannot sign in</ToneBadge> : !m.twoFactor && <span className="text-xs text-muted-foreground">Needs two-factor authentication</span>}
                  </li>
                )
              })}
              {/* chosen once, no administrator any more: only a click away from being gone */}
              {v.emergency.filter((e) => !admins.some((m) => m.userId === e.userId)).map((e) => (
                <li key={e.userId} className="flex items-center gap-3 px-3 py-2.5 text-sm"><span className="min-w-0 flex-1 truncate">{e.email ?? e.userId}</span><span className="text-xs text-muted-foreground">{e.explanation}</span>{canManage && <Button size="xs" variant="ghost" onClick={() => void change(e.userId, { emergency: chosen.filter((c) => c !== e.userId) }, { title: 'Remove this person from the list?', description: 'They cannot use it anyway.', confirmLabel: 'Remove' }, 'Saved')}>Remove</Button>}</li>
              ))}
            </ul>
          )}
        </div>
        {!!error && <ActionError error={error} />}
      </div>
    </SectionCard>
  )
}

// ------------------------------------------------------------------------------------------------ people
export function PeopleCard({ v, oid }: SsoCard) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['organization-sso-people', oid], queryFn: () => ssoApi.people(oid) })
  const off = useMutation({
    mutationFn: (uid: string) => ssoApi.disconnect(oid, uid),
    onSuccess: () => { void q.refetch(); void qc.invalidateQueries({ queryKey: ['organization-sso', oid] }); toast.success('Disconnected', { description: 'Their sessions made with single sign-on ended.' }) }, onError: toastError,
  })
  const people = q.data?.people ?? []
  return (
    <SectionCard title="People who use it" description="Their account here is connected to the one at your provider." data-testid="sso-people" bodyClassName={people.length ? 'p-0 sm:p-0' : undefined}
      actions={<Button variant="ghost" size="sm" asChild><Link to={`${orgSettingsPath(oid, 'sign-ins')}?method=sso`}>Sign-ins</Link></Button>}>
      {q.error ? <ErrorState error={q.error} size="compact" onRetry={() => q.refetch()} /> : q.isLoading ? <Skeleton className="h-12" />
        : !people.length ? <EmptyState icon={UsersRound} title="Nobody yet" size="compact">{v.enabled ? 'People appear here after their first sign-in with your provider.' : 'Turn single sign-on on first.'}</EmptyState> : (
          <ul className="divide-y">
            {people.map((p) => (
              <li key={p.userId} className="flex items-center gap-3 px-4 py-2.5 sm:px-5" data-testid={`sso-person-${p.email}`}>
                <div className="min-w-0 flex-1"><PersonCell name={p.name} email={p.email} below={p.providerEmail !== p.email ? <span className="text-xs text-muted-foreground">{p.providerEmail} at your provider</span> : undefined} /></div>
                <span className="text-xs text-muted-foreground">{p.lastSignInAt ? <TimeAgo date={p.lastSignInAt} prefix="Signed in " /> : 'Not signed in yet'}</span>
                <Button variant="ghost" size="sm" disabled={off.isPending} aria-label={`Disconnect ${p.email}`} onClick={() => void confirmDialog({ title: `Disconnect ${p.email}?`, confirmLabel: 'Disconnect', destructive: true,
                  description: `Their sessions made with single sign-on end. They stay a member${p.otherWayIn ? ' and can sign in another way' : ', but have no other way to sign in'}. If your provider still lets them in, they can connect again; to keep somebody out, remove them from the members.` }).then((ok) => { if (ok) off.mutate(p.userId) })}><Unlink />Disconnect</Button>
              </li>
            ))}
          </ul>
        )}
    </SectionCard>
  )
}

// ------------------------------------------------------------------------------------------------ off
export function OffCard({ v, oid, put, stepUp }: SsoCard) {
  const [busy, setBusy] = useState(false)
  const alone = v.people.withoutOtherWay
  const lose = alone ? ` ${alone === 1 ? 'One person has' : `${alone} people have`} no password: they set one with “Forgot password?” on the sign-in page.` : ''
  const run = async (remove: boolean) => {
    setBusy(true)
    try {
      const r = await stepUp({ action: 'sso', always: remove || undefined, destructive: true, title: remove ? 'Delete single sign-on?' : 'Turn single sign-on off?', confirmLabel: remove ? 'Delete' : 'Turn off',
        description: `${remove ? 'The provider, the domains and the connections of all people are deleted.' : 'The settings stay for when you turn it on again.'} Sessions made with it end.${lose}` },
      (proof) => (remove ? ssoApi.remove(oid, proof) : ssoApi.disable(oid, proof)))
      if (r) { put(r); toast.success(remove ? 'Single sign-on was deleted' : 'Single sign-on is off') }
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <SectionCard title={v.enabled ? 'Turn off or delete' : 'Start over'} description={v.enabled ? 'People sign in with their password or a link by email then.' : 'Deletes the provider, the domains and the connections of people.'} data-testid="sso-off"
      actions={<>{v.enabled && <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(false)} data-testid="sso-disable">Turn off</Button>}<Button size="sm" variant="outline" className="text-destructive hover:text-destructive" disabled={busy} onClick={() => void run(true)}><Trash2 />Delete</Button></>} />
  )
}
