// TES-475: Server admin › Security › Tokens. Instance tokens (tsi_…) are service credentials for the whole server, without a
// person: `read` reads the content of every project in reach, `ops` reads health, metrics, analytics summaries, database
// statistics, backup status and updates. Instance admins only. The secret is shown once, with the MCP command (the
// pattern of Organization › Tokens & connections). Only people create them (TES-528); agents use list_tokens / revoke_token
// with scope "instance". Revoked and expired tokens are deleted 90 days later.
import { useMemo, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Activity, ArrowUpRight, BookOpen, KeyRound, Loader2, Plus, ShieldCheck, Trash2 } from 'lucide-react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import type { TypeScope } from '@/lib/types'
import { describeTypes } from '@/components/access/TypeScopeEditor'
import { useOrganizations } from '@/lib/organizations'
import { ago, fullDate } from '@/lib/time'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Textarea } from '@/components/ui/textarea'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DataTable, type Column } from '@/components/app/data-table'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState } from '@/components/app/common'
import { PageHeader } from '@/components/app/layout'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'
import { OptionCard, TokenCreatedView, TokenName } from '@/components/access/TokenParts'
import { TimeAgo } from '@/components/app/TimeAgo'
import { useStepUpRetry } from '@/components/identity/StepUp' // TES-596

type Scope = 'read' | 'ops'
type Status = 'active' | 'expired' | 'revoked'
export interface InstanceToken {
  id: string; label: string; description: string; scope: Scope; prefix: string; status: Status
  organizations: string[] | null; /** C15: what the read scope reads */ types: TypeScope; allowedIps: string[] | null; rateLimit: number | null
  createdAt: string; createdByEmail: string | null; expiresAt: string; lastUsedAt: string | null; lastUsedIp: string | null
  revokedAt: string | null; revokedByEmail: string | null
}
interface TokensView { tokens: InstanceToken[]; scopes: Scope[]; maxDays: number; defaultDays: number }
interface Created { token: InstanceToken; secret: string; mcp?: { claudeCode: string } }

const KEY = ['instance-tokens'] as const
const T = '/v1/instance/tokens'

export const SCOPES: { scope: Scope; title: string; use: string }[] = [
  { scope: 'read', title: 'Read content', use: 'The content of every project it reaches, published and drafts, over the API, GROQ and MCP: a search indexer, a backup to another system, a reporting job. It never writes.' },
  { scope: 'ops', title: 'Operations', use: 'Health checks, metrics, analytics summaries, database statistics, backup status and updates, and no content: a monitoring or uptime service.' },
]
const EXPIRY = [30, 90, 180, 365]
const STATUS: Record<Status, { label: string; tone: Tone }> = {
  active: { label: 'Active', tone: 'none' },
  expired: { label: 'Expired', tone: 'plain' },
  revoked: { label: 'Revoked', tone: 'bad' },
}
const listOf = (v: string) => v.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean)

export function InstanceTokensPanel() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: KEY, queryFn: () => api<TokensView>(T) })
  const orgs = useOrganizations()
  const orgName = useMemo(() => new Map(orgs.orgs.map((o) => [o.id, o.name])), [orgs.orgs])
  const [open, setOpen] = useState(false)
  const revoke = async (t: InstanceToken) => {
    if (!(await confirmDialog({ title: `Revoke “${t.label}”?`, description: 'Every service using this token stops working at once. This cannot be undone. The token stays in this list for 90 days.', confirmLabel: 'Revoke token', destructive: true }))) return
    try { await api(`${T}/${encodeURIComponent(t.id)}`, { method: 'DELETE' }); toast.success('Token revoked'); qc.invalidateQueries({ queryKey: KEY }) } catch (e) { toastError(e) }
  }
  const reach = (t: InstanceToken) => t.organizations ? t.organizations.map((id) => orgName.get(id) ?? id).join(', ') : 'Every organization'
  return (
    <>
      <PageHeader title="Tokens" description="Keys for services that work with the whole server on their own, without a person signed in."
        actions={<Button onClick={() => setOpen(true)} data-testid="instance-token-new"><Plus />New token</Button>} />
      <AboutInstanceTokens />
      <div data-testid="instance-tokens">
        <DataTable label="Instance tokens" rows={q.data?.tokens} rowKey={(t) => t.id} maxHeight={null} hidePager loading={q.isLoading} error={q.error} onRetry={() => q.refetch()}
          rowProps={(t) => ({ 'data-testid': 'instance-token-row', 'data-status': t.status, className: cn(t.status !== 'active' && 'opacity-70') })}
          empty={(
            <EmptyState icon={KeyRound} title="No instance tokens yet" action={<Button onClick={() => setOpen(true)}><Plus />Create a token</Button>}>
              Create one when a service needs every project, or the server's health, without acting as a person.
            </EmptyState>
          )}
          columns={[
            { id: 'token', header: 'Token', className: 'max-w-56 whitespace-normal', cell: (t) => (
              <>
                <TokenName label={t.label} prefix={t.prefix} className="font-medium break-words">
                  {t.description && <div className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{t.description}</div>}
                  {t.status === 'active' && <div className="mt-0.5 text-xs text-muted-foreground @sm:hidden">Expires {fullDate(t.expiresAt)}</div>}
                </TokenName>
              </>
            ) },
            { id: 'scope', header: 'Scope', cell: (t) => (
              <div className="flex flex-col items-start gap-1">
                <Badge variant="secondary">{SCOPES.find((s) => s.scope === t.scope)?.title ?? t.scope}</Badge>
                {t.status !== 'active' && <ToneBadge tone={STATUS[t.status].tone} data-testid="instance-token-status">{STATUS[t.status].label}</ToneBadge>}
              </div>
            ) },
            { id: 'reach', header: 'Reach', showFrom: '2xl', className: 'max-w-64 whitespace-normal text-xs text-muted-foreground', cell: (t) => (
              <>
                <div>{reach(t)}</div>
                {t.allowedIps && <div className="font-mono">{t.allowedIps.join(', ')}</div>}
                {t.scope === 'read' && <div>{describeTypes(t.types)}</div>}
              </>
            ) },
            { id: 'expires', header: 'Expires', showFrom: 'sm', className: 'text-muted-foreground', cell: (t) => <span title={fullDate(t.expiresAt)}>{t.status === 'revoked' ? `Revoked ${ago(t.revokedAt)}` : t.status === 'expired' ? `Expired ${ago(t.expiresAt)}` : fullDate(t.expiresAt)}</span> },
            { id: 'lastUsed', header: 'Last used', showFrom: 'lg', className: 'text-muted-foreground', cell: (t) => (
              <div>
                <TimeAgo date={t.lastUsedAt} fallback="Never" className="block" />
                {t.lastUsedIp && <div className="font-mono text-xs">{t.lastUsedIp}</div>}
              </div>
            ) },
            { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', cell: (t) => (t.status !== 'revoked' ? <Button variant="ghost" size="icon-sm" aria-label={`Revoke ${t.label}`} title="Revoke" onClick={() => revoke(t)} data-testid="instance-token-revoke"><Trash2 /></Button> : null) },
          ] satisfies Column<InstanceToken>[]} />
      </div>
      {q.data && <NewInstanceTokenDialog open={open} onOpenChange={setOpen} view={q.data} onCreated={() => qc.invalidateQueries({ queryKey: KEY })} />}
    </>
  )
}

function NewInstanceTokenDialog({ open, onOpenChange, view, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; view: TokensView; onCreated: () => void }) {
  const orgs = useOrganizations()
  const [label, setLabel] = useState('')
  const [description, setDescription] = useState('')
  const [scope, setScope] = useState<Scope>('read')
  const [days, setDays] = useState(String(view.defaultDays))
  const [allOrgs, setAllOrgs] = useState(true)
  const [chosen, setChosen] = useState<string[]>([])
  // C15: the read scope's types: every type plus named private ones ("*"), everything, or only the named types.
  const [reads, setReads] = useState<'public' | 'all' | 'some'>('public')
  const [typeNames, setTypeNames] = useState('')
  const [ips, setIps] = useState('')
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState<Created | null>(null)
  const stepUp = useStepUpRetry() // TES-596: a new instance token asks "Confirm it's you"
  const reset = () => { setCreated(null); setLabel(''); setDescription(''); setScope('read'); setDays(String(view.defaultDays)); setAllOrgs(true); setChosen([]); setReads('public'); setTypeNames(''); setIps('') }
  const close = (o: boolean) => { if (!o) reset(); onOpenChange(o) }
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!allOrgs && !chosen.length) { toast.error('Pick at least one organization, or keep every organization'); return }
    setBusy(true)
    try {
      const names = listOf(typeNames)
      if (scope === 'read' && reads === 'some' && !names.length) { toast.error('Name at least one type, or let it read every type'); setBusy(false); return }
      const types = { read: reads === 'all' ? null : reads === 'some' ? names : ['*', ...names] }
      const allowed = listOf(ips)
      const body = {
        scope, expiresInDays: Number(days), label: label.trim() || undefined, description: description.trim() || undefined,
        ...(allOrgs ? {} : { organizations: chosen }), ...(scope === 'read' ? { types } : {}), ...(allowed.length ? { allowedIps: allowed } : {}),
      }
      const r = await stepUp.run({ action: 'instance-token', title: 'Create this instance token?', description: 'It is a credential for the whole server until it expires or is revoked.', confirmLabel: 'Create token' },
        (proof) => api<Created>(T, { body: { ...body, ...proof } }))
      if (!r) return
      setCreated(r); onCreated()
    } catch (err) { toastError(err) } finally { setBusy(false) }
  }
  return (
    <>
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        {!created ? (
          <form className="space-y-6" onSubmit={submit} data-testid="instance-token-form">
            <DialogHeader><DialogTitle>New instance token</DialogTitle><DialogDescription>A service credential for the whole server. Give it the narrowest scope and the shortest life that works.</DialogDescription></DialogHeader>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2"><Label htmlFor="itk-label">Name</Label><Input id="itk-label" autoFocus value={label} maxLength={200} onChange={(e) => setLabel(e.target.value)} placeholder="Search indexer" /></div>
              <div className="space-y-2">
                <Label htmlFor="itk-expiry">Expires after</Label>
                <Select value={days} onValueChange={setDays}>
                  <SelectTrigger id="itk-expiry" className="w-full" data-testid="instance-token-expiry"><SelectValue /></SelectTrigger>
                  <SelectContent>{EXPIRY.filter((d) => d <= view.maxDays).map((d) => <SelectItem key={d} value={String(d)}>{d === 365 ? '1 year' : `${d} days`}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2"><Label htmlFor="itk-desc">Description <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Textarea id="itk-desc" rows={2} maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What it is for and who holds it" /></div>
            <fieldset className="space-y-2"><legend className="mb-2 text-sm font-medium">Scope</legend>
              <RadioGroup value={scope} onValueChange={(v) => setScope(v as Scope)} aria-label="Token scope" className="gap-2" data-testid="instance-token-scope">
                {SCOPES.map((s) => <OptionCard key={s.scope} value={s.scope} id={`itk-${s.scope}`} title={s.title} use={s.use} />)}
              </RadioGroup>
            </fieldset>
            {orgs.supported && orgs.orgs.length > 0 && (
              <fieldset className="space-y-2"><legend className="mb-2 text-sm font-medium">Organizations</legend>
                <label className="flex items-center gap-2 text-sm"><Checkbox checked={allOrgs} onCheckedChange={(v) => setAllOrgs(v === true)} />Every organization, now and later</label>
                {!allOrgs && (
                  <div className="grid gap-2 rounded-lg border p-3 sm:grid-cols-2" data-testid="instance-token-orgs">
                    {orgs.orgs.map((o) => (
                      <label key={o.id} className="flex min-w-0 items-center gap-2 text-sm">
                        <Checkbox checked={chosen.includes(o.id)} onCheckedChange={(v) => setChosen((c) => (v === true ? [...c, o.id] : c.filter((x) => x !== o.id)))} />
                        <span className="truncate">{o.name}</span>
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
            )}
            {scope === 'read' && (
              <fieldset className="space-y-2" data-testid="instance-token-types">
                <legend className="text-sm font-medium">Document types</legend>
                <RadioGroup value={reads} onValueChange={(v) => setReads(v as typeof reads)} className="gap-2">
                  <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="public" id="itk-reads-public" />Every type, without private content</label>
                  <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="some" id="itk-reads-some" />Only these types</label>
                  <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="all" id="itk-reads-all" />Everything, private content included</label>
                </RadioGroup>
                {reads !== 'all' && (
                  <div className="space-y-2"><Label htmlFor="itk-types">{reads === 'some' ? 'Types it reads' : 'Private types it also reads'} {reads === 'public' && <span className="font-normal text-muted-foreground">(optional)</span>}</Label>
                    <Input id="itk-types" value={typeNames} onChange={(e) => setTypeNames(e.target.value)} placeholder={reads === 'some' ? 'post, author' : 'lead, note'} />
                    <p className="text-xs text-muted-foreground">{reads === 'some' ? 'It reads these types in full, private documents included, and nothing else.' : 'Private content (form submissions, private documents) stays hidden unless its type is named here.'}</p></div>
                )}
              </fieldset>
            )}
            <div className="space-y-2"><Label htmlFor="itk-ips">Allowed addresses <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Textarea id="itk-ips" rows={2} className="font-mono text-sm" value={ips} onChange={(e) => setIps(e.target.value)} placeholder="203.0.113.7, 10.0.0.0/8" />
              <p className="text-xs text-muted-foreground">IP addresses or CIDR ranges the token may be used from. Empty: any address.</p></div>
            <DialogFooter><Button type="button" variant="outline" onClick={() => close(false)}>Cancel</Button><Button disabled={busy} data-testid="instance-token-create">{busy && <Loader2 className="animate-spin" />}Create token</Button></DialogFooter>
          </form>
        ) : (
          <TokenCreatedView description={<>{created.token.label} · {SCOPES.find((s) => s.scope === created.token.scope)?.title} · expires {fullDate(created.token.expiresAt)}</>}
            secret={created.secret} mcp={created.mcp?.claudeCode} onDone={() => close(false)} testId="instance-token-created" secretTestId="instance-token-secret" doneTestId="instance-token-done" />
        )}
      </DialogContent>
    </Dialog>
    {stepUp.dialog}
    </>
  )
}

/** What an instance token is, its two scopes and which token fits which job (explain it on the page). */
function AboutInstanceTokens() {
  const icons: Record<Scope, typeof Activity> = { read: BookOpen, ops: Activity }
  const jobs: { job: string; token: string; where: string; to?: string }[] = [
    { job: 'One website reads its content', token: 'Project token', where: 'Project › Settings › API › Tokens' },
    { job: 'An AI agent works for you', token: 'Personal agent token', where: 'Account › Connections', to: '/account/connections' },
    { job: 'A tool for one organization', token: 'Organization token', where: 'Organization › Tokens & connections' },
    { job: 'A service across every project, or the server itself', token: 'Instance token', where: 'here' },
  ]
  return (
    <section className="mb-6 space-y-4 rounded-xl border bg-muted/30 p-4 sm:p-5" aria-labelledby="about-instance-tokens" data-testid="instance-tokens-about">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl space-y-1">
          <h2 id="about-instance-tokens" className="font-medium">What is an instance token?</h2>
          <p className="text-sm text-muted-foreground">
            A key for a service, not for a person. It reaches every project on this server (or the organizations you pick) and has one of two scopes. It never writes, and only an instance admin can create one.
          </p>
        </div>
        <Button variant="ghost" size="sm" asChild><Link to="/help/guides/access-control/tokens#instance-tokens">Read the guide<ArrowUpRight /></Link></Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {SCOPES.map((s) => { const Icon = icons[s.scope]; return (
          <div key={s.scope} className="rounded-lg border bg-background p-3">
            <div className="mb-1 flex items-center gap-2 text-sm font-medium"><Icon className="size-4 text-muted-foreground" aria-hidden="true" />{s.title}<Badge variant="outline" className="font-mono text-[11px]">{s.scope}</Badge></div>
            <p className="text-sm text-muted-foreground">{s.use}</p>
          </div>
        ) })}
      </div>
      <div>
        <h3 className="mb-2 text-sm font-medium">Which token do I need?</h3>
        <ul className="divide-y rounded-lg border bg-background text-sm">
          {jobs.map((j) => (
            <li key={j.token} className="flex flex-col gap-0.5 px-3 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <span>{j.job}</span>
              <span className="text-muted-foreground"><span className="font-medium text-foreground">{j.token}</span> · {j.to ? <Link to={j.to} className="underline underline-offset-2 hover:text-foreground">{j.where}</Link> : j.where}</span>
            </li>
          ))}
        </ul>
      </div>
      <p className="flex items-start gap-2 text-xs text-muted-foreground">
        <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        Every instance token expires (at most a year), can be limited to IP addresses and organizations, shows its secret only once and stops working the moment you revoke it. Private content needs an explicit grant.
      </p>
    </section>
  )
}

