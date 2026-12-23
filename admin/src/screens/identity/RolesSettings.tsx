// Settings → Roles (TES-030): permission matrix of built-in and custom roles; editor with dataset and type scope.
import { useState } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Check, Minus, Pencil, Plus, ShieldPlus } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { TypeScopeEditor, allTypes } from '@/components/access/TypeScopeEditor' // C15
import { WriteScopeEditor, limitOf, limitProblem, type WriteLimit } from '@/components/access/WriteScopeEditor' // TES-583
import type { TypeScope } from '@/lib/types'
import { type BuiltinRole, type CustomRole } from '@/lib/identity'
import { orgSettingsPath } from '@/lib/organizations'
import { RoleActions, RoleCell, RoleEditorDialog, permissionColumns } from '@/components/identity/roles' // feat/org-roles; TES-824 the shared role row
import { useProjectAi } from '@/lib/ai-governance' // 0.37 (TES-374)
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { DataTable, type Column } from '@/components/app/data-table'
import { EmptyState, ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { ReadOnlyNotice, SettingsHeader } from '../settings/shared'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { useProjectRoles } from '@/lib/queries'

/** C15: the role's type scope is one { read, write } (TypeScopeEditor); the server keeps write within read. */
/** A row of the roles table: a built-in role or a custom one (the project's own, or feat/org-roles its organization's). */
type RoleRow = (BuiltinRole & { builtin: true }) | (CustomRole & { builtin: false })
const isOrgRole = (r: RoleRow) => !r.builtin && r.source === 'organization'

interface Draft { name: string; description: string; permissions: string[]; datasets: string[] | null; types: TypeScope; limit: WriteLimit }

const fromRole = (r?: CustomRole): Draft => r
  ? { name: r.name, description: r.description, permissions: r.permissions, datasets: r.datasets, types: { read: r.types.read, write: r.types.write }, limit: limitOf(r.writeScope) }
  : { name: '', description: '', permissions: ['content:read', 'content:write'], datasets: null, types: allTypes(false), limit: limitOf(null) }

export function RolesSettings() {
  const p = useProject()
  const qc = useQueryClient()
  const ro = !p.can('admin')
  const q = useProjectRoles(p.pid)
  const orgRoles = (q.data?.organizationRoles ?? []).map((r) => ({ ...r, source: 'organization' as const }))
  const oid = p.organization?.id
  const [editing, setEditing] = useState<CustomRole | 'new' | null>(null)
  const reload = () => { qc.invalidateQueries({ queryKey: ['roles', p.pid] }); qc.invalidateQueries({ queryKey: ['members', p.pid] }) }
  const remove = async (r: CustomRole) => {
    if (!(await confirmDialog({ title: `Delete the role “${r.name}”?`, description: r.members ? `${r.members} member(s) with this role fall back to viewer (read-only). You can give them another role afterwards.` : 'No members use this role.', confirmLabel: 'Delete role', destructive: true }))) return
    try { await p.papi.send(`/roles/${r.id}`, { method: 'DELETE' }); toast.success('Role deleted'); reload() } catch (e) { toastError(e) }
  }
  // 0.37 (TES-374): `ai:use` is never in a role's own list (but a custom role may carry it): it comes from Settings › AI.
  const ai = useProjectAi(p.pid)
  const aiRoles = ai.data?.settings.roles ?? []
  const aiOn = !!ai.data?.settings.enabled
  const aiCell = (r: { id: string; permissions: string[] }) => <AiMark on={aiRoles.includes(r.id) || (r.permissions.includes('ai:use'))} active={aiOn} loading={ai.isLoading} />
  return (
    <div className="space-y-6">
      <SettingsHeader title="Roles" description="What each role may do. Custom roles can be limited to datasets and document types, and to the documents and fields they change: a “Blog editor” who writes only posts, or a broker who edits only their own listings. Roles of the organization are offered in all its projects; they are changed in the organization's settings."
        actions={!ro && <Button onClick={() => setEditing('new')}><Plus />New role</Button>} />
      <ReadOnlyNotice />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !q.data ? <Skeleton className="h-64 rounded-xl" /> : (
        <>
          <DataTable label="Roles" maxHeight={null} hidePager rowKey={(r) => r.id}
            rowProps={(r) => ({ 'data-testid': 'role-row', 'data-role': r.name, 'data-source': r.builtin ? 'builtin' : r.source ?? 'project' })}
            rows={[...q.data.builtin.map((r) => ({ ...r, builtin: true as const })), ...q.data.roles.map((r) => ({ ...r, source: 'project' as const, builtin: false as const })), ...orgRoles.map((r) => ({ ...r, builtin: false as const }))]}
            columns={[
              { id: 'role', header: 'Role', className: 'min-w-56 align-top', cell: (r) => r.builtin ? <RoleCell name={r.name} builtin />
                : <RoleCell name={r.name} source={r.source} used={r.members ? `${r.members} member${r.members === 1 ? '' : 's'}` : ''} description={r.description} datasets={r.datasets} types={r.types} limit={r.writeLimit} /> },
              ...permissionColumns<RoleRow>({ mark: (r, id) => id === 'ai:use' ? aiCell(r) : undefined }),
              { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', className: 'align-top', cell: (r) => isOrgRole(r) ? (oid ? <Button variant="ghost" size="icon-sm" asChild title="Change it in the organization's settings"><Link to={orgSettingsPath(oid, 'roles')} aria-label={`${r.name}: open the organization's roles`}><Pencil /></Link></Button> : null) : !r.builtin && !ro && (
                <RoleActions name={r.name} onEdit={() => setEditing(r)} onDelete={() => remove(r)} />
              ) },
            ] satisfies Column<RoleRow>[]} />
          {q.data.roles.length === 0 && orgRoles.length === 0 && (
            <EmptyState icon={ShieldPlus} title="No custom roles yet" variant="card" action={!ro && <Button variant="outline" onClick={() => setEditing('new')}><Plus />Create a role</Button>}>
              Built-in roles apply to the whole project. Create a custom role to limit someone to certain datasets or document types.
            </EmptyState>
          )}
          <p className="text-xs text-muted-foreground" data-testid="roles-ai-note"><span className="font-medium text-foreground">Use AI</span> comes from <Link to={p.to('settings', 'ai')} className="underline underline-offset-4 hover:text-foreground">Settings › AI</Link>: the roles ticked there may use AI actions, the assistant and AI translation{aiOn ? '' : ' once an instance admin allows this project to use the server\'s models (not yet)'}. Instance admins always may; API tokens need <code className="font-mono">ai:use</code>.</p>
          <p className="text-xs text-muted-foreground"><span className="font-medium text-foreground">Scoped</span> roles never see documents of types outside their read scope in drafts, raw queries or private datasets. Published content of public datasets stays public. Schema changes are always project-wide. A limit on changes hides nothing, and admins are never limited.</p>
        </>
      )}
      <RoleDialog role={editing} onClose={() => setEditing(null)} onSaved={reload} />
    </div>
  )
}

/** Use AI: ticked in Settings › AI; dimmed while the project may not use the server's models. */
function AiMark({ on, active, loading }: { on: boolean; active: boolean; loading: boolean }) {
  if (loading) return <Skeleton className="mx-auto size-4 rounded" />
  if (!on) return <Minus className="mx-auto size-4 text-muted-foreground/40" aria-label="No" />
  return <span className="inline-flex items-center gap-1" aria-label={active ? 'Yes (Settings › AI)' : 'Yes once the project may use the server\'s models'} title={active ? 'Ticked in Settings › AI' : 'Ticked in Settings › AI; the project may not use the server\'s models yet'}>
    <Check className={cn('size-4', active ? 'text-emerald-600' : 'text-muted-foreground/60')} />{!active && <span className="text-[10px] text-muted-foreground">off</span>}</span>
}

function PickList({ options, value, onChange, empty }: { options: { id: string; label: string }[]; value: string[]; onChange: (v: string[]) => void; empty: string }) {
  if (!options.length) return <p className="text-sm text-muted-foreground">{empty}</p>
  return (
    <div className="grid max-h-44 grid-cols-2 gap-x-4 gap-y-2 overflow-y-auto rounded-lg border p-3">
      {options.map((o) => (
        <label key={o.id} className="flex min-w-0 items-center gap-2 text-sm">
          <Checkbox checked={value.includes(o.id)} onCheckedChange={(c) => onChange(c === true ? [...new Set([...value, o.id])] : value.filter((x) => x !== o.id))} />
          <span className="truncate">{o.label}</span>
        </label>
      ))}
    </div>
  )
}

function ScopeField({ label, description, mode, onMode, allLabel, someLabel, children, extra }: { label: string; description: string; mode: string; onMode: (m: string) => void; allLabel: string; someLabel: string; children?: React.ReactNode; extra?: { value: string; label: string } }) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{label}</legend>
      <p className="text-xs text-muted-foreground">{description}</p>
      <RadioGroup value={mode} onValueChange={onMode} className="flex flex-wrap gap-4">
        <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="all" />{allLabel}</label>
        {extra && <label className="flex items-center gap-2 text-sm"><RadioGroupItem value={extra.value} />{extra.label}</label>}
        <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="some" />{someLabel}</label>
      </RadioGroup>
      {mode === 'some' && children}
    </fieldset>
  )
}

function RoleDialog({ role, onClose, onSaved }: { role: CustomRole | 'new' | null; onClose: () => void; onSaved: () => void }) {
  const p = useProject()
  const existing = role && role !== 'new' ? role : undefined
  const [d, setD] = useState<Draft>(fromRole())
  const [busy, setBusy] = useState(false)
  const [key, setKey] = useState<string | null>(null)
  const k = role === null ? null : existing?.id ?? 'new'
  if (k !== key) { setKey(k); setD(fromRole(existing)) }
  const datasets = p.datasets.map((x) => ({ id: x.name, label: x.name }))
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }))
  const writes = d.permissions.some((x) => ['content:write', 'content:publish'].includes(x))
  const submit = async () => {
    const body = {
      name: d.name.trim(), description: d.description.trim(), permissions: d.permissions,
      datasets: d.datasets?.length ? d.datasets : null,
      types: d.types, // C15: the server keeps write within read
      writeScope: writes ? d.limit.scope : null, // TES-583
    }
    const problem = writes ? limitProblem(d.limit, d.permissions) : null
    if (problem) { toast.error(problem); return }
    if (d.types.read !== null && !d.types.read.length) { toast.error('Pick at least one type the role can read'); return }
    setBusy(true)
    try {
      const r = existing
        ? await p.papi.send<{ warnings: string[] }>(`/roles/${existing.id}`, { method: 'PATCH', body })
        : await p.papi.send<{ warnings: string[] }>('/roles', { body })
      toast.success(existing ? 'Role saved' : `Role “${body.name}” created`, { description: r.warnings?.[0] })
      onSaved(); onClose()
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <RoleEditorDialog open={role !== null} onClose={onClose} editing={existing?.name ?? null} title="New role" description="Changes apply immediately to every member with this role."
      draft={d} onChange={set} idPrefix="role" placeholders={{ name: 'Blog editor', description: 'Writes and publishes blog posts and categories' }} busy={busy} onSubmit={submit}>
      <ScopeField label="Datasets" description="Where the role applies." mode={d.datasets ? 'some' : 'all'} onMode={(m) => set({ datasets: m === 'all' ? null : d.datasets ?? [] })} allLabel="All datasets" someLabel="Only selected">
        <PickList options={datasets} value={d.datasets ?? []} onChange={(v) => set({ datasets: v })} empty="No datasets" />
      </ScopeField>
      <TypeScopeEditor value={d.types} onChange={(types) => set({ types })} credential={false} canWrite={writes} idPrefix="role-types" />
      {writes && <WriteScopeEditor key={k ?? ''} value={d.limit} onChange={(limit) => set({ limit })} permissions={d.permissions} types={d.types} subject="role" idPrefix="role-limit" />}
    </RoleEditorDialog>
  )
}
