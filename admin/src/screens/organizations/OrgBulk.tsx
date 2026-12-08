// feat/org-roles: the organization's bulk tools on Organization settings › Members. "Set role in projects…" gives the
// selected people one role (built-in or organization role) in all or some of the organization's projects, previewed
// per project (PATCH /v1/organizations/:oid/members, dryRun) and applied in one request: each project changes completely
// or not at all. The invitation dialog takes a pasted list too, with a role in chosen projects (POST …/members, emails).
import { useAdminRoleStepUp } from '@/components/identity/StepUp' // TES-596 (third review)
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { orgApi, orgKeys, quotaMessage, ORG_ROLES, ORG_ROLE_INFO, type InviteMemberResult, type OrgMember, type OrgRole } from '@/lib/organizations'
import { describeError } from '@/lib/api'
import { QuotaAlert } from '@/components/organizations/QuotaAlert'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { parseEmailList, MAX_BULK_INVITES, type BulkInviteResult, type MemberPlan } from '@/lib/identity'
import { useAuth } from '@/lib/auth'
import { BulkPreviewDialog, EmailListField, InvitePreviewList, RoleOptionItems, sendable } from '@/components/identity/roles'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CodeBlock, ErrorState } from '@/components/app/common'
import { toastError } from '@/lib/toast'
import { useOrg } from './context'

/** Built-in project roles an organization-wide change may give (owner: the superadmin only; the server checks it per project). */
const builtinFor = (superadmin: boolean) => [...(superadmin ? ['owner'] : []), 'admin', 'developer', 'editor', 'contributor', 'viewer']

/** Pick all projects, or some of them (the organization's active projects). */
function ProjectPicker({ all, onAll, value, onChange, idPrefix }: { all: boolean; onAll: (v: boolean) => void; value: string[]; onChange: (v: string[]) => void; idPrefix: string }) {
  const { oid } = useOrg()
  const q = useQuery({ queryKey: orgKeys.projects(oid), queryFn: () => orgApi.projects(oid) })
  const projects = (q.data ?? []).filter((p) => !p.archivedAt)
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="text-sm font-medium">Projects</legend>
      <RadioGroup value={all ? 'all' : 'some'} onValueChange={(v) => onAll(v === 'all')} className="flex flex-wrap gap-x-4 gap-y-2">
        <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="all" id={`${idPrefix}-all`} />All projects{q.data ? ` (${projects.length})` : ''}</label>
        <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="some" id={`${idPrefix}-some`} />Choose projects</label>
      </RadioGroup>
      {!all && (q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading ? <Skeleton className="h-20 rounded-lg" /> : projects.length === 0 ? <p className="text-sm text-muted-foreground">The organization has no active projects.</p> : (
        <div className="grid max-h-44 grid-cols-1 gap-2 overflow-y-auto rounded-lg border p-3 sm:grid-cols-2" role="group" aria-label="Projects">
          {projects.map((p) => (
            <label key={p.id} className="flex min-w-0 items-center gap-2 text-sm">
              <Checkbox checked={value.includes(p.id)} onCheckedChange={(c) => onChange(c === true ? [...new Set([...value, p.id])] : value.filter((x) => x !== p.id))} data-project={p.id} />
              <span className="truncate">{p.name}</span>
            </label>
          ))}
        </div>
      ))}
    </fieldset>
  )
}

/** The project role select of the organization's bulk tools: built-in roles and the organization's roles. */
function OrgProjectRoleSelect({ id, value, onChange, owner }: { id: string; value: string; onChange: (v: string) => void; owner: boolean }) {
  const { oid } = useOrg()
  const roles = useQuery({ queryKey: orgKeys.roles(oid), queryFn: () => orgApi.roles(oid) })
  const org = roles.data?.roles ?? []
  const label = org.find((r) => r.id === value)?.name ?? value.charAt(0).toUpperCase() + value.slice(1)
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} className="w-full"><SelectValue>{label}</SelectValue></SelectTrigger>
      <SelectContent><RoleOptionItems builtin={builtinFor(owner)} organization={org} /></SelectContent>
    </Select>
  )
}

/** Set role in projects…: the selected people, one role, all or some projects; a per-project preview, then one request. */
export function SetRoleInProjects({ open, onOpenChange, people, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; people: OrgMember[]; onDone: () => void }) {
  const { oid } = useOrg()
  const { me } = useAuth()
  const [all, setAll] = useState(true)
  const [projects, setProjects] = useState<string[]>([])
  const [role, setRole] = useState('editor')
  const [plans, setPlans] = useState<MemberPlan[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const target = all ? 'all' as const : projects
  const body = (dryRun: boolean) => ({ userIds: people.map((m) => m.userId), projectIds: target, role, dryRun })
  const preview = async () => {
    if (!all && !projects.length) { setPlans([]); return }
    setLoading(true); setError(null)
    try { setPlans((await orgApi.bulkMembers(oid, body(true))).results) } catch (e) { setError(e) } finally { setLoading(false) }
  }
  const key = open ? `${all}:${projects.join(',')}:${role}:${people.map((m) => m.userId).join(',')}` : null
  useEffect(() => { setPlans(null); if (key) void preview() }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const stepUp = useAdminRoleStepUp() // TES-596 (third review)
  const apply = async () => {
    setBusy(true)
    try {
      const r = await stepUp.run((proof) => orgApi.bulkMembers(oid, { ...body(false), ...proof }))
      if (!r) return
      if (r.summary.failed) toast.warning(`Applied in ${r.summary.ok} of ${r.summary.projects} projects`, { description: 'The others were blocked and did not change (see the preview).' })
      else toast.success(`Role set in ${r.summary.ok} project${r.summary.ok === 1 ? '' : 's'}`)
      onDone(); onOpenChange(false)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <>
    {stepUp.dialog}
    <BulkPreviewDialog open={open} onOpenChange={onOpenChange} plans={plans} loading={loading} error={error} onRetry={preview} busy={busy} onConfirm={apply}
      title={`Set the role of ${people.length} ${people.length === 1 ? 'person' : 'people'} in projects`}
      description="People not yet in a project join it. Each project changes completely or not at all. Nothing has changed yet." confirmLabel="Apply">
      <div className="space-y-4">
        <ProjectPicker all={all} onAll={setAll} value={projects} onChange={setProjects} idPrefix="bulk-org-projects" />
        <div className="space-y-2"><Label htmlFor="bulk-org-role">Role in these projects</Label><OrgProjectRoleSelect id="bulk-org-role" value={role} onChange={setRole} owner={!!me?.user.isInstanceAdmin} /></div>
        {!all && !projects.length && <p className="text-sm text-muted-foreground">Pick at least one project.</p>}
      </div>
    </BulkPreviewDialog>
    </>
  )
}

/**
 * Invite to the organization: one address or a pasted list, an organization role, and optionally a role in some of
 * its projects. Several addresses (or projects) are previewed per address first, then sent in one request.
 */
export function OrgInviteDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const { oid, org } = useOrg()
  const [emails, setEmails] = useState('')
  const [role, setRole] = useState<OrgRole>('member')
  const [withProjects, setWithProjects] = useState(false)
  const [all, setAll] = useState(false)
  const [projects, setProjects] = useState<string[]>([])
  const [projectRole, setProjectRole] = useState('editor')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<BulkInviteResult | null>(null)
  const [sent, setSent] = useState<BulkInviteResult | null>(null)
  const [single, setSingle] = useState<InviteMemberResult | null>(null)
  const [error, setError] = useState<unknown>(null)
  const list = parseEmailList(emails)
  const close = (o: boolean) => { if (!o) { setEmails(''); setRole('member'); setWithProjects(false); setProjects([]); setPreview(null); setSent(null); setSingle(null); setError(null) } onOpenChange(o) }
  /** One address and no projects: the single invitation (an existing user joins at once), as before bulk invitations. */
  const stepUp = useAdminRoleStepUp() // TES-596 (third review)
  const inviteOne = async () => {
    setBusy(true); setError(null)
    try {
      const r = await stepUp.run((proof) => orgApi.invite(oid, list[0], role, proof))
      if (!r) return
      onDone()
      if (r.inviteUrl) setSingle(r) // the server sends the link only when the email may not arrive
      else { toast.success(r.member ? `${list[0]} joined ${org.name}` : `Invitation sent to ${list[0]}`); close(false) }
    } catch (e) { setError(e) } finally { setBusy(false) }
  }
  const body = (dryRun: boolean) => ({ emails: list, role, dryRun, ...(withProjects ? { projectIds: all ? 'all' as const : projects, projectRole } : {}) })
  const run = async (dryRun: boolean) => {
    setBusy(true)
    try {
      const r = dryRun ? await orgApi.bulkInvite(oid, body(true)) : await stepUp.run((proof) => orgApi.bulkInvite(oid, { ...body(false), ...proof }))
      if (!r) return
      if (dryRun) setPreview(r)
      else { setSent(r); setPreview(null); onDone(); if (!r.results.some((l) => l.inviteUrl)) { toast.success(`${(r.summary.sent ?? 0) + (r.summary.added ?? 0)} ${(r.summary.sent ?? 0) + (r.summary.added ?? 0) === 1 ? 'person' : 'people'} invited to ${org.name}`); close(false) } }
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const links = (sent?.results ?? []).filter((l) => l.inviteUrl)
  const projectsOk = !withProjects || all || projects.length > 0
  return (
    <>
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg" data-testid="org-invite-dialog">
        {single ? (
          <div className="space-y-5">
            <DialogHeader><DialogTitle>Invitation created</DialogTitle><DialogDescription>{single.emailSent ? 'This server does not deliver email' : 'The email could not be sent'}. Send {single.invitation?.email ?? 'them'} this link yourself.</DialogDescription></DialogHeader>
            <CodeBlock label="Invitation link" code={single.inviteUrl!} />
            <DialogFooter><Button onClick={() => close(false)}>Done</Button></DialogFooter>
          </div>
        ) : sent ? (
          <div className="space-y-5">
            <DialogHeader><DialogTitle>Invitations created</DialogTitle><DialogDescription>This server does not deliver email, or some emails failed: send these links yourself.</DialogDescription></DialogHeader>
            <InvitePreviewList lines={sent.results} done />
            {links.map((l) => <div key={l.email} className="space-y-1"><div className="text-xs font-medium">{l.email}</div><CodeBlock code={l.inviteUrl!} /></div>)}
            <DialogFooter><Button onClick={() => close(false)}>Done</Button></DialogFooter>
          </div>
        ) : preview ? (
          <div className="space-y-5">
            <DialogHeader><DialogTitle>Invite {sendable(preview.results)} of {preview.results.length} to {org.name}</DialogTitle>
              <DialogDescription>As {ORG_ROLE_INFO[role].title.toLowerCase()}{preview.projects?.length ? `, with ${preview.projects[0].role} in ${preview.projects.length} project${preview.projects.length === 1 ? '' : 's'}` : ''}. People with an account the organization knows join at once; the others get an email.</DialogDescription></DialogHeader>
            <InvitePreviewList lines={preview.results} />
            <DialogFooter><Button type="button" variant="outline" onClick={() => setPreview(null)}>Back</Button><Button onClick={() => run(false)} disabled={busy || !sendable(preview.results)} data-testid="org-invite-send">{busy && <Loader2 className="animate-spin" />}Invite {sendable(preview.results)}</Button></DialogFooter>
          </div>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); if (list.length === 1 && !withProjects) inviteOne(); else run(true) }} className="space-y-5">
            <DialogHeader><DialogTitle>Invite to {org.name}</DialogTitle><DialogDescription>One address or a pasted list. You see what happens to each address before anything is sent.</DialogDescription></DialogHeader>
            <EmailListField id="org-invite-email" value={emails} onChange={setEmails} autoFocus />
            <fieldset className="space-y-2"><legend className="mb-2 text-sm font-medium">Organization role</legend>
              <RadioGroup value={role} onValueChange={(v) => setRole(v as OrgRole)} aria-label="Organization role" className="gap-2">
                {ORG_ROLES.map((r) => (
                  <label key={r} htmlFor={`org-invite-role-${r}`} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-[[data-state=checked]]:border-foreground/30 has-[[data-state=checked]]:bg-muted/40">
                    <RadioGroupItem value={r} id={`org-invite-role-${r}`} className="mt-0.5" />
                    <span className="space-y-0.5"><span className="block text-sm font-medium">{ORG_ROLE_INFO[r].title}</span><span className="block text-sm text-muted-foreground">{ORG_ROLE_INFO[r].description}</span></span>
                  </label>
                ))}
              </RadioGroup>
            </fieldset>
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={withProjects} onCheckedChange={(c) => setWithProjects(c === true)} id="org-invite-projects" />Also give them a role in projects</label>
            {withProjects && (
              <div className="space-y-4 rounded-lg border p-3">
                <ProjectPicker all={all} onAll={setAll} value={projects} onChange={setProjects} idPrefix="org-invite-projects" />
                <div className="space-y-2"><Label htmlFor="org-invite-project-role">Role in these projects</Label><OrgProjectRoleSelect id="org-invite-project-role" value={projectRole} onChange={setProjectRole} owner={false} /></div>
              </div>
            )}
            {quotaMessage(error) ? <QuotaAlert error={error} /> : error ? <Alert variant="destructive"><AlertTitle>{describeError(error).title}</AlertTitle>{describeError(error).description && <AlertDescription>{describeError(error).description}</AlertDescription>}</Alert> : null}
            <DialogFooter><Button type="button" variant="outline" onClick={() => close(false)}>Cancel</Button>
              <Button disabled={busy || !list.length || list.length > MAX_BULK_INVITES || !projectsOk} data-testid="org-invite-submit">{busy && <Loader2 className="animate-spin" />}{list.length === 1 && !withProjects ? 'Send invitation' : `Preview${list.length > 1 ? ` ${list.length} invitations` : ''}`}</Button></DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
    {stepUp.dialog}
    </>
  )
}
