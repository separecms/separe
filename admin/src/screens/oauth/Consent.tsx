// OAuth consent screen (TES-051): an MCP client (claude.ai connector, Claude Desktop, …) asks for access.
// The signed-in user picks where it reaches, datasets and permissions; agents get "draft, don't publish" by default.
// 0.11: datasets are chosen per project (the agent token dialog's pattern), also for "All my projects".
// TES-446: one connection spans organizations: all my projects (every organization, now and later), or chosen
// organizations with all or some of their projects. Read and drafts are preselected; publishing and admin are ticked.
// TES-758: the projects and permissions are the shared choosers of components/agent/AccessChooser.tsx, which the agent
// token dialog (Account › Connections) uses too.
// TES-804: one card in two columns on a desktop, in the sign-in family's frame (components/app/AuthFrame.tsx):
//   - left, who asks: the app, the account it acts as, verified or not (information, not an alarm), where it returns to;
//   - right, what it may do: plain-language presets (lib/consent.ts) with Custom for the scope checkboxes, then "Where"
//     (projects, organizations, datasets) as a one-line summary that opens with Change;
//   - the answer (Deny, Allow access and the line about disconnecting) sticks to the bottom of the window, so it is in
//     view without scrolling at 1280 × 800 and stays in view while Custom or Where is open.
// What Allow and Deny send is unchanged (lib/consent.ts approveBody and datasetChoice; test/consent-presets.test.ts).
// TES-805: "Not you? Sign out" signs out and comes back to this request after the next sign-in; an unverified app says
// when it registered itself; the preset last allowed for an app is preselected the next time (only in this browser).
// TES-846: while a policy requires two-factor authentication and the person has not set it up, the screen says so in
// place (Set up now, then the consent itself; Deny stays) instead of a refusal after Allow (403 two_factor_required).
// TES-899: an app this person connected before (`existing`): its reach, datasets and choices are preselected, and the left
// column says Allow replaces that connection. A step-up (it asks for scopes the connection lacks) opens on Custom with
// what it has and what it needs ticked, the new requests marked "Newly requested". First connections are unchanged.
// TES-1012: an app that connects to a custom MCP server (`server`) opens that server and nothing else: the screen says which
// one and what it shows and changes, and asks only whether the app may write. Who is not on the server's list gets no
// Allow, and is told who can add them.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery } from '@tanstack/react-query'
import { Check, CornerDownLeft, ExternalLink, Globe, Link2, Loader2, Lock, LogOut, ShieldAlert, ShieldCheck, Terminal, TriangleAlert } from 'lucide-react'
import { oauthApi, type ConsentInfo } from '@/lib/agent'
import { ChoiceOption, PermissionList, ReachChooser, reachAll, reachInput, reachProjects, reachValid, type Reach } from '@/components/agent/AccessChooser' // TES-446, TES-755; TES-758: shared with the agent token dialog
import { approveBody, datasetChoice, datasetsOfExisting, datasetSummary, offeredPresets, offersCustom, presetOf, presetScopes, presetUsable, reachOfExisting, reachSummary, rememberedPreset, rememberPreset, type ConsentPreset, type PresetId } from '@/lib/consent'
import { storage } from '@/lib/hooks'
import { readableSummary } from '@/lib/mcp-servers' // TES-1012
import { plainLimit } from '@/lib/identity' // TES-583
import { describeError } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { AuthCard, AuthFrame, AuthLayout } from '@/components/app/AuthFrame'
import { cn } from '@/lib/utils'
import { useStepUpRetry } from '@/components/identity/StepUp' // TES-596 (review)
import { isHttpUrl } from '@/lib/urls'
import { ActionError } from '@/components/app/common'
import { PolicyLead, useAgentCredentialsBlocked } from '@/components/identity/TwoFactorPolicy' // TES-846
import { TwoFactorSetupDialog } from '@/components/identity/TwoFactorSetup'
import { TimeAgo } from '@/components/app/TimeAgo'

const H2 = 'text-sm font-semibold'
/** TES-805: the preset last allowed per app (client id → preset), in this browser only. */
const LAST_PRESETS = 'consentPresets'

export function OAuthConsent() {
  const [params] = useSearchParams()
  const requestId = params.get('request') ?? ''
  const { me, logout } = useAuth()
  const loc = useLocation()
  const [leaving, setLeaving] = useState(false)
  // TES-805: sign out and come back to this request after the next sign-in (the sign-in page checks the address).
  const signOut = () => { setLeaving(true); void logout({ returnTo: loc.pathname + loc.search }) }
  const q = useQuery({ queryKey: ['oauth-request', requestId], queryFn: () => oauthApi.request(requestId), enabled: !!requestId, retry: false, refetchOnWindowFocus: false })
  const [reach, setReach] = useState<Reach>(reachAll)
  const [perms, setPerms] = useState<string[]>([])
  const [custom, setCustom] = useState(false) // TES-804: Custom chosen (the checkboxes stay open even when they match a preset)
  const [whereOpen, setWhereOpen] = useState(false) // TES-804: projects and datasets start as a summary
  const [limitDs, setLimitDs] = useState(false)
  const [dsByProject, setDsByProject] = useState<Record<string, string[]>>({})
  const [askAdmin, setAskAdmin] = useState(false) // opt-in
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null)
  const [error, setError] = useState<unknown>(null)
  const info = q.data
  // The projects this grant covers; one project alone makes a one-project grant (as before).
  const scoped = useMemo(() => (info ? reachProjects(reach, info.projects) : []), [info, reach])
  const single = !reach.all && Object.keys(reach.orgs).length === 1 && Object.values(reach.orgs)[0]?.length === 1 ? scoped[0] : undefined
  // WS-O: several projects offer what the user has in at least one of them; each project still checks its own role.
  // No projects yet, but this person can create one (an instance admin, an organization's administrator or developer):
  // the connection covers "all my projects", so an agent can make the first project. Roles still apply at use time.
  const canStart = !!info && !info.projects.length && (info.instanceAdmin || info.organizations.some((o) => o.personalAgentAccess && (o.role === 'administrator' || o.role === 'developer')))
  const available = useMemo(() => new Set(canStart && info ? info.requested : scoped.flatMap((p) => p.permissions)), [scoped, canStart, info])
  const reachOk = reachValid(reach) && (scoped.length > 0 || canStart)
  // TES-755: while the projects are being chosen (none ticked yet) the permissions stay on screen as they are for all
  // projects, so the card does not jump. Only display: Allow stays off until the reach is valid, and what is granted is
  // always filtered by the projects chosen (`available`).
  const everywhere = useMemo(() => new Set(info ? info.projects.flatMap((p) => p.permissions) : []), [info])
  const shown = reachOk ? available : everywhere
  // Defaults: what was requested within the contributor set (read, drafts, uploads), never publish or admin. TES-805: or
  // the preset last allowed for this app, when the request offers it and the role grants it (a preselection only).
  useEffect(() => { if (info) {
    if (info.existing) { // TES-899: the app's connection as it is, plus what a step-up needs (info.defaults)
      const e = info.existing
      const r = reachOfExisting(e.reach, info.organizations, info.projects)
      const ds = datasetsOfExisting(e, info.projects)
      const inReach = reachProjects(r, info.projects)
      setReach(r); setPerms(info.defaults); setCustom(!!info.stepUp && !info.server); setAskAdmin(e.requireApproval); setLimitDs(ds.limit); setDsByProject(ds.chosen)
      // What is no longer there (an organization turned access off, a project left) is not replaced by more: Where opens.
      setWhereOpen(!reachValid(r) || (!inReach.length && !!info.projects.length) || (ds.limit && inReach.some((p) => !ds.chosen[p.id]?.length)))
      return
    }
    const last = rememberedPreset(storage.get(LAST_PRESETS, {}), info.client.id, info.requested, canStart ? new Set(info.requested) : everywhere)
    setPerms(last ? presetScopes(last, info.requested) : info.defaults); setDsByProject(Object.fromEntries(info.projects.map((p) => [p.id, p.datasets.map((d) => d.name)]))) } }, [info])
  const offered = useMemo(() => (info ? [...new Set(['content:read', ...info.requested])] : []), [info])
  const offerDatasets = scoped.some((p) => p.datasets.length > 1)
  const dsValid = !limitDs || scoped.every((p) => (dsByProject[p.id] ?? []).length > 0)

  // TES-730: Back from the client's redirect restores this page from the browser's cache with its buttons still busy;
  // read the request again instead (it is answered now, so the page says so).
  const { refetch } = q
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) { setBusy(null); setError(null); void refetch() } }
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
  }, [refetch])

  const blocked = useAgentCredentialsBlocked() // TES-846
  const [setup, setSetup] = useState(false)
  const stepUp = useStepUpRetry() // TES-596 (review): an instance admin's instance-wide grant asks "Confirm it's you"
  const finish = async (kind: 'allow' | 'deny', chosen?: PresetId) => {
    setBusy(kind); setError(null)
    try {
      const target = info?.server ? { projectId: info.server.projectId } : single ? { projectId: single.id } : { organizations: reachInput(reach) }
      const body = approveBody(target, perms, available, datasetChoice(limitDs, scoped, dsByProject, single?.id), askAdmin)
      const r = kind === 'allow'
        ? await stepUp.run(info?.server ? { action: 'agent-access', title: `Connect ${info.client.name} to “${info.server.title}”?`, confirmLabel: 'Allow access', description: 'It acts as you there, until you disconnect it.' } : { action: 'agent-access', title: `Give ${info?.client.name ?? 'this app'} instance-wide access?`, confirmLabel: 'Allow access',
          description: 'It acts as you, an instance admin, on every project of this server. Every instance admin gets an email notice.' }, (proof) => oauthApi.approve(requestId, { ...body, ...proof }))
        : await oauthApi.deny(requestId)
      if (!r) { setBusy(null); return }
      if (kind === 'allow' && info && chosen) storage.set(LAST_PRESETS, rememberPreset(storage.get(LAST_PRESETS, {}), info.client.id, chosen))
      window.location.assign(r.redirectTo)
    } catch (e) { setError(e); setBusy(null) }
  }
  const togglePerm = (perm: string, on: boolean) => setPerms((x) => (on ? [...new Set([...x, perm])] : x.filter((y) => y !== perm)))

  if (!requestId) return <Problem title="Missing authorization request" message="Open this page from your MCP client's connect flow." />
  if (q.error) return <Problem title={describeError(q.error).title} message={describeError(q.error).description ?? 'Start connecting again from your MCP client.'} />
  if (!info) return <Loading />
  if (info.server && !info.server.allowed) return (
    <Problem title={`You cannot connect to “${info.server.title}”`} message="This MCP server is open to chosen people, or to people with access to its project. Whoever manages it can add you. Then connect again from your app."
      after={<Button type="button" variant="ghost" size="lg" className="w-full" disabled={leaving} onClick={signOut} data-testid="consent-sign-out"><LogOut />Not {me?.user.email ?? 'you'}? Sign out</Button>} />
  )
  if (!info.projects.length && !canStart) return (
    <Problem title="No projects yet" message="You are not a member of any project on this server, so there is nothing to connect. Ask an admin to invite you to a project, then connect again."
      // TES-805: often the wrong account: sign in as another one and come back to this request.
      after={<Button type="button" variant="ghost" size="lg" className="w-full" disabled={leaving} onClick={signOut} data-testid="consent-sign-out"><LogOut />Not {me?.user.email ?? 'you'}? Sign out</Button>} />
  )

  // TES-846: two-factor authentication first; after the setup the consent shows as usual.
  if (blocked) return (
    <AuthLayout title={`Set up two-factor authentication to connect ${info.client.name}`} icon={<ShieldAlert />} tone="warning"
      subtitle={<>Connecting an app needs it on your account. The apps and agent tokens you already have keep working.</>}>
      <div className="space-y-4" data-testid="consent-two-factor">
        <PolicyLead r={blocked} className="text-sm text-muted-foreground" />
        <div className="space-y-2">
          <Button type="button" size="lg" className="w-full" onClick={() => setSetup(true)} data-testid="consent-two-factor-set-up">Set up now</Button>
          <Button type="button" variant="outline" size="lg" className="w-full" disabled={!!busy} onClick={() => finish('deny')} data-testid="consent-deny">{busy === 'deny' && <Loader2 className="animate-spin" />}Deny</Button>
          <Button type="button" variant="ghost" size="lg" className="w-full" disabled={leaving} onClick={signOut}><LogOut />Not {me?.user.email ?? 'you'}? Sign out</Button>
        </div>
        {error ? <ActionError error={error} /> : null}
      </div>
      <TwoFactorSetupDialog open={setup} onOpenChange={setSetup} />
    </AuthLayout>
  )

  const presets = offeredPresets(info.requested)
  const marked = new Set(info.stepUp?.added ?? []) // TES-899
  const mode: PresetId = custom ? 'custom' : presetOf(perms, info.requested, shown)
  const choose = (v: string) => {
    if (v === 'custom') { setCustom(true); return }
    const p = presets.find((x) => x.id === v)
    if (p) { setCustom(false); setPerms(presetScopes(p, info.requested)) }
  }
  const where = canStart
    ? 'No projects yet: every project you create or join later'
    : `${reachSummary(reach, info.organizations, info.projects, info.instanceAdmin)} · ${datasetSummary(limitDs, dsByProject, single?.id)}`

  return (
    <AuthFrame width="lg">
      <form onSubmit={(e) => { e.preventDefault(); finish('allow', mode) }} aria-labelledby="consent-title" data-testid="consent">
        <AuthCard className="grid lg:grid-cols-[minmax(0,21rem)_minmax(0,1fr)]">
          <ClientPanel info={info} email={me?.user.email} onSignOut={signOut} leaving={leaving || !!busy} />

          <div className="flex min-w-0 flex-col">
            <div className="flex-1 space-y-7 p-6 sm:p-8">
              {info.server && <ServerScope server={info.server} />}
              <section aria-labelledby="consent-perms-title" data-testid="consent-permissions">
                <h2 id="consent-perms-title" className={H2}>What it can do</h2>
                <p className="mt-0.5 mb-3 text-sm text-muted-foreground" data-testid="consent-perms-lead">
                  {info.server ? 'It never gets more than the server gives, nor more than your role allows.'
                    : !info.stepUp ? 'It never gets more than your role allows in a project.'
                    : info.stepUp.needed.length ? 'What the connection has now stays ticked, and so does what the app needs. New requests are marked. It never gets more than your role allows in a project.'
                    : 'What the connection has now stays ticked. New requests are marked: tick the ones it should have. It never gets more than your role allows in a project.'}
                </p>
                <RadioGroup value={mode} onValueChange={choose} aria-labelledby="consent-perms-title" className="gap-0 divide-y overflow-hidden rounded-lg border" data-testid="consent-presets">
                  {presets.map((p) => <PresetOption key={p.id} preset={info.server ? { ...p, ...SERVER_PRESET[p.id] } : p} usable={presetUsable(p, shown)} checked={mode === p.id} />)}
                  {!info.server && offersCustom(info.requested) && (
                    <OptionRow id="consent-preset-custom" value="custom" checked={mode === 'custom'} title="Custom" hint="Choose each permission, such as schema changes or managing the project." />
                  )}
                </RadioGroup>
                {mode === 'custom' && (
                  <div className="mt-3" data-testid="consent-custom">
                    <PermissionList idPrefix="consent" perms={offered} checked={perms} onToggle={togglePerm} available={shown} marked={marked} markLabel="Newly requested"
                      after={(perm) => perm === 'admin' && (
                        <label className="flex cursor-pointer items-start gap-3 border-t border-dashed bg-muted/30 py-3 pr-3.5 pl-10">
                          <Checkbox className="mt-0.5" checked={askAdmin} onCheckedChange={(v) => setAskAdmin(v === true)} />
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-medium">Ask me before admin changes</span>
                            <span className="mt-0.5 block text-sm text-muted-foreground">Admin changes in projects (datasets, notification rules, other people's profiles), new projects and organization and server changes wait for an administrator's approval (in All tasks or Approvals), and you get an email. Off: the app does what your role allows. You can change this later under Account › Connections.</span>
                          </span>
                        </label>
                      )} />
                  </div>
                )}
              </section>

              {!info.server && <section aria-labelledby="consent-where-title" data-testid="consent-where">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <h2 id="consent-where-title" className={H2}>Where</h2>
                    <p className={cn('mt-0.5 text-sm [overflow-wrap:anywhere]', reachOk ? 'text-muted-foreground' : 'text-destructive')} data-testid="consent-where-summary">{where}</p>
                  </div>
                  {!canStart && (
                    <Button type="button" variant="outline" size="sm" aria-expanded={whereOpen} aria-controls="consent-where-panel" onClick={() => setWhereOpen(!whereOpen)} data-testid="consent-where-change">
                      {whereOpen ? 'Done' : 'Change'}
                    </Button>
                  )}
                </div>
                {canStart && (
                  <p className="mt-3 text-sm text-muted-foreground" data-testid="consent-no-projects">This connection covers every project you create or join later{info.instanceAdmin ? ', with your instance admin role' : ''}. With <span className="font-medium text-foreground">Manage the project</span> (<span className="font-mono text-[13px]">admin</span>) ticked under Custom, the agent can create the first project for you.</p>
                )}
                {whereOpen && !canStart && (
                  <div id="consent-where-panel" className="mt-4 space-y-6">
                    <ReachChooser idPrefix="consent" organizations={info.organizations} projects={info.projects} value={reach} onChange={setReach}
                      allHint={info.instanceAdmin ? 'Every project on this server, including later ones, with your instance admin role.' : undefined} />
                    {reachOk && offerDatasets && (
                      <fieldset className="min-w-0" data-testid="consent-datasets">
                        <legend className="mb-2.5 text-sm font-semibold">Datasets</legend>
                        <div className="overflow-hidden rounded-lg border">
                          <RadioGroup value={limitDs ? 'some' : 'all'} onValueChange={(v) => setLimitDs(v === 'some')} className="gap-0 divide-y">
                            <ChoiceOption id="consent-ds-all" value="all" title="Every dataset my role can use" />
                            <ChoiceOption id="consent-ds-some" value="some" title={single ? 'Only these datasets' : 'Choose datasets per project'} />
                          </RadioGroup>
                          {limitDs && (
                            <div className="space-y-3 border-t bg-muted/20 px-3.5 py-3">
                              <div className="relative -mx-1 max-h-72 space-y-3 overflow-y-auto px-1 py-0.5">
                                {scoped.map((p) => {
                                  const chosen = dsByProject[p.id] ?? []
                                  return (
                                    <div key={p.id} role="group" aria-labelledby={`consent-ds-${p.id}`} className="space-y-1.5">
                                      {!single
                                        ? <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1 text-sm"><span id={`consent-ds-${p.id}`} className="min-w-0 font-medium [overflow-wrap:anywhere]">{p.name}</span>
                                            {!chosen.length && <span role="status" className="ml-auto shrink-0 text-destructive">Pick at least one</span>}</div>
                                        : <span id={`consent-ds-${p.id}`} className="sr-only">{p.name}</span>}
                                      <div className="flex flex-wrap gap-x-5 gap-y-2">
                                        {p.datasets.map((d) => (
                                          <label key={d.name} className="flex cursor-pointer items-center gap-2 text-sm">
                                            <Checkbox checked={chosen.includes(d.name)} aria-label={`${p.name}: ${d.name}`}
                                              onCheckedChange={(v) => setDsByProject((x) => ({ ...x, [p.id]: v === true ? [...new Set([...(x[p.id] ?? []), d.name])] : (x[p.id] ?? []).filter((y) => y !== d.name) }))} />
                                            <span className="font-mono text-[13px]">{d.name}</span>
                                          </label>
                                        ))}
                                      </div>
                                    </div>
                                  )
                                })}
                              </div>
                              <p className="text-sm text-muted-foreground">A project with every dataset ticked is not limited{single ? '' : ', and neither are projects you join later'}. You can only grant datasets your role can use.</p>
                            </div>
                          )}
                        </div>
                      </fieldset>
                    )}
                  </div>
                )}
              </section>}
            </div>

            {/* The answer: in view at the bottom of the window while the column above scrolls with the page. */}
            <div className="sticky bottom-0 z-10 space-y-3 rounded-b-xl border-t bg-card px-6 py-4 sm:px-8 lg:rounded-bl-none" data-testid="consent-actions">
              {error ? <ActionError error={error} /> : null}
              <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center">
                <p className="text-sm text-muted-foreground sm:mr-auto" data-testid="consent-reassurance">You can disconnect it any time under Account › Connections.</p>
                <div className="grid grid-cols-2 gap-3 sm:flex sm:shrink-0">
                  <Button type="button" variant="outline" size="lg" className="sm:min-w-24" disabled={!!busy} onClick={() => finish('deny')}>{busy === 'deny' && <Loader2 className="animate-spin" />}Deny</Button>
                  <Button size="lg" className="sm:min-w-36" disabled={!!busy || !reachOk || !dsValid} aria-busy={busy === 'allow' || undefined}>{busy === 'allow' ? <Loader2 className="animate-spin" /> : <Check />}Allow access</Button>
                </div>
              </div>
            </div>
          </div>
        </AuthCard>
      </form>
      {stepUp.dialog}
    </AuthFrame>
  )
}

/** TES-1012: the presets in the words of a custom MCP server, which has no uploads and shows only its own content. */
const SERVER_PRESET: Record<ConsentPreset['id'], { title: string; hint: string }> = {
  read: { title: 'Only read', hint: 'Reads what the server shows. Changes nothing.' },
  drafts: { title: 'Read and write drafts', hint: 'Also writes drafts where the server allows it. A person publishes them.' },
  publish: { title: 'Read, write and publish', hint: 'Also publishes and takes down documents where the server allows it.' },
}

/** TES-1012: the custom MCP server the app connects to: the only thing the connection opens. */
function ServerScope({ server: s }: { server: NonNullable<ConsentInfo['server']> }) {
  return (
    <section aria-labelledby="consent-server-title" data-testid="consent-server">
      <h2 id="consent-server-title" className={H2}>What it opens</h2>
      <div className="mt-3 space-y-1.5 rounded-lg border bg-muted/30 px-3.5 py-3 text-sm">
        <p className="font-medium [overflow-wrap:anywhere]">{s.title}</p>
        {s.description && <p className="[overflow-wrap:anywhere]">{s.description}</p>}
        <p className="text-muted-foreground [overflow-wrap:anywhere]" data-testid="consent-server-summary">{readableSummary(s)}. The app sees nothing else of the project.</p>
      </div>
    </section>
  )
}

/** Who asks: the app, the account it acts as, verified or not, and where the answer goes. */
function ClientPanel({ info, email, onSignOut, leaving }: { info: ConsentInfo; email?: string; onSignOut: () => void; leaving: boolean }) {
  const c = info.client
  const letter = (c.name.match(/[\p{L}\p{N}]/u)?.[0] ?? '?').toUpperCase()
  return (
    <section aria-label="The app" className="rounded-t-xl border-b bg-muted/40 p-6 sm:p-8 lg:rounded-tr-none lg:rounded-bl-xl lg:border-r lg:border-b-0" data-testid="consent-app">
      {/* On a desktop, who asks stays in view while the other column scrolls (Custom, Where). */}
      <div className="lg:sticky lg:top-6">
        <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-background font-display text-xl font-semibold text-foreground" data-testid="consent-client-icon" data-calm-keep aria-hidden>
          {c.logoUri ? <img src={c.logoUri} alt="" className="size-full object-cover" /> : letter}
        </div>
        <h1 id="consent-title" className="mt-5 text-2xl leading-tight font-semibold tracking-tight text-balance [overflow-wrap:anywhere]">{c.name} <span className="font-normal text-muted-foreground">{info.stepUp ? 'asks for more access' : info.existing ? 'wants to connect again' : 'wants access'}</span></h1>
        <p className="mt-2 text-sm text-pretty text-muted-foreground">{info.server ? <>to <span className="font-medium text-foreground [overflow-wrap:anywhere]">“{info.server.title}”</span>, an MCP server of your team</> : info.existing ? 'to your Separe content, for the connection you gave it before' : 'to your Separe content'}. It acts as <span className="font-medium text-foreground [overflow-wrap:anywhere]">{email}</span>.</p>
        {/* TES-805: the wrong account signed in: sign out, sign in again, and this request opens again. */}
        <Button type="button" variant="link" size="sm" className="mt-1 h-auto gap-1.5 px-0 py-1 text-muted-foreground hover:text-foreground" disabled={leaving} onClick={onSignOut} data-testid="consent-sign-out">
          <LogOut aria-hidden />Not you? Sign out
        </Button>
        <dl className="mt-7 space-y-4 text-sm" data-testid="consent-client-notice">
          {info.existing && (
            <Fact icon={<Link2 />} term="Replaces your connection" testId="consent-existing">
              Connected <TimeAgo date={info.existing.createdAt} className="font-medium text-foreground" />{info.existing.replaces > 1 ? `, with ${info.existing.replaces - 1} earlier ${info.existing.replaces === 2 ? 'one' : 'ones'}` : ''}. Allow replaces it once the app has its new access, so you keep one connection of it.
            </Fact>
          )}
          {info.existing?.writeScope && (
            <Fact icon={<Lock />} term="Keeps its limit" testId="consent-limit">Changes only {plainLimit(info.existing.writeScope)?.replace(/^only /, '')}. You set this in Account › Connections, and change it there.</Fact>
          )}
          {c.verifiedHost
            ? <Fact icon={<ShieldCheck className="text-success" />} term="Verified app" testId="consent-verified">Published by <span className="font-medium text-foreground [overflow-wrap:anywhere]">{c.verifiedHost}</span></Fact>
            : <Fact icon={<ShieldAlert className="text-warning" />} term="Unverified app" testId="consent-unverified"><Registered at={c.registeredAt} />, so its name is not checked. Continue only if you started connecting it just now.</Fact>}
          <Fact icon={<CornerDownLeft />} term="Returns to"><span className="font-mono text-[13px] text-foreground [overflow-wrap:anywhere]" title={c.redirectUri} data-testid="consent-return">{c.redirectHost}</span></Fact>
          {isHttpUrl(info.client.clientUri) && <Fact icon={<Globe />} term="Website"><a className="inline-flex items-center gap-1 rounded-sm text-foreground underline underline-offset-4 [overflow-wrap:anywhere]" href={info.client.clientUri} target="_blank" rel="noreferrer noopener">{info.client.clientUri}<ExternalLink className="size-3.5 shrink-0" aria-hidden /></a></Fact>}
          {/\/v1$/.test(info.resource) && <Fact icon={<Terminal />} term="Command line" testId="consent-cli">A <span className="font-mono text-[13px] text-foreground">separe login</span> sign-in: the access also works on the HTTP API of the projects you choose, for schema deploys, typegen and documents. It never includes administration.</Fact>}
        </dl>
      </div>
    </section>
  )
}

/** TES-805: "Registered itself 3 minutes ago": an app that registered long before this request deserves a second look. */
function Registered({ at }: { at?: string }) {
  const [, tick] = useState(0)
  useEffect(() => { const t = window.setInterval(() => tick((n) => n + 1), 30_000); return () => window.clearInterval(t) }, [])
  if (!at || Number.isNaN(Date.parse(at))) return <>It registered itself</>
  return <span data-testid="consent-registered">Registered itself <TimeAgo date={at} className="font-medium text-foreground" /></span>
}

function Fact({ icon, term, testId, children }: { icon: ReactNode; term: string; testId?: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-3" data-testid={testId}>
      <span className="mt-0.5 shrink-0 text-muted-foreground [&_svg]:size-4" aria-hidden>{icon}</span>
      <div className="min-w-0 flex-1">
        <dt className="font-medium">{term}</dt>
        <dd className="mt-0.5 text-muted-foreground">{children}</dd>
      </div>
    </div>
  )
}

/** One row of the presets: a radio, its title and what it means. */
function OptionRow({ id, value, title, hint, checked, disabled, badge, note }: { id: string; value: string; title: string; hint: string; checked: boolean; disabled?: boolean; badge?: ReactNode; note?: ReactNode }) {
  return (
    <label htmlFor={id} className={cn('flex items-start gap-3 px-3.5 py-3 transition-colors', disabled ? 'opacity-55' : 'cursor-pointer hover:bg-muted/40', checked && 'bg-accent/40 hover:bg-accent/40')} data-testid={id}>
      <RadioGroupItem id={id} value={value} disabled={disabled} className="mt-0.5" />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium">{title}{badge}</span>
        <span className="mt-0.5 block text-sm text-muted-foreground">{hint}</span>
        {note}
      </span>
    </label>
  )
}

function PresetOption({ preset: p, usable, checked }: { preset: ConsentPreset; usable: boolean; checked: boolean }) {
  return (
    <OptionRow id={`consent-preset-${p.id}`} value={p.id} title={p.title} hint={p.hint} checked={checked} disabled={!usable}
      badge={p.recommended && <Badge variant="secondary" className="font-normal">Recommended</Badge>}
      note={!usable
        ? <span className="mt-1 block text-xs text-muted-foreground">Not available with your role</span>
        : p.risk && <span className="mt-1 flex items-center gap-1 text-xs text-muted-foreground"><TriangleAlert className="size-3.5 shrink-0 text-warning" aria-hidden />{p.risk}</span>} />
  )
}

function Loading() {
  return (
    <AuthFrame width="lg">
      <AuthCard className="grid lg:grid-cols-[minmax(0,21rem)_minmax(0,1fr)]" aria-busy="true" aria-label="Loading the request">
        <div className="space-y-4 border-b p-6 sm:p-8 lg:border-r lg:border-b-0"><Skeleton className="size-12 rounded-xl" /><Skeleton className="h-7 w-3/4" /><Skeleton className="h-4 w-2/3" /><Skeleton className="mt-6 h-24" /></div>
        <div className="space-y-6 p-6 sm:p-8"><Skeleton className="h-4 w-32" /><Skeleton className="h-56 rounded-lg" /><Skeleton className="h-12 rounded-lg" /></div>
      </AuthCard>
    </AuthFrame>
  )
}

function Problem({ title, message, after }: { title: string; message: string; after?: ReactNode }) {
  return (
    <AuthLayout title={title} subtitle={message} icon={<TriangleAlert />} tone="warning">
      <div className="space-y-2">
        <Button variant="outline" size="lg" className="w-full" asChild><a href="/admin/">Open the Studio</a></Button>
        {after}
      </div>
    </AuthLayout>
  )
}
