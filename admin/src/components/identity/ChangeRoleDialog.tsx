// Changing a member's role: never in place in the Members list. The row's ⋯ menu and the member's
// page open ChangeRoleDialog (the person, the current role, a role picker with each role's short description, Save and
// Cancel); the bulk bar's Change role… uses the same picker in its preview dialog (Members.tsx). The server's checks stay
// what they are (PATCH /v1/projects/:pid/members/:uid: admin, only owners change owners or grant owner, the last owner,
// organization roles of the project's organization, the step-up for roles that administer).
import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { useProjectRoles } from '@/lib/queries'
import type { Me, Role } from '@/lib/types'
import { roleBody, type CustomRole, type MemberRow } from '@/lib/identity'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { UserAvatar } from '@/components/app/UserAvatar'
import { useAdminRoleStepUp } from '@/components/identity/StepUp'
import { RoleSourceBadge, roleTitle } from '@/components/identity/roles'
import { toastError } from '@/lib/toast'

export const ROLE_DESC: Record<Role, string> = {
  owner: 'Everything, including deleting the project and managing owners',
  admin: 'Settings, datasets, members, tokens and webhooks',
  developer: 'Everything an editor does, plus the schema and the optional modules (automations, analytics, email, firewall); no members or tokens',
  editor: 'Create, edit and publish content; upload assets',
  contributor: 'Create and edit drafts and upload assets; cannot publish',
  viewer: 'Read-only access',
}

/**
 * Built-in, project and (feat/org-roles) organization roles of the project, as select options (value = built-in name
 * or custom role id: rol_… project, orl_… organization). Only owners are offered `owner`.
 */
export function useRoleOptions() {
  const p = useProject()
  // The cache entry ['roles', pid] holds the whole GET /roles answer, the same shape RolesSettings stores under that key.
  const q = useProjectRoles(p.pid)
  const builtin: Role[] = p.role === 'owner' ? ['owner', 'admin', 'developer', 'editor', 'contributor', 'viewer'] : ['admin', 'developer', 'editor', 'contributor', 'viewer']
  const custom = (q.data?.roles ?? []).map((r) => ({ ...r, source: 'project' as const }))
  const organization = (q.data?.organizationRoles ?? []).map((r) => ({ ...r, source: 'organization' as const }))
  const all: CustomRole[] = [...custom, ...organization]
  const find = (v: string) => all.find((r) => r.id === v)
  return {
    builtin, custom, organization, all, find,
    label: (v: string) => find(v)?.name ?? roleTitle(v),
    /** The role's short description: the built-in text, a custom role's own, or what kind of role it is. */
    describe: (v: string) => (ROLE_DESC as Record<string, string>)[v] ?? (find(v) ? find(v)!.description || (find(v)!.source === 'organization' ? 'A role of the organization' : 'A role of this project') : ''),
  }
}
export type RoleOptions = ReturnType<typeof useRoleOptions>

/** Whether the signed-in person may change this member's role (the server checks it again). */
export function canChangeRole(p: { role: string | null; can: (perm: string) => boolean }, me: Me | null | undefined, m: Pick<MemberRow, 'id' | 'role' | 'roleId'>) {
  return p.can('admin') && m.id !== me?.user.id && !(m.role === 'owner' && !m.roleId && p.role !== 'owner')
}

/** A role select whose options show each role's name over its short description. */
export function RolePicker({ value, onChange, label, roles, id, className }: { value: string; onChange: (v: string) => void; label: string; roles: RoleOptions; id?: string; className?: string }) {
  const item = (v: string, name: string, capitalize?: boolean) => (
    <SelectItem key={v} value={v} className="items-start py-2">
      <span className="flex min-w-0 flex-col items-start gap-0.5">
        <span className={capitalize ? 'font-medium whitespace-nowrap capitalize' : 'font-medium whitespace-nowrap'}>{name}</span>
        {roles.describe(v) && <span className="text-xs whitespace-normal text-muted-foreground">{roles.describe(v)}</span>}
      </span>
    </SelectItem>
  )
  const known = roles.builtin.includes(value as Role) || roles.all.some((r) => r.id === value)
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} className={className ?? 'w-full'} aria-label={label} data-testid="role-picker"><SelectValue><span className="truncate">{roles.label(value)}</span></SelectValue></SelectTrigger>
      <SelectContent className="max-w-[min(28rem,calc(100vw-2rem))]">
        {!known && value && <SelectItem value={value}>{roles.label(value)}</SelectItem>}
        <SelectGroup><SelectLabel>Built-in</SelectLabel>{roles.builtin.map((r) => item(r, r, true))}</SelectGroup>
        {roles.custom.length > 0 && <><SelectSeparator /><SelectGroup><SelectLabel>Project roles</SelectLabel>{roles.custom.map((r) => item(r.id, r.name))}</SelectGroup></>}
        {roles.organization.length > 0 && <><SelectSeparator /><SelectGroup><SelectLabel>Organization roles</SelectLabel>{roles.organization.map((r) => item(r.id, r.name))}</SelectGroup></>}
      </SelectContent>
    </Select>
  )
}

type Target = Pick<MemberRow, 'id' | 'name' | 'email' | 'role' | 'roleId' | 'roleName' | 'roleSource'>

/** One member's role: the person, the current role, the picker; Save asks the server (and a step-up when it wants one). */
export function ChangeRoleDialog({ member, open, onOpenChange, onDone, avatar }: { member: Target | null; open: boolean; onOpenChange: (o: boolean) => void; onDone?: () => void; avatar?: string | null }) {
  const p = useProject()
  const roles = useRoleOptions()
  const stepUp = useAdminRoleStepUp()
  const current = member ? member.roleId ?? member.role : ''
  const [role, setRole] = useState(current)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) setRole(current) }, [open, current])
  const save = async () => {
    if (!member || role === current) return
    setBusy(true)
    try {
      const r = await stepUp.run((proof) => p.papi.send(`/members/${member.id}`, { method: 'PATCH', body: { ...roleBody(role), ...proof } }))
      if (r === undefined) return
      toast.success(`${member.name || member.email} is now ${roles.label(role)}`)
      onDone?.()
      onOpenChange(false)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <>
      {stepUp.dialog}
      <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o) }}>
        <DialogContent className="sm:max-w-md" data-testid="change-role-dialog">
          <DialogHeader>
            <DialogTitle>Change role</DialogTitle>
            <DialogDescription>What this person may do in {p.project.name}.</DialogDescription>
          </DialogHeader>
          {member && (
            <form id="change-role-form" className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save() }}>
              <div className="flex min-w-0 items-center gap-3 rounded-lg border bg-muted/30 p-3">
                <UserAvatar name={member.name} email={member.email} src={avatar} className="size-9" fallbackClassName="text-xs" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{member.name || member.email}</div>
                  <div className="truncate text-xs text-muted-foreground">{member.email}</div>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1 text-right">
                  <span className="text-[11px] text-muted-foreground">Current role</span>
                  <span className="text-sm font-medium whitespace-nowrap" data-testid="change-role-current">{member.roleName ?? roleTitle(member.role)}</span>
                  {member.roleSource === 'organization' && <RoleSourceBadge source="organization" />}
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="change-role-select">New role</Label>
                <RolePicker id="change-role-select" value={role} onChange={setRole} label="New role" roles={roles} />
                {roles.describe(role) && <p className="text-xs text-muted-foreground" data-testid="change-role-description">{roles.describe(role)}</p>}
              </div>
            </form>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
            <Button type="submit" form="change-role-form" disabled={busy || !member || role === current} data-testid="change-role-save">{busy && <Loader2 className="animate-spin" />}Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
