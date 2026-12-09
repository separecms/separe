// feat/org-roles: Organization settings › Roles. Custom roles the organization defines once: offered in every project of
// the organization next to the built-in roles and the project's own roles. A role has a name, a description, a
// permission set (never admin) and a type scope by type name (a type a project lacks matches nothing there). Editing
// takes effect in every project at once. Deleting one that is assigned needs a replacement role (the dialog lists the
// projects and people first). Administrators edit; everyone else in the organization reads the roles.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Building2, Loader2, MoreHorizontal, Pencil, Plus, ShieldPlus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError, describeError } from '@/lib/api'
import { orgApi, orgKeys } from '@/lib/organizations'
import { PERMISSION_INFO, type OrgRoleDef } from '@/lib/identity'
import { ANY_TYPE, type TypeScope } from '@/lib/types'
import { TypeScopeFields, allTypes } from '@/components/access/TypeScopeEditor'
import { RoleEditorDialog, roleTitle } from '@/components/identity/roles'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { DataTable, type Column } from '@/components/app/data-table'
import { EmptyState, ErrorState } from '@/components/app/common'
import { ScopeChips } from '@/components/identity/badges'
import { SettingsHeader } from '@/screens/settings/shared'
import { toastError } from '@/lib/toast'
import { useOrg } from './context'

interface Draft { name: string; description: string; permissions: string[]; types: TypeScope }
const fromRole = (r?: OrgRoleDef): Draft => r
  ? { name: r.name, description: r.description, permissions: r.permissions, types: { read: r.types.read, write: r.types.write } }
  : { name: '', description: '', permissions: ['content:read', 'content:write'], types: allTypes(false) }
const permLabel = (id: string) => PERMISSION_INFO.find((x) => x.id === id)?.label ?? id
const used = (r: OrgRoleDef) => [r.members && `${r.members} member${r.members === 1 ? '' : 's'}`, r.projects && `${r.projects} project${r.projects === 1 ? '' : 's'}`, r.invitations && `${r.invitations} invitation${r.invitations === 1 ? '' : 's'}`].filter(Boolean).join(' · ') || 'Not assigned'

export function OrgRoles() {
  const { oid, org, canManage } = useOrg()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: orgKeys.roles(oid), queryFn: () => orgApi.roles(oid) })
  const [editing, setEditing] = useState<OrgRoleDef | 'new' | null>(null)
  const [deleting, setDeleting] = useState<OrgRoleDef | null>(null)
  const reload = () => qc.invalidateQueries({ queryKey: orgKeys.roles(oid) })
  const roles = q.data?.roles ?? []
  const columns: Column<OrgRoleDef>[] = [
    { id: 'role', header: 'Role', cell: (r) => (
      <div className="min-w-0 space-y-1">
        <div className="font-medium [overflow-wrap:anywhere]">{r.name}</div>
        {r.description && <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{r.description}</div>}
        <div className="text-xs text-muted-foreground @2xl:hidden">{r.permissions.length} permissions · {used(r)}</div>
      </div>
    ) },
    { id: 'permissions', header: 'Permissions', showFrom: '2xl', cell: (r) => (
      <div className="flex max-w-xs flex-wrap gap-1">{r.permissions.map((x) => <Badge key={x} variant="secondary" className="h-5 px-1.5 text-[10px] font-normal">{permLabel(x)}</Badge>)}</div>
    ) },
    { id: 'types', header: 'Document types', showFrom: 'lg', cell: (r) => (
      <div className="flex flex-col gap-0.5"><ScopeChips label="Reads" values={r.types.read} empty="All types" none="No types" /><ScopeChips label="Writes" values={r.types.write} empty="All types" none="No types" /></div>
    ) },
    { id: 'used', header: 'Used', showFrom: '2xl', className: 'text-sm text-muted-foreground', cell: (r) => used(r) },
    { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', cell: (r) => canManage && (
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${r.name}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setEditing(r)}><Pencil />Edit</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(r)}><Trash2 />Delete</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    ) },
  ]
  return (
    <>
      <SettingsHeader title="Roles" description={<>Custom roles for every project of {org.name}. Project admins pick them next to the built-in roles and the project's own roles; a change applies in every project at once.</>}
        actions={canManage && <Button onClick={() => setEditing('new')} data-testid="org-role-new"><Plus />New role</Button>} />
      {!canManage && <Alert><Building2 /><AlertTitle>Read-only</AlertTitle><AlertDescription>Organization administrators create and change these roles.</AlertDescription></Alert>}
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading ? <Skeleton className="h-48 rounded-xl" /> : roles.length === 0 ? (
        <EmptyState icon={ShieldPlus} variant="card" title="No organization roles yet" action={canManage && <Button variant="outline" onClick={() => setEditing('new')}><Plus />Create a role</Button>}>
          A role here is offered in every project of the organization, for example a “Client editor” who writes and publishes pages only.
        </EmptyState>
      ) : (
        <DataTable label="Organization roles" testId="org-roles" rows={roles} rowKey={(r) => r.id} columns={columns} maxHeight={null} hidePager
          rowProps={(r) => ({ 'data-testid': 'org-role-row', 'data-role': r.name })} />
      )}
      <p className="text-xs text-muted-foreground">Organization roles never grant admin, have no dataset scope, and a role limited to some document types never creates tokens or invites people. A type a project does not have matches nothing there.</p>
      <RoleDialog oid={oid} role={editing} allowed={q.data?.permissions} onClose={() => setEditing(null)} onSaved={reload} />
      <DeleteRoleDialog oid={oid} role={deleting} roles={roles} onClose={() => setDeleting(null)} onDeleted={reload} />
    </>
  )
}

function RoleDialog({ oid, role, allowed, onClose, onSaved }: { oid: string; role: OrgRoleDef | 'new' | null; allowed?: string[]; onClose: () => void; onSaved: () => void }) {
  const existing = role && role !== 'new' ? role : undefined
  const [d, setD] = useState<Draft>(fromRole())
  const [extra, setExtra] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [key, setKey] = useState<string | null>(null)
  const k = role === null ? null : existing?.id ?? 'new'
  if (k !== key) { setKey(k); setD(fromRole(existing)); setExtra([]) }
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }))
  const writes = d.permissions.some((x) => ['content:write', 'content:publish'].includes(x))
  // No single schema: the types the role names, plus the ones typed here, in the order they came.
  const names = [...new Set([...(d.types.read ?? []), ...(d.types.write ?? []), ...extra].filter((t) => t !== ANY_TYPE))]
  const submit = async () => {
    if (d.types.read !== null && !d.types.read.filter((t) => t !== ANY_TYPE).length) { toast.error('Pick at least one type the role can read'); return }
    setBusy(true)
    try {
      await orgApi.saveRole(oid, existing?.id ?? null, { name: d.name.trim(), description: d.description.trim(), permissions: d.permissions, types: d.types })
      toast.success(existing ? 'Role saved' : `Role “${d.name.trim()}” created`, { description: existing ? 'The change applies in every project of the organization.' : 'Project admins can give it to their members now.' })
      onSaved(); onClose()
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <RoleEditorDialog open={role !== null} onClose={onClose} editing={existing?.name ?? null} title="New organization role"
      description={existing ? `It applies at once to everyone with this role, in every project (${used(existing).toLowerCase()}).` : 'Offered in every project of the organization.'}
      draft={d} onChange={set} allowed={allowed} idPrefix="org-role" placeholders={{ name: 'Client editor', description: "Edits and publishes the client's pages" }} busy={busy} onSubmit={submit}
      testId="org-role-dialog" saveTestId="org-role-save">
      <TypeScopeFields value={d.types} onChange={(types) => set({ types })} credential={false} canWrite={writes} idPrefix="org-role-types"
        types={names.map((name) => ({ name }))} onAddType={(t) => { setExtra((x) => [...x, t]); if (d.types.read !== null) set({ types: { read: [...(d.types.read ?? []), t], write: d.types.write } }) }}
        emptyText="Add the document types the role may read, by name (for example page or post)." />
      <p className="-mt-3 text-xs text-muted-foreground">Projects have their own schemas, so types are named here. A project without one of them simply has nothing of it.</p>
    </RoleEditorDialog>
  )
}

interface InUse { members: number; invitations: number; projects: { id: string; name: string; members: { userId: string; email: string }[] }[] }

/**
 * Delete with a preview: the projects and people that hold the role (from GET …/roles/:id, or the 409 role_in_use the
 * delete answers when someone got it meanwhile). While it is assigned, a replacement role is required.
 */
function DeleteRoleDialog({ oid, role, roles, onClose, onDeleted }: { oid: string; role: OrgRoleDef | null; roles: OrgRoleDef[]; onClose: () => void; onDeleted: () => void }) {
  const detail = useQuery({ queryKey: ['organization', oid, 'role', role?.id], enabled: !!role, queryFn: () => orgApi.role(oid, role!.id) })
  const [conflict, setConflict] = useState<InUse | null>(null)
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState(false)
  const [key, setKey] = useState<string | null>(null)
  if ((role?.id ?? null) !== key) { setKey(role?.id ?? null); setConflict(null); setTo('') }
  const fromDetail: InUse | null = detail.data?.assignments ? {
    members: detail.data.assignments.length, invitations: detail.data.role?.invitations ?? 0,
    projects: [...detail.data.assignments.reduce((m, a) => m.set(a.projectId, { id: a.projectId, name: a.projectName, members: [...(m.get(a.projectId)?.members ?? []), { userId: a.userId, email: a.email }] }), new Map<string, InUse['projects'][number]>()).values()],
  } : null
  const inUse = conflict ?? fromDetail
  const needsReplacement = !!inUse && (inUse.members > 0 || inUse.invitations > 0)
  const others = roles.filter((r) => r.id !== role?.id)
  const remove = async () => {
    if (!role) return
    setBusy(true)
    try {
      const r = await orgApi.deleteRole(oid, role.id, needsReplacement ? to : undefined)
      toast.success(`Role “${role.name}” deleted`, { description: r.moved ? `${r.moved} member${r.moved === 1 ? '' : 's'} moved to ${others.find((x) => x.id === to)?.name ?? roleTitle(to)}.` : undefined })
      onDeleted(); onClose()
    } catch (e) {
      if (e instanceof ApiError && e.code === 'role_in_use') setConflict(e.details as InUse)
      else toastError(e)
    } finally { setBusy(false) }
  }
  const err = detail.error ? describeError(detail.error) : null
  return (
    <AlertDialog open={!!role} onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      <AlertDialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg" data-testid="org-role-delete">
        <AlertDialogHeader>
          <AlertDialogTitle>Delete the role “{role?.name}”?</AlertDialogTitle>
          <AlertDialogDescription asChild><div>{needsReplacement ? 'It is assigned. Pick the role its members and pending invitations get instead; they move first, then the role is deleted.' : 'No member and no pending invitation uses it. It disappears from every project.'}</div></AlertDialogDescription>
        </AlertDialogHeader>
        {err ? <Alert variant="destructive"><AlertTitle>{err.title}</AlertTitle>{err.description && <AlertDescription>{err.description}</AlertDescription>}</Alert>
          : detail.isLoading && !conflict ? <div className="space-y-2" aria-busy="true"><Skeleton className="h-9 rounded-lg" /><Skeleton className="h-9 rounded-lg" /></div>
          : needsReplacement && inUse && (
            <div className="min-w-0 space-y-4">
              <ul className="max-h-56 divide-y overflow-y-auto rounded-lg border text-sm" data-testid="org-role-in-use">
                {inUse.projects.map((p) => (
                  <li key={p.id} className="px-3 py-2"><div className="font-medium [overflow-wrap:anywhere]">{p.name}</div><div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{p.members.map((m) => m.email).join(', ')}</div></li>
                ))}
                {inUse.invitations > 0 && <li className="px-3 py-2 text-xs text-muted-foreground">{inUse.invitations} pending invitation{inUse.invitations === 1 ? '' : 's'}</li>}
              </ul>
              <div className="space-y-2">
                <Label htmlFor="org-role-replacement">Replacement role</Label>
                <Select value={to} onValueChange={setTo}>
                  <SelectTrigger id="org-role-replacement" className="w-full"><SelectValue placeholder="Choose a role" /></SelectTrigger>
                  <SelectContent>
                    <SelectGroup><SelectLabel>Built-in</SelectLabel>{['admin', 'developer', 'editor', 'contributor', 'viewer'].map((r) => <SelectItem key={r} value={r}>{roleTitle(r)}</SelectItem>)}</SelectGroup>
                    {others.length > 0 && <><SelectSeparator /><SelectGroup><SelectLabel>Organization roles</SelectLabel>{others.map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}</SelectGroup></>}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button variant="destructive" onClick={remove} disabled={busy || (detail.isLoading && !conflict) || (needsReplacement && !to)} data-testid="org-role-delete-confirm">
            {busy && <Loader2 className="animate-spin" />}{needsReplacement ? 'Move members and delete' : 'Delete role'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

