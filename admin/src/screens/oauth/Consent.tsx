// OAuth consent screen (TES-051): an MCP client (claude.ai connector, Claude Desktop, …) asks for access.
// The signed-in user picks where it reaches, datasets and permissions; agents get "draft, don't publish" by default.
// 0.11: datasets are chosen per project (the agent token dialog's pattern), also for "All my projects".
// TES-446: one connection spans organizations: all my projects (every organization, now and later), or chosen
// organizations with all or some of their projects. Read and drafts are preselected; publishing and admin are ticked.
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Bot, Check, ExternalLink, Loader2, ShieldCheck } from 'lucide-react'
import { oauthApi } from '@/lib/agent'
import { ReachPicker, reachAll, reachInput, reachProjects, reachValid, type Reach } from '@/components/agent/ReachPicker' // TES-446
import { describeError } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { BrandMark } from '@/components/app/Brand'
import { ThemeToggle } from '@/components/app/theme'
import { cn } from '@/lib/utils'
import { useStepUpRetry } from '@/components/identity/StepUp' // TES-596 (review)
import { isHttpUrl } from '@/lib/urls'

const DESCRIPTIONS: Record<string, string> = {
  'content:read': 'Read content, drafts, history and the schema',
  'content:write': 'Create and edit drafts (not publish)',
  'content:publish': 'Publish, unpublish and delete documents (makes changes live)',
  'assets:write': 'Upload and edit images and files',
  'schema:write': 'Change the content model',
  'analytics:read': 'Read analytics: traffic, slow queries, request log', // WS-N
  'activity:read': 'Read the activity log: who changed what, when and how', // 0.34 (TES-365)
  'discussions:read': 'Read the project\'s discussions', // TES-585
  'discussions:write': 'Start discussions and reply in them as you', // TES-585
  'preview:share': 'Share preview links of drafts and releases with people outside', // TES-561
  'firewall:write': 'Change the firewall (can block traffic to the website)', // TES-257
  'automations:read': 'Read automations and their run history', // TES-281
  'automations:write': 'Build, save and enable automations (they act on content and call external services)', // TES-281
  'automations:run': 'Run automations, retry and cancel runs', // TES-281
  'email:read': 'Read the email log and email settings', // WS-N
  'email:manage': 'Change email settings, send test emails and resend emails', // WS-N
  'files:manage': 'Read and delete comment attachments, form uploads and other private files', // TES-587
  'dictionary:register': 'Add missing UI strings to the dictionary (never changes existing ones)', // WS-I 0.15
  admin: 'Manage the project: settings, members, tokens, webhooks, backups',
}
const POWERFUL = new Set(['content:publish', 'schema:write', 'firewall:write', 'automations:write', 'email:manage', 'files:manage', 'admin'])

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

  return (
    <div className="relative flex min-h-svh items-center justify-center bg-muted/30 p-4">
      <div className="absolute top-3 right-3"><ThemeToggle /></div>
      <div className="w-full max-w-md">
        <div className="mb-6 flex justify-center"><BrandMark /></div>
        <div className="rounded-xl border bg-card p-6 shadow-sm sm:p-8">
          {!requestId ? <Problem title="Missing authorization request" message="Open this page from your MCP client's connect flow." />
            : q.error ? <Problem title={describeError(q.error).title} message={describeError(q.error).description ?? 'Start connecting again from your MCP client.'} />
            : !info ? <div className="space-y-4"><Skeleton className="h-6 w-2/3" /><Skeleton className="h-20" /><Skeleton className="h-40" /></div>
            : !info.projects.length && !canStart ? <Problem title="No projects yet" message="You are not a member of any project on this server, so there is nothing to connect. Ask an admin to invite you to a project, then connect again." />
            : (
              <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); finish('allow') }}>
                <div className="space-y-3">
                  <div className="flex items-center gap-3">
                    {info.client.logoUri ? <img src={info.client.logoUri} alt="" className="size-10 shrink-0 rounded-lg border object-cover" /> : <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-muted"><Bot className="size-5" /></div>}
                    <div className="min-w-0">
                      <h1 className="text-lg leading-snug font-semibold tracking-tight [overflow-wrap:anywhere]">{info.client.name} wants access</h1>
                      <p className="text-sm text-muted-foreground">to your Separe content as <span className="font-medium text-foreground">{me?.user.email}</span></p>
                    </div>
                  </div>
                  <div className={cn('rounded-lg border p-3 text-sm', info.client.verifiedHost ? 'bg-muted/30' : 'border-amber-500/40 bg-amber-500/5')}>
                    {info.client.verifiedHost
                      ? <p className="flex items-center gap-2"><ShieldCheck className="size-4 text-emerald-600" />Identified by <span className="font-medium">{info.client.verifiedHost}</span></p>
                      : <p className="flex items-start gap-2"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" /><span>This app registered itself; its name is not verified. Only continue if you started connecting it just now.</span></p>}
                    <p className="mt-2 text-muted-foreground">After you allow access you return to <span className="font-mono text-foreground">{info.client.redirectHost}</span>.</p>
                    {/\/v1$/.test(info.resource) && <p className="mt-2 text-muted-foreground">This is a command-line sign-in (<span className="font-mono text-foreground">separe login</span>): the access also works on the HTTP API of the projects you choose, for schema deploys, typegen and documents. It never includes administration.</p>}
                    {isHttpUrl(info.client.clientUri) && <a className="mt-1 inline-flex items-center gap-1 text-xs underline underline-offset-4" href={info.client.clientUri} target="_blank" rel="noreferrer noopener">{info.client.clientUri}<ExternalLink className="size-3" /></a>}
                  </div>
                </div>

                {canStart
                  ? <div className="rounded-lg border bg-muted/30 p-3 text-sm" data-testid="consent-no-projects"><p className="font-medium">No projects yet</p>
                    <p className="mt-1 text-muted-foreground">This connection covers every project you create or join later{info.instanceAdmin ? ', with your instance admin role' : ''}. With <span className="font-mono text-xs text-foreground">admin</span> ticked, the agent can create the first project for you.</p></div>
                  : <ReachPicker organizations={info.organizations} projects={info.projects} value={reach} onChange={setReach} idPrefix="consent"
                    allHint={info.instanceAdmin ? 'Every project on this server, including later ones, with your instance admin role.' : undefined} />}

                {reachValid(reach) && (scoped.length > 0 || canStart) && (
                  <>
                    <fieldset className="space-y-2">
                      <legend className="mb-2 text-sm font-medium">Permissions</legend>
                      {offered.map((perm) => {
                        const has = available.has(perm)
                        const fixed = perm === 'content:read'
                        return (
                          <label key={perm} className={cn('flex items-start gap-3 rounded-lg border p-3', has ? 'cursor-pointer has-[[data-state=checked]]:bg-muted/40' : 'opacity-50')}>
                            <Checkbox className="mt-0.5" disabled={!has || fixed} checked={fixed || perms.includes(perm)} onCheckedChange={(v) => setPerms((x) => (v === true ? [...new Set([...x, perm])] : x.filter((y) => y !== perm)))} />
                            <span className="space-y-0.5">
                              <span className={cn('flex items-center gap-1.5 font-mono text-xs font-medium', POWERFUL.has(perm) && 'text-amber-700 dark:text-amber-400')}>{perm}{fixed && <span className="font-sans font-normal text-muted-foreground">(always)</span>}</span>
                              <span className="block text-sm text-muted-foreground">{DESCRIPTIONS[perm] ?? perm}{!has && ' · not available with your role'}</span>
                            </span>
                          </label>
                        )
                      })}
                      {!perms.includes('content:publish') && <p className="text-xs text-muted-foreground">Recommended: the agent writes drafts and a person reviews and publishes them.</p>}
                      {perms.includes('admin') && (
                        <label className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3">
                          <Checkbox className="mt-0.5" checked={askAdmin} onCheckedChange={(v) => setAskAdmin(v === true)} />
                          <span className="text-sm">Ask me before admin changes<span className="block text-xs text-muted-foreground">Changes to members, tokens, organizations, projects and instance users wait until an administrator approves them: in the project's Tasks, or in the organization's or Server admin's Approvals when no project is involved. You get an email. Off: the agent does what your role allows. You can change this later under Account › Connections.</span></span>
                        </label>
                      )}
                    </fieldset>
                    {offerDatasets && (
                      <fieldset className="space-y-2" data-testid="consent-datasets">
                        <legend className="mb-2 text-sm font-medium">Datasets</legend>
                        <RadioGroup value={limitDs ? 'some' : 'all'} onValueChange={(v) => setLimitDs(v === 'some')} className="gap-2">
                          <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="all" />Every dataset my role can use</label>
                          <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="some" />{single ? 'Only these datasets' : 'Choose datasets per project'}</label>
                        </RadioGroup>
                        {limitDs && (
                          <div className="space-y-3 rounded-lg border p-3">
                            {scoped.map((p) => {
                              const chosen = dsByProject[p.id] ?? []
                              return (
                                <div key={p.id} role="group" aria-labelledby={`consent-ds-${p.id}`} className="space-y-1.5">
                                  {!single && (
                                    <div id={`consent-ds-${p.id}`} className="flex min-w-0 items-baseline gap-2 text-sm"><span className="truncate font-medium">{p.name}</span><span className="truncate font-mono text-xs text-muted-foreground">{p.id}</span>
                                      {!chosen.length && <span className="ml-auto shrink-0 text-xs text-destructive">Pick at least one</span>}</div>
                                  )}
                                  {single && <span id={`consent-ds-${p.id}`} className="sr-only">{p.name}</span>}
                                  <div className="flex flex-wrap gap-x-4 gap-y-2">
                                    {p.datasets.map((d) => (
                                      <label key={d.name} className="flex items-center gap-2 text-sm">
                                        <Checkbox checked={chosen.includes(d.name)} aria-label={`${p.name}: ${d.name}`}
                                          onCheckedChange={(v) => setDsByProject((x) => ({ ...x, [p.id]: v === true ? [...new Set([...(x[p.id] ?? []), d.name])] : (x[p.id] ?? []).filter((y) => y !== d.name) }))} />
                                        <span className="font-mono text-xs">{d.name}</span>
                                      </label>
                                    ))}
                                  </div>
                                </div>
                              )
                            })}
                            <p className="text-xs text-muted-foreground">A project with every dataset ticked is not limited{single ? '' : ', and neither are projects you join later'}. You can only grant datasets your role can use.</p>
                          </div>
                        )}
                      </fieldset>
                    )}
                  </>
                )}

                {error ? <Alert variant="destructive"><AlertTriangle /><AlertTitle>{describeError(error).title}</AlertTitle>{describeError(error).description && <AlertDescription>{describeError(error).description}</AlertDescription>}</Alert> : null}
                <div className="flex gap-2">
                  <Button type="button" variant="outline" className="flex-1" disabled={!!busy} onClick={() => finish('deny')}>{busy === 'deny' && <Loader2 className="animate-spin" />}Deny</Button>
                  <Button className="flex-1" disabled={!!busy || !reachValid(reach) || (!scoped.length && !canStart) || !dsValid}>{busy === 'allow' ? <Loader2 className="animate-spin" /> : <Check />}Allow access</Button>
                </div>
                <p className="text-center text-xs text-muted-foreground">You can disconnect it any time under Account › Connections.</p>
              </form>
            )}
        </div>
      </div>
      {stepUp.dialog}
    </div>
  )
}

function Problem({ title, message }: { title: string; message: string }) {
  return (
    <div className="space-y-2 text-center">
      <AlertTriangle className="mx-auto size-6 text-amber-600" />
      <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
      <p className="text-sm text-muted-foreground">{message}</p>
    </div>
  )
}
