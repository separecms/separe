// TES-446: the Connections part of Organization › Tokens & connections (administrators; TES-517 B13: it was a section of its own). People connect agents with their own account, and one
// connection can span several organizations. Here administrators see every such connection that reaches this
// organization (who, which client, which projects, permissions, last used), revoke it here (it keeps working in the
// person's other organizations), and can turn personal agent access off for the whole organization.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, KeyRound, Link2, Loader2, ShieldOff, Unplug } from 'lucide-react'
import { PermissionBadges } from '@/components/agent/AccessChooser' // TES-791
import { useState } from 'react'
import { toast } from 'sonner'
import { orgAgentApi, type OrgAgentConnection } from '@/lib/agent'
import { orgKeys } from '@/lib/organizations'
import { ago } from '@/lib/time'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { EmptyState, ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { SettingsHeader } from '@/screens/settings/shared'
import { toastError } from '@/lib/toast'
import { useOrg } from './context'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ToneBadge, type Tone } from '@/components/app/ToneBadge'

const KIND: Record<OrgAgentConnection['kind'], { label: string; icon: typeof Bot }> = {
  oauth: { label: 'Connected app', icon: Link2 },
  project_grant: { label: 'Connected app (one project)', icon: Link2 },
  personal_token: { label: 'Personal agent token', icon: KeyRound },
}
const STATUS: Record<OrgAgentConnection['status'], { label: string; tone: Tone }> = {
  active: { label: 'Active', tone: 'ok' },
  revoked: { label: 'Revoked here', tone: 'bad' },
  disabled: { label: 'Off (setting)', tone: 'warn' },
}

export function OrgAgentAccess() {
  const { oid, org, canManage } = useOrg()
  const qc = useQueryClient()
  const key = [...orgKeys.detail(oid), 'agent-connections']
  const q = useQuery({ queryKey: key, queryFn: () => orgAgentApi.list(oid) })
  const [saving, setSaving] = useState(false)
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: key }), qc.invalidateQueries({ queryKey: orgKeys.detail(oid) })])
  const setAllowed = async (allowed: boolean) => {
    if (!allowed && !(await confirmDialog({ title: `Turn off personal agent access in ${org.name}?`, confirmLabel: 'Turn off', destructive: true,
      description: 'Every agent that people connected with their own account stops working in this organization at once. Project tokens and organization tokens keep working.' }))) return
    setSaving(true)
    try { await orgAgentApi.setAllowed(oid, allowed); toast.success(allowed ? 'Personal agent access allowed' : 'Personal agent access turned off'); await refresh() } catch (e) { toastError(e) } finally { setSaving(false) }
  }
  const revoke = async (c: OrgAgentConnection) => {
    const who = c.user.name ?? c.user.email
    if (!(await confirmDialog({ title: `Revoke ${c.client ?? c.label} of ${who}?`, confirmLabel: 'Revoke here', destructive: true,
      description: c.kind === 'project_grant' ? 'The app is disconnected from its project.' : `It stops working in ${org.name}. In ${who}'s other organizations it keeps working.` }))) return
    try { await orgAgentApi.revoke(oid, c.id); toast.success('Connection revoked'); await refresh() } catch (e) { toastError(e) }
  }
  const allowed = q.data?.personalAgentAccess ?? org.settings.personalAgentAccess !== false
  return (
    <>
      <SettingsHeader level={2} title="Connections" description={`Agents that people connected with their own account (Claude Code, Cursor, claude.ai, personal agent tokens) and that reach ${org.name}. Each acts as its person, never with more than their role.`} />
      <div className="flex items-start justify-between gap-4 rounded-xl border bg-card p-4" data-testid="org-agent-setting">
        <Label htmlFor="org-personal-agents" className="flex-col items-start gap-0.5 leading-snug">
          <span>Allow personal agent access</span>
          <span className="font-normal text-muted-foreground">Off: those agents stop working in this organization at once. Project tokens and organization tokens are not affected.</span>
        </Label>
        <div className="flex shrink-0 items-center gap-2">
          {saving && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />}
          <Switch id="org-personal-agents" checked={allowed} disabled={!canManage || saving || q.isLoading} onCheckedChange={setAllowed} />
        </div>
      </div>
      {!allowed && (
        <Alert className="border-amber-500/40 bg-amber-500/5"><ShieldOff className="text-amber-600" /><AlertTitle>Personal agent access is off</AlertTitle>
          <AlertDescription>Agents connected with people's accounts get <code className="font-mono text-xs">personal_agent_access_disabled</code> here. Use project or organization tokens for automation.</AlertDescription></Alert>
      )}
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading ? <div className="space-y-2" aria-busy="true" aria-label="Loading agent connections"><Skeleton className="h-20 rounded-xl" /><Skeleton className="h-20 rounded-xl" /></div>
        : !q.data!.connections.length ? (
          <EmptyState icon={Bot} variant="card" title="No agent connections yet">When someone connects an agent with their account and it reaches this organization, it appears here.</EmptyState>
        ) : (
          <ul className="divide-y rounded-xl border bg-card" data-testid="org-agent-connections">
            {q.data!.connections.map((c) => {
              const k = KIND[c.kind]
              const st = STATUS[c.status]
              return (
                <li key={c.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start" data-testid="org-agent-connection">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-muted"><k.icon className="size-4" aria-hidden /></span>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium"><span className="max-w-full min-w-0 truncate">{c.client ?? c.label}</span>
                      <Badge variant="outline" className="h-5 text-[10px] font-normal">{k.label}</Badge>
                      <ToneBadge tone={st.tone} className="h-5 text-[10px] font-normal">{st.label}</ToneBadge></div>
                    <div className="truncate text-xs text-muted-foreground">{c.user.name ? `${c.user.name} · ` : ''}{c.user.email}</div>
                    <div className="text-xs break-words text-muted-foreground">{c.projects ? c.projects.map((p) => p.name).join(', ') : 'All of their projects here'}{c.permissions ? '' : ' · what their role allows'}</div>
                    {c.permissions && <PermissionBadges perms={c.permissions} />}
                    <div className="text-xs text-muted-foreground">
                      <TimeAgo date={c.lastUsedAt} prefix="Used " fallback="Never used" />
                      {c.expiresAt && <> · <TimeAgo date={c.expiresAt} prefix="expires " /></>}
                      {c.revokedAt && <> · revoked {ago(c.revokedAt)}{c.revokedBy ? ` by ${c.revokedBy}` : ''}</>}
                    </div>
                  </div>
                  {canManage && c.status !== 'revoked' && (
                    <Button size="sm" variant="outline" className="shrink-0" onClick={() => revoke(c)} aria-label={`Revoke ${c.client ?? c.label} of ${c.user.email}`}><Unplug />Revoke</Button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
    </>
  )
}
