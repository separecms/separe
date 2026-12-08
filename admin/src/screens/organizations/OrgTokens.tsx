// TES-517 (B13): Organization › Tokens & connections (administrators): the organization's tokens and, below them, the agents
// people connected with their own account (OrgAgentAccess, TES-446). One page for every credential that reaches the
// organization; "Connect an agent" opens the shared dialog.
// 0.18 (WS-O2): organization tokens. Organization tokens are the agents' "master token" for one
// organization: with the Administrator or Developer role they create and manage projects only inside it. The secret is
// shown once, with the MCP command (the 0.17 token dialog pattern of Settings › API › Tokens). 0.20 (WS-V): an optional
// agent policy ("Require approval", the PolicyEditor of project tokens) on creation and later.
import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, KeyRound, Loader2, Plus, ShieldCheck, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { orgApi, orgKeys, type OrgToken, type OrgTokenCreated } from '@/lib/organizations'
import type { AgentPolicy } from '@/lib/agent'
import { PolicyEditor } from '@/components/agent/PolicyEditor'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { RadioGroup } from '@/components/ui/radio-group'
import { Switch } from '@/components/ui/switch'
import { DataTable, type Column } from '@/components/app/data-table'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { ConnectAgentDialog, mcpSnippets } from '@/components/agent/ConnectAgentDialog'
import { OrgAgentAccess } from './OrgAgentAccess'
import { SettingsHeader } from '@/screens/settings/shared'
import { toastError } from '@/lib/toast'
import { useOrg } from './context'
import { TimeAgo } from '@/components/app/TimeAgo'
import { OptionCard, TokenCreatedView, TokenName } from '@/components/access/TokenParts'
import { useStepUpRetry } from '@/components/identity/StepUp' // TES-596 (review)

export const ORG_TOKEN_ROLES: { role: OrgToken['role']; title: string; use: string }[] = [
  { role: 'developer', title: 'Developer', use: 'Creates projects in this organization and works in them: an agent that sets up new websites.' },
  { role: 'administrator', title: 'Administrator', use: 'Everything an administrator does here: members, projects, transfers out, tokens, modules.' },
]

export function OrgTokens() {
  const { oid, org, canManage } = useOrg()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: orgKeys.tokens(oid), queryFn: () => orgApi.tokens(oid) })
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<OrgToken | null>(null)
  const revoke = async (t: OrgToken) => {
    if (!(await confirmDialog({ title: `Revoke “${t.label}”?`, description: 'Agents using this token stop working immediately.', confirmLabel: 'Revoke token', destructive: true }))) return
    try { await orgApi.revokeToken(oid, t.id); toast.success('Token revoked'); qc.invalidateQueries({ queryKey: orgKeys.tokens(oid) }) } catch (e) { toastError(e) }
  }
  const columns: Column<OrgToken>[] = [
    { id: 'label', header: 'Token', cell: (t) => <TokenName label={t.label} prefix={t.prefix} /> },
    { id: 'role', header: 'Role', cell: (t) => <Badge variant={t.role === 'administrator' ? 'outline' : 'secondary'} className={t.role === 'administrator' ? 'border-warning/50 text-warning' : ''}>{ORG_TOKEN_ROLES.find((r) => r.role === t.role)?.title ?? t.role}</Badge> },
    { id: 'policy', header: 'Require approval', showFrom: 'lg', className: 'max-w-64', cell: (t) => <span className={cn('line-clamp-2 text-xs', !t.agentPolicy && 'text-muted-foreground')} data-testid="org-token-policy">{t.policySummary ?? 'Runs every tool its role allows'}</span> },
    { id: 'rate', header: 'Rate limit', showFrom: 'md', className: 'text-xs text-muted-foreground', cell: (t) => <span data-testid="org-token-rate">{t.rateLimit ? `${t.rateLimit.toLocaleString('en-US')}/min` : 'Unlimited'}</span> },
    { id: 'lastUsed', header: 'Last used', showFrom: 'sm', className: 'text-muted-foreground', cell: (t) => <TimeAgo date={t.lastUsedAt} fallback="Never" /> },
    ...(canManage ? [{ id: 'actions', header: <span className="sr-only">Actions</span>, width: '5.5rem', cell: (t: OrgToken) => (
      <div className="flex justify-end gap-1">
        <Button variant="ghost" size="icon-sm" aria-label={`Limits and approval for ${t.label}`} title="Limits and approval" onClick={() => setEditing(t)}><ShieldCheck /></Button>
        <Button variant="ghost" size="icon-sm" aria-label={`Revoke ${t.label}`} onClick={() => revoke(t)}><Trash2 /></Button>
      </div>
    ) } satisfies Column<OrgToken>] : []),
  ]
  return (
    <>
      <SettingsHeader title="Tokens & connections" description={`Every credential that reaches ${org.name}: organization tokens for robots, and the agents people connected with their own account.`}
        actions={<>
          <ConnectAgentDialog><Button variant="outline"><Bot />Connect an agent</Button></ConnectAgentDialog>
          {/* TES-730: while there is no token, the empty state has the one button. */}
          {canManage && !!q.data?.length && <Button onClick={() => setOpen(true)} data-testid="org-new-token"><Plus />New token</Button>}
        </>} />
      <SettingsHeader level={2} title="Organization tokens" description={`For robots that work across ${org.name}: they create and manage projects only inside this organization. Secrets are shown once.`} />
      <div data-testid="org-tokens">
        <DataTable label="Organization tokens" columns={columns} rows={q.data} rowKey={(t) => t.id} maxHeight={null} hidePager
          loading={q.isLoading} error={q.error} onRetry={() => q.refetch()}
          empty={(
            <EmptyState icon={KeyRound} title="No organization tokens yet" action={canManage && <Button onClick={() => setOpen(true)} data-testid="org-new-token"><Plus />Create a token</Button>}>
              Give an agent a Developer token to create and model new projects here. Website tokens belong to a project: Settings › API › Tokens.
            </EmptyState>
          )} />
      </div>
      <OrgAgentAccess />
      <NewOrgTokenDialog open={open} onOpenChange={setOpen} onCreated={() => qc.invalidateQueries({ queryKey: orgKeys.tokens(oid) })} />
      {editing && <OrgTokenPolicyDialog token={editing} onClose={() => setEditing(null)} onSaved={() => qc.invalidateQueries({ queryKey: orgKeys.tokens(oid) })} />}
    </>
  )
}

function NewOrgTokenDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: () => void }) {
  const { oid, org } = useOrg()
  const [label, setLabel] = useState('')
  const [role, setRole] = useState<OrgToken['role']>('developer')
  const [policy, setPolicy] = useState<AgentPolicy | null>(null)
  const rate = useRateLimit(null)
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState<OrgTokenCreated | null>(null)
  const close = (o: boolean) => { if (!o) { setCreated(null); setLabel(''); setRole('developer'); setPolicy(null); rate.reset() } onOpenChange(o) }
  const stepUp = useStepUpRetry() // TES-596 (review): an administrator token asks "Confirm it's you"
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!rate.valid) return
    setBusy(true)
    try {
      const body = { label: label.trim() || `${org.name} agent (${role})`, role, ...(policy?.requireApproval.length ? { policy } : {}), ...(rate.value ? { rateLimit: rate.value } : {}) }
      const r = await stepUp.run({ action: 'admin-token' as const, title: 'Create an administrator token?', confirmLabel: 'Create token', description: 'It can administer until it is revoked, so a person confirms it. The administrators get an email notice.' }, (proof) => orgApi.createToken(oid, { ...body, ...proof }))
      if (!r) return
      setCreated(r); onCreated()
    } catch (err) { toastError(err) } finally { setBusy(false) }
  }
  return (
    <>
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        {!created ? (
          <form className="space-y-6" onSubmit={submit}>
            <DialogHeader><DialogTitle>New organization token</DialogTitle><DialogDescription>It works only inside {org.name}. A token can never do more than you can.</DialogDescription></DialogHeader>
            <div className="space-y-2"><Label htmlFor="org-tok-label">Name</Label><Input id="org-tok-label" autoFocus value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Claude Code (project setup)" /></div>
            <fieldset className="space-y-2"><legend className="mb-2 text-sm font-medium">Role</legend>
              <RadioGroup value={role} onValueChange={(v) => setRole(v as OrgToken['role'])} aria-label="Token role" className="gap-2" data-testid="org-token-role">
                {ORG_TOKEN_ROLES.map((r) => <OptionCard key={r.role} value={r.role} id={`org-tok-${r.role}`} title={r.title} use={r.use} />)}
              </RadioGroup>
            </fieldset>
            <RateLimitField state={rate} idPrefix="org-tok-rate" />
            <div className="space-y-3 border-t pt-5" data-testid="org-token-approval">
              <div><div className="text-sm font-medium">Require approval</div><p className="text-sm text-muted-foreground">These MCP tool calls wait in the project's Tasks until a person approves them. You can change this later.</p></div>
              <PolicyEditor value={policy} onChange={setPolicy} idPrefix="org-tok-pol" />
            </div>
            <DialogFooter><Button type="button" variant="outline" onClick={() => close(false)}>Cancel</Button><Button disabled={busy || !rate.valid} data-testid="org-create-token">{busy && <Loader2 className="animate-spin" />}Create token</Button></DialogFooter>
          </form>
        ) : (
          <TokenCreatedView description={created.token.label} secret={created.secret} mcp={created.mcp?.claudeCode ?? mcpSnippets(created.secret).claudeCode} onDone={() => close(false)} />
        )}
      </DialogContent>
    </Dialog>
    {stepUp.dialog}
    </>
  )
}

/** TES-532: the rate limit of a token (requests per minute, REST and MCP), as Settings › API › Connections edits it. */
function useRateLimit(initial: number | null) {
  const [limited, setLimited] = useState(initial != null)
  const [text, setText] = useState(String(initial ?? 120))
  const n = Number(text)
  const valid = !limited || (Number.isInteger(n) && n >= 1 && n <= 100000)
  return { limited, setLimited, text, setText, valid, value: limited && valid ? n : null, reset: () => { setLimited(false); setText('120') } }
}

function RateLimitField({ state, idPrefix }: { state: ReturnType<typeof useRateLimit>; idPrefix: string }) {
  return (
    <div className="space-y-3 border-t pt-5" data-testid="org-token-rate-limit">
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor={`${idPrefix}-on`} className="flex-col items-start gap-0.5"><span>Rate limit</span><span className="font-normal text-muted-foreground">Requests per minute over REST and MCP, for every project the token reaches; excess requests get HTTP 429.</span></Label>
        <Switch id={`${idPrefix}-on`} checked={state.limited} onCheckedChange={state.setLimited} />
      </div>
      {state.limited && (
        <div className="flex flex-wrap items-center gap-2">
          <Input type="number" min={1} max={100000} value={state.text} onChange={(e) => state.setText(e.target.value)} className="w-32" aria-label="Requests per minute" aria-invalid={!state.valid} />
          <span className="text-sm text-muted-foreground">per minute</span>
          {!state.valid && <span className="w-full text-sm text-destructive">Enter a whole number from 1 to 100,000.</span>}
        </div>
      )}
    </div>
  )
}

/** 0.20 (WS-V): change which MCP tools of an existing organization token wait for a person; TES-532: and its rate limit. */
function OrgTokenPolicyDialog({ token, onClose, onSaved }: { token: OrgToken; onClose: () => void; onSaved: () => void }) {
  const { oid } = useOrg()
  const [policy, setPolicy] = useState<AgentPolicy | null>(token.agentPolicy ?? null)
  const rate = useRateLimit(token.rateLimit ?? null)
  const [busy, setBusy] = useState(false)
  const stepUp = useStepUpRetry() // TES-596 (review): fewer approvals for an administrator token
  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!rate.valid) return
    setBusy(true)
    try {
      const r = await stepUp.run({ action: 'admin-token' as const, title: 'Fewer approvals for this administrator token?', confirmLabel: 'Save', description: 'It can administer until it is revoked, so a person confirms it. The administrators get an email notice.' }, (proof) => orgApi.updateToken(oid, token.id, { policy: policy?.requireApproval.length ? policy : null, rateLimit: rate.value, ...proof }))
      if (!r) return
      toast.success('Token settings saved'); onSaved(); onClose()
    } catch (err) { toastError(err) } finally { setBusy(false) }
  }
  return (
    <>
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <form className="space-y-6" onSubmit={save}>
          <DialogHeader><DialogTitle>Limits and approval for “{token.label}”</DialogTitle><DialogDescription>The rate limit applies to REST and MCP requests. The approval list says which MCP tool calls wait in the Tasks of the project they act in until a person approves them. What the token may do at all is its role.</DialogDescription></DialogHeader>
          <RateLimitField state={rate} idPrefix={`org-rate-${token.id}`} />
          <div className="space-y-3 border-t pt-5">
            <div className="text-sm font-medium">Require approval</div>
            <PolicyEditor value={policy} onChange={setPolicy} idPrefix={`org-pol-${token.id}`} />
          </div>
          <DialogFooter className="sticky -bottom-6 -mx-6 -mb-6 border-t bg-popover px-6 py-4"><Button type="button" variant="outline" onClick={onClose}>Cancel</Button><Button disabled={busy || !rate.valid} data-testid="org-save-policy">{busy && <Loader2 className="animate-spin" />}Save</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    {stepUp.dialog}
    </>
  )
}
