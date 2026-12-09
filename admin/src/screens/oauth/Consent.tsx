// OAuth consent screen (TES-051): an MCP client (claude.ai connector, Claude Desktop, …) asks for access.
// The signed-in user picks where it reaches, datasets and permissions; agents get "draft, don't publish" by default.
// 0.11: datasets are chosen per project (the agent token dialog's pattern), also for "All my projects".
// TES-446: one connection spans organizations: all my projects (every organization, now and later), or chosen
// organizations with all or some of their projects. Read and drafts are preselected; publishing and admin are ticked.
// TES-755: one calm card: who asks, a compact notice about the app, then three labelled groups (projects, permissions,
// datasets) with one border each, and the two answers.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Bot, Check, CornerDownLeft, ExternalLink, Loader2, ShieldCheck, Terminal, TriangleAlert } from 'lucide-react'
import { oauthApi } from '@/lib/agent'
import { reachAll, reachInput, reachProjects, reachValid, type Reach } from '@/components/agent/ReachPicker' // TES-446
import { ConsentOption, ConsentReach } from './ConsentReach' // TES-755
import { describeError } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { RadioGroup } from '@/components/ui/radio-group'
import { BrandMark } from '@/components/app/Brand'
import { ThemeToggle } from '@/components/app/theme'
import { cn } from '@/lib/utils'
import { useStepUpRetry } from '@/components/identity/StepUp' // TES-596 (review)
import { isHttpUrl } from '@/lib/urls'

/**
 * What each permission lets the app do, in words (shown first; the scope code follows in mono). `risk` marks the ones
 * that change what is live or how the project runs, with a word, never with colour alone (TES-755).
 */
const PERMISSIONS: Record<string, { label: string; risk?: string }> = {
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

const LEGEND = 'mb-2.5 text-sm font-semibold'

export function OAuthConsent() {
  const [params] = useSearchParams()
  const requestId = params.get('request') ?? ''
  const { me } = useAuth()
  const q = useQuery({ queryKey: ['oauth-request', requestId], queryFn: () => oauthApi.request(requestId), enabled: !!requestId, retry: false, refetchOnWindowFocus: false })
  const [reach, setReach] = useState<Reach>(reachAll)
  const [perms, setPerms] = useState<string[]>([])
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
  // Defaults: what was requested within the contributor set (read, drafts, uploads), never publish or admin.
  useEffect(() => { if (info) { setPerms(info.defaults); setDsByProject(Object.fromEntries(info.projects.map((p) => [p.id, p.datasets.map((d) => d.name)]))) } }, [info])
  const offered = useMemo(() => (info ? [...new Set(['content:read', ...info.requested])] : []), [info])
  const offerDatasets = scoped.some((p) => p.datasets.length > 1)
  const dsValid = !limitDs || scoped.every((p) => (dsByProject[p.id] ?? []).length > 0)
  const datasetChoice = (): { datasets: string[] | null; projectDatasets?: Record<string, string[]> | null } => {
    if (!limitDs) return { datasets: null }
    const narrowed = scoped.filter((p) => (dsByProject[p.id] ?? []).length < p.datasets.length)
    if (single) return { datasets: narrowed.length ? dsByProject[single.id] : null }
    return { datasets: null, projectDatasets: narrowed.length ? Object.fromEntries(narrowed.map((p) => [p.id, dsByProject[p.id]])) : null }
  }

  // TES-730: Back from the client's redirect restores this page from the browser's cache with its buttons still busy;
  // read the request again instead (it is answered now, so the page says so).
  const { refetch } = q
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) { setBusy(null); setError(null); void refetch() } }
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
  }, [refetch])

  const stepUp = useStepUpRetry() // TES-596 (review): an instance admin's instance-wide grant asks "Confirm it's you"
  const finish = async (kind: 'allow' | 'deny') => {
    setBusy(kind); setError(null)
    try {
      const target = single ? { projectId: single.id } : { organizations: reachInput(reach) }
      const granted = perms.filter((x) => available.has(x))
      const body = { ...target, permissions: granted, ...datasetChoice(), requireApproval: granted.includes('admin') ? askAdmin : undefined }
      const r = kind === 'allow'
        ? await stepUp.run({ action: 'agent-access', title: `Give ${info?.client.name ?? 'this app'} instance-wide access?`, confirmLabel: 'Allow access',
          description: 'It acts as you, an instance admin, on every project of this server. Every instance admin gets an email notice.' }, (proof) => oauthApi.approve(requestId, { ...body, ...proof }))
        : await oauthApi.deny(requestId)
      if (!r) { setBusy(null); return }
      window.location.assign(r.redirectTo)
    } catch (e) { setError(e); setBusy(null) }
  }
  const togglePerm = (perm: string, on: boolean) => setPerms((x) => (on ? [...new Set([...x, perm])] : x.filter((y) => y !== perm)))

  return (
    <div className="relative flex min-h-svh flex-col items-center bg-muted/30 px-4 py-10 sm:justify-center sm:py-12">
      <div className="absolute top-3 right-3"><ThemeToggle /></div>
      <main className="w-full max-w-[30rem]">
        <div className="mb-6 flex justify-center"><BrandMark /></div>
        <div className="rounded-2xl border bg-card p-5 shadow-sm sm:p-8">
          {!requestId ? <Problem title="Missing authorization request" message="Open this page from your MCP client's connect flow." />
            : q.error ? <Problem title={describeError(q.error).title} message={describeError(q.error).description ?? 'Start connecting again from your MCP client.'} />
            : !info ? <Loading />
            : !info.projects.length && !canStart ? <Problem title="No projects yet" message="You are not a member of any project on this server, so there is nothing to connect. Ask an admin to invite you to a project, then connect again." />
            : (
              <form className="space-y-7" onSubmit={(e) => { e.preventDefault(); finish('allow') }} aria-labelledby="consent-title">
                <header className="space-y-5">
                  <div className="flex flex-col items-center gap-4 text-center">
                    <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-muted text-muted-foreground" data-testid="consent-client-icon">
                      {info.client.logoUri ? <img src={info.client.logoUri} alt="" className="size-full object-cover" /> : <Bot className="size-5" aria-hidden />}
                    </div>
                    <div className="min-w-0 space-y-1">
                      <h1 id="consent-title" className="text-xl leading-snug font-semibold tracking-tight text-balance [overflow-wrap:anywhere]">{info.client.name} <span className="font-normal text-muted-foreground">wants access</span></h1>
                      <p className="text-sm text-balance text-muted-foreground">to your Separe content as <span className="font-medium text-foreground [overflow-wrap:anywhere]">{me?.user.email}</span></p>
                    </div>
                  </div>
                  <ul className={cn('space-y-2 rounded-lg px-3.5 py-3 text-sm', info.client.verifiedHost ? 'bg-muted/60' : 'bg-amber-500/10 dark:bg-amber-400/10')} data-testid="consent-client-notice">
                    {info.client.verifiedHost
                      ? <NoticeRow icon={<ShieldCheck className="text-emerald-600 dark:text-emerald-400" />}><span className="font-medium">Verified app</span> <span className="text-muted-foreground">from</span> <span className="font-medium [overflow-wrap:anywhere]">{info.client.verifiedHost}</span></NoticeRow>
                      : <NoticeRow icon={<TriangleAlert className="text-amber-600 dark:text-amber-400" />}><span className="font-medium">Unverified app.</span> <span className="text-muted-foreground">It registered itself, so its name is not checked. Continue only if you started connecting it just now.</span></NoticeRow>}
                    <NoticeRow icon={<CornerDownLeft className="text-muted-foreground" />}><span className="text-muted-foreground">Afterwards you return to</span> <span className="font-mono text-[13px] [overflow-wrap:anywhere]" data-testid="consent-return">{info.client.redirectHost}</span></NoticeRow>
                    {/\/v1$/.test(info.resource) && <NoticeRow icon={<Terminal className="text-muted-foreground" />}><span className="text-muted-foreground">A command-line sign-in (<span className="font-mono text-[13px] text-foreground">separe login</span>): the access also works on the HTTP API of the projects you choose, for schema deploys, typegen and documents. It never includes administration.</span></NoticeRow>}
                    {isHttpUrl(info.client.clientUri) && <NoticeRow icon={<ExternalLink className="text-muted-foreground" />}><a className="underline underline-offset-4 [overflow-wrap:anywhere] hover:text-foreground" href={info.client.clientUri} target="_blank" rel="noreferrer noopener">{info.client.clientUri}</a></NoticeRow>}
                  </ul>
                </header>

                {canStart
                  ? <section aria-labelledby="consent-start-title" data-testid="consent-no-projects">
                      <h2 id="consent-start-title" className={LEGEND}>Projects</h2>
                      <p className="text-sm text-muted-foreground"><span className="font-medium text-foreground">No projects yet.</span> This connection covers every project you create or join later{info.instanceAdmin ? ', with your instance admin role' : ''}. With <span className="font-medium text-foreground">Manage the project</span> (<span className="font-mono text-[13px]">admin</span>) ticked, the agent can create the first project for you.</p>
                    </section>
                  : <ConsentReach organizations={info.organizations} projects={info.projects} value={reach} onChange={setReach}
                      allHint={info.instanceAdmin ? 'Every project on this server, including later ones, with your instance admin role.' : undefined} />}

                <fieldset className="min-w-0" aria-describedby="consent-perms-hint" data-testid="consent-permissions">
                  <legend className={LEGEND}>Permissions</legend>
                  <p id="consent-perms-hint" className="-mt-1 mb-2.5 text-sm text-muted-foreground">Recommended: drafts only. The app writes drafts, and a person reviews and publishes them.</p>
                  <ul className="divide-y overflow-hidden rounded-lg border">
                    {offered.map((perm) => {
                      const has = shown.has(perm)
                      const fixed = perm === 'content:read'
                      const p = PERMISSIONS[perm]
                      const on = fixed || perms.includes(perm)
                      return (
                        <li key={perm} data-testid={`consent-perm-${perm}`}>
                          <label className={cn('flex items-start gap-3 px-3.5 py-3 transition-colors', has && !fixed ? 'cursor-pointer hover:bg-muted/40' : '', !has && 'opacity-55')}>
                            <Checkbox className="mt-0.5" disabled={!has || fixed} checked={on} onCheckedChange={(v) => togglePerm(perm, v === true)} />
                            <span className="min-w-0 flex-1">
                              <span className="block text-sm leading-snug font-medium" data-testid="consent-perm-label">{p?.label ?? perm}</span>
                              <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                                <code className="font-mono text-muted-foreground">{perm}</code>
                                {fixed && <span className="text-muted-foreground">Always included</span>}
                                {!has && <span className="text-muted-foreground">Not available with your role</span>}
                                {has && p?.risk && <span className="inline-flex items-center gap-1 font-medium text-amber-700 dark:text-amber-400"><TriangleAlert className="size-3.5 shrink-0" aria-hidden />{p.risk}</span>}
                              </span>
                            </span>
                          </label>
                          {perm === 'admin' && on && has && (
                            <label className="flex cursor-pointer items-start gap-3 border-t border-dashed bg-muted/30 py-3 pr-3.5 pl-10">
                              <Checkbox className="mt-0.5" checked={askAdmin} onCheckedChange={(v) => setAskAdmin(v === true)} />
                              <span className="min-w-0 flex-1">
                                <span className="block text-sm font-medium">Ask me before admin changes</span>
                                <span className="mt-0.5 block text-sm text-muted-foreground">Changes to members, tokens, organizations, projects and instance users wait for an administrator's approval (in Tasks or Approvals), and you get an email. Off: the app does what your role allows. You can change this later under Account › Connections.</span>
                              </span>
                            </label>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                </fieldset>

                {reachOk && offerDatasets && (
                  <fieldset className="min-w-0" data-testid="consent-datasets">
                    <legend className={LEGEND}>Datasets</legend>
                    <div className="overflow-hidden rounded-lg border">
                      <RadioGroup value={limitDs ? 'some' : 'all'} onValueChange={(v) => setLimitDs(v === 'some')} className="gap-0 divide-y">
                        <ConsentOption id="consent-ds-all" value="all" title="Every dataset my role can use" />
                        <ConsentOption id="consent-ds-some" value="some" title={single ? 'Only these datasets' : 'Choose datasets per project'} />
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

                <div className="space-y-4">
                  {error ? <Alert variant="destructive"><TriangleAlert /><AlertTitle>{describeError(error).title}</AlertTitle>{describeError(error).description && <AlertDescription>{describeError(error).description}</AlertDescription>}</Alert> : null}
                  <div className="grid grid-cols-2 gap-3">
                    <Button type="button" variant="outline" size="lg" disabled={!!busy} onClick={() => finish('deny')}>{busy === 'deny' && <Loader2 className="animate-spin" />}Deny</Button>
                    <Button size="lg" disabled={!!busy || !reachOk || !dsValid}>{busy === 'allow' ? <Loader2 className="animate-spin" /> : <Check />}Allow access</Button>
                  </div>
                  <p className="text-center text-sm text-muted-foreground">You can disconnect it any time under Account › Connections.</p>
                </div>
              </form>
            )}
        </div>
      </main>
      {stepUp.dialog}
    </div>
  )
}

function NoticeRow({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-start gap-2.5">
      <span className="mt-0.5 shrink-0 [&_svg]:size-4" aria-hidden>{icon}</span>
      <span className="min-w-0 flex-1">{children}</span>
    </li>
  )
}

function Loading() {
  return (
    <div className="space-y-7" aria-busy="true" aria-label="Loading the request">
      <div className="flex flex-col items-center gap-4"><Skeleton className="size-10 rounded-xl" /><Skeleton className="h-6 w-2/3" /><Skeleton className="h-4 w-1/2" /></div>
      <Skeleton className="h-16 rounded-lg" />
      <Skeleton className="h-28 rounded-lg" />
      <Skeleton className="h-48 rounded-lg" />
    </div>
  )
}

function Problem({ title, message }: { title: string; message: string }) {
  return (
    <div className="flex flex-col items-center gap-4 py-2 text-center">
      <div className="flex size-10 items-center justify-center rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400"><TriangleAlert className="size-5" aria-hidden /></div>
      <div className="space-y-1.5">
        <h1 className="text-lg leading-snug font-semibold tracking-tight text-balance">{title}</h1>
        <p className="text-sm text-balance text-muted-foreground">{message}</p>
      </div>
      <Button variant="outline" asChild><a href="/admin/">Open the Studio</a></Button>
    </div>
  )
}
