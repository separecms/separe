// TES-551 (M6): organization agent templates. OrgAgentTemplates is the card in Organization settings › AI instructions:
// the organization's templates (role, version, locked instructions, how many projects copied one), and for its
// administrators New, Edit and Delete in a dialog. CopyTemplateDialog is "From a template" in a project's Settings › AI ›
// Agents: pick a template, check the slug and name, and the copy opens on its agent page (it starts off). A copy is an
// agent of the project, not a link; a locked template keeps the copy's instructions (the agent page offers Update).
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, Copy, Loader2, Lock, Pencil, Plus, Puzzle, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import {
  AUTONOMY_LABEL, ROLE_HINT, ROLE_LABEL, agentTemplateKeys, agentTemplatesApi, aiAgentKeys,
  type AgentRole, type AgentTemplate, type AgentTemplateInput, type Autonomy,
} from '@/lib/ai-agents'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { EmptyState, ErrorState, SectionCard } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'

const moduleOff = (e: unknown) => e instanceof ApiError && e.code === 'module_disabled'

/** Organization settings › AI instructions › Agent templates. */
export function OrgAgentTemplates({ oid, canWrite }: { oid: string; canWrite: boolean }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: agentTemplateKeys.org(oid), queryFn: () => agentTemplatesApi.org(oid).list(), retry: false })
  const [edit, setEdit] = useState<AgentTemplate | 'new' | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: agentTemplateKeys.org(oid) })
  const remove = async (t: AgentTemplate) => {
    const copies = t.copies ?? 0
    if (!(await confirmDialog({ title: `Delete the ${t.name} template?`, description: copies ? `${copies} project agent${copies === 1 ? ' was' : 's were'} copied from it. They stay as agents of their projects, and their instructions are no longer locked.` : 'No project copied it yet.', confirmLabel: 'Delete template', destructive: true }))) return
    try { await agentTemplatesApi.org(oid).remove(t.id); toast.success('Template deleted'); void refresh() } catch (e) { toastError(e) }
  }
  if (moduleOff(q.error)) {
    return (
      <section className="flex items-start gap-3 rounded-xl border border-dashed px-4 py-4" data-testid="org-agent-templates-off">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground" aria-hidden><Puzzle className="size-4" /></span>
        <div className="min-w-0 space-y-0.5"><h2 className="text-sm font-semibold">Agent templates</h2><p className="text-xs text-muted-foreground">Custom agents come with the AI agents module, which is off for this organization. Turn it on under Modules to define agents your projects copy.</p></div>
      </section>
    )
  }
  return (
    <SectionCard title="Agent templates" id="org-agent-templates"
      description="Custom agents your projects copy. A copy belongs to its project; a template with locked instructions keeps the copies' instructions as written here."
      actions={canWrite ? <Button size="sm" onClick={() => setEdit('new')} data-testid="agent-template-new"><Plus />New template</Button> : undefined} bodyClassName="px-0 py-0 sm:px-0">
      {q.error ? <div className="p-4"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>
        : !q.data ? <div className="space-y-2 p-4" aria-busy="true" aria-label="Loading agent templates"><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
        : q.data.length === 0 ? <EmptyState size="compact" icon={Bot} title="No agent templates yet" className="m-4" data-testid="agent-templates-empty">{canWrite ? 'Define an agent once, for example a brand writer with the house style, and let every project copy it.' : 'Organization administrators define them.'}</EmptyState>
        : (
          <ul className="divide-y" data-testid="agent-templates">
            {q.data.map((t) => (
              <li key={t.id} className="flex min-w-0 flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:px-5" data-testid="agent-template" data-slug={t.slug}>
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="flex min-w-0 flex-wrap items-baseline gap-x-2"><span className="font-medium [overflow-wrap:anywhere]">{t.name}</span><span className="font-mono text-[11px] text-muted-foreground">{t.slug}</span></p>
                  {t.description && <p className="line-clamp-2 text-xs text-muted-foreground">{t.description}</p>}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-normal">{ROLE_LABEL[t.role]}</Badge>
                    <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">Autonomy: {AUTONOMY_LABEL[t.autonomy]}</Badge>
                    {t.instructionsLocked && <Badge variant="outline" className="h-5 gap-1 px-1.5 text-[11px] font-normal" title="Projects cannot change the copies' instructions"><Lock className="size-3" aria-hidden />Locked instructions</Badge>}
                    <span className="text-[11px] text-muted-foreground tabular-nums">Version {t.version}{t.copies !== undefined ? ` · ${t.copies} cop${t.copies === 1 ? 'y' : 'ies'}` : ''}</span>
                  </div>
                </div>
                {canWrite && (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button variant="ghost" size="sm" onClick={() => setEdit(t)} aria-label={`Edit ${t.name}`} data-testid="agent-template-edit"><Pencil />Edit</Button>
                    <Button variant="ghost" size="icon" className="size-8 text-muted-foreground hover:text-destructive" onClick={() => remove(t)} aria-label={`Delete ${t.name}`} data-testid="agent-template-delete"><Trash2 /></Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      {edit && <TemplateDialog oid={oid} template={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => { void refresh() }} />}
    </SectionCard>
  )
}

const ROLES: AgentRole[] = ['viewer', 'contributor', 'editor']
const AUTONOMIES: Autonomy[] = ['suggest', 'approve', 'auto']

function TemplateDialog({ oid, template: t, onClose, onSaved }: { oid: string; template: AgentTemplate | null; onClose: () => void; onSaved: () => void }) {
  const [d, setD] = useState({
    name: t?.name ?? '', slug: t?.slug ?? '', description: t?.description ?? '', role: (t?.role ?? 'contributor') as AgentRole, autonomy: (t?.autonomy ?? 'approve') as Autonomy,
    toolsets: (t?.tools.toolsets ?? ['core']).join(', '), instructions: t?.instructions ?? '', locked: t?.instructionsLocked ?? false,
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const set = <K extends keyof typeof d>(k: K, v: (typeof d)[K]) => setD((x) => ({ ...x, [k]: v }))
  const save = async () => {
    setBusy(true); setError(null)
    const tools = { toolsets: d.toolsets.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean) }
    const body: AgentTemplateInput = { name: d.name.trim(), description: d.description.trim(), role: d.role, autonomy: d.autonomy, tools, instructions: d.instructions, instructionsLocked: d.locked, ...(!t && d.slug.trim() ? { slug: d.slug.trim() } : {}) }
    try {
      if (t) await agentTemplatesApi.org(oid).update(t.id, body); else await agentTemplatesApi.org(oid).create(body)
      toast.success(t ? 'Template saved' : 'Template created', { description: t ? 'Copies keep their text until a project takes the new one.' : 'Projects of the organization can copy it now.' })
      onSaved(); onClose()
    } catch (e) { if (e instanceof ApiError) setError(e); else toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl" data-testid="agent-template-dialog">
        <DialogHeader>
          <DialogTitle>{t ? `Edit ${t.name}` : 'New agent template'}</DialogTitle>
          <DialogDescription>Each project copies it as a custom agent and sets its datasets, budget and limits there.</DialogDescription>
        </DialogHeader>
        <form id="agent-template-form" className="grid gap-4" onSubmit={(e) => { e.preventDefault(); void save() }}>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5"><Label htmlFor="tpl-name">Name</Label><Input id="tpl-name" value={d.name} maxLength={60} onChange={(e) => set('name', e.target.value)} placeholder="Brand writer" autoFocus data-testid="tpl-name" /></div>
            <div className="grid gap-1.5"><Label htmlFor="tpl-slug">Slug</Label><Input id="tpl-slug" value={d.slug} maxLength={40} onChange={(e) => set('slug', e.target.value)} placeholder="From the name" disabled={!!t} className="font-mono" aria-describedby="tpl-slug-help" data-testid="tpl-slug" /><p id="tpl-slug-help" className="text-xs text-muted-foreground">{t ? 'Copies name it; it does not change.' : 'Lowercase letters, digits and dashes.'}</p></div>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="tpl-desc">Description</Label><Input id="tpl-desc" value={d.description} maxLength={500} onChange={(e) => set('description', e.target.value)} placeholder="What it does, for the people who copy it" data-testid="tpl-description" /></div>
          <div className="grid gap-1.5">
            <Label id="tpl-role-label">Role</Label>
            <RadioGroup value={d.role} onValueChange={(v) => set('role', v as AgentRole)} aria-labelledby="tpl-role-label" className="grid gap-2 sm:grid-cols-3">
              {ROLES.map((r) => (
                <label key={r} htmlFor={`tpl-role-${r}`} className="flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 has-[[data-state=checked]]:border-brand/50">
                  <RadioGroupItem id={`tpl-role-${r}`} value={r} className="mt-0.5" />
                  <span className="space-y-0.5"><span className="block text-sm font-medium">{ROLE_LABEL[r]}</span><span className="block text-xs text-muted-foreground">{ROLE_HINT[r]}</span></span>
                </label>
              ))}
            </RadioGroup>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="tpl-autonomy">Autonomy</Label>
              <Select value={d.autonomy} onValueChange={(v) => set('autonomy', v as Autonomy)}>
                <SelectTrigger id="tpl-autonomy" className="w-full" data-testid="tpl-autonomy"><SelectValue /></SelectTrigger>
                <SelectContent position="popper">{AUTONOMIES.map((a) => <SelectItem key={a} value={a}>{AUTONOMY_LABEL[a]}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5"><Label htmlFor="tpl-toolsets">Toolsets</Label><Input id="tpl-toolsets" value={d.toolsets} onChange={(e) => set('toolsets', e.target.value)} placeholder="core" className="font-mono" aria-describedby="tpl-toolsets-help" data-testid="tpl-toolsets" /><p id="tpl-toolsets-help" className="text-xs text-muted-foreground">Comma separated, for example core, seo.</p></div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="tpl-instructions">Instructions</Label>
            <Textarea id="tpl-instructions" rows={6} maxLength={8000} value={d.instructions} onChange={(e) => set('instructions', e.target.value)} placeholder="What the agent does and how: the house style, what to check, what to report." data-testid="tpl-instructions" />
          </div>
          <label htmlFor="tpl-locked" className="flex items-start gap-3 rounded-lg border px-3 py-2.5">
            <Switch id="tpl-locked" checked={d.locked} onCheckedChange={(v) => set('locked', v)} className="mt-0.5" data-testid="tpl-locked" />
            <span className="space-y-0.5"><span className="block text-sm font-medium">Lock the instructions</span><span className="block text-xs text-muted-foreground">Projects cannot change the copies' instructions; they take a newer text with Update from template. A lock puts the text in the prompt; it does not make a model obey.</span></span>
          </label>
          {error && (
            <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm" data-testid="tpl-error" data-code={error.code}>
              <p className="font-medium text-destructive [overflow-wrap:anywhere]">{error.message}</p>{error.hint && <p className="text-xs text-muted-foreground">{error.hint}</p>}
            </div>
          )}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" form="agent-template-form" disabled={busy || !d.name.trim()} data-testid="tpl-save">{busy && <Loader2 className="animate-spin" />}{t ? 'Save template' : 'Create template'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Settings › AI › Agents › From a template: copy one of the organization's templates into the project. */
export function CopyTemplateDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const q = useQuery({ queryKey: agentTemplateKeys.project(p.pid), queryFn: () => agentTemplatesApi.project(p.pid).list(), enabled: open, retry: false })
  const [pick, setPick] = useState<string | null>(null)
  const [slug, setSlug] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const chosen = q.data?.find((t) => t.id === pick) ?? null
  const close = () => { if (!busy) { onClose(); setPick(null); setSlug(''); setName(''); setError(null) } }
  const choose = (t: AgentTemplate) => { setPick(t.id); setSlug(t.slug); setName(t.name); setError(null) }
  const copy = async () => {
    if (!chosen) return
    setBusy(true); setError(null)
    try {
      const a = await agentTemplatesApi.project(p.pid).copy({ template: chosen.id, slug: slug.trim() || undefined, name: name.trim() || undefined })
      await qc.invalidateQueries({ queryKey: aiAgentKeys.list(p.pid) })
      toast.success(`${a.name} added`, { description: 'It starts off: check its datasets and budget, then turn it on.' })
      onClose(); setPick(null)
      navigate(p.to('settings', 'ai', 'agents', a.slug))
    } catch (e) { if (e instanceof ApiError) setError(e); else toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close() }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="copy-template-dialog">
        <DialogHeader>
          <DialogTitle>Add an agent from a template</DialogTitle>
          <DialogDescription>Your organization's agents, ready to copy. The copy belongs to this project; a locked template keeps its instructions.</DialogDescription>
        </DialogHeader>
        {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
          : !q.data ? <div className="space-y-2" aria-busy="true" aria-label="Loading templates"><Skeleton className="h-14" /><Skeleton className="h-14" /></div>
          : q.data.length === 0 ? <EmptyState size="compact" icon={Bot} title="No templates in your organization" data-testid="copy-template-empty">Organization administrators add them in Organization settings › AI instructions.</EmptyState>
          : (
            <form id="copy-template-form" className="grid gap-4" onSubmit={(e) => { e.preventDefault(); void copy() }}>
              <RadioGroup value={pick ?? ''} onValueChange={(v) => { const t = q.data!.find((x) => x.id === v); if (t) choose(t) }} aria-label="Template" className="grid gap-2" data-testid="copy-template-list">
                {q.data.map((t) => (
                  <label key={t.id} htmlFor={`ct-${t.id}`} className="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 has-[[data-state=checked]]:border-brand/50 has-[[data-state=checked]]:bg-brand/5" data-slug={t.slug}>
                    <RadioGroupItem id={`ct-${t.id}`} value={t.id} className="mt-0.5" />
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span className="flex flex-wrap items-baseline gap-x-2"><span className="text-sm font-medium">{t.name}</span><span className="text-xs text-muted-foreground">{ROLE_LABEL[t.role]} · version {t.version}</span>{t.instructionsLocked && <Lock className="size-3 self-center text-muted-foreground" aria-label="Locked instructions" />}</span>
                      {t.description && <span className="line-clamp-2 block text-xs text-muted-foreground">{t.description}</span>}
                    </span>
                  </label>
                ))}
              </RadioGroup>
              {chosen && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="grid gap-1.5"><Label htmlFor="ct-name">Name</Label><Input id="ct-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} data-testid="copy-template-name" /></div>
                  <div className="grid gap-1.5"><Label htmlFor="ct-slug">Slug</Label><Input id="ct-slug" value={slug} maxLength={40} onChange={(e) => setSlug(e.target.value)} className="font-mono" data-testid="copy-template-slug" /></div>
                </div>
              )}
              {error && (
                <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm" data-testid="copy-template-error" data-code={error.code}>
                  <p className="font-medium text-destructive [overflow-wrap:anywhere]">{error.message}</p>{error.hint && <p className="text-xs text-muted-foreground">{error.hint}</p>}
                </div>
              )}
            </form>
          )}
        <DialogFooter>
          {q.data?.length === 0 ? <Button variant="outline" onClick={close}>Close</Button> : (
            <>
              <Button variant="outline" onClick={close} disabled={busy}>Cancel</Button>
              <Button type="submit" form="copy-template-form" disabled={busy || !chosen} data-testid="copy-template-go">{busy ? <Loader2 className="animate-spin" /> : <Copy />}Add agent</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
