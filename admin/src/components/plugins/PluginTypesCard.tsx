// 2026-11-22: "Blocks and sections" on a plugin's page in Settings › Modules & plugins. A plugin's object types
// (schemaTypes: a rich-text block, a page-builder section) reach the editor only once a field lists them, and the
// schema stays the project's decision. This card shows where each type is used and adds it to a field: a dry run first
// (POST …/schema/types/<type>/members, the same route as the MCP tool add_field_member), then the change. While the
// repository owns the schema it shows the line to add in separe.config.ts instead.
import { useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Blocks, Check, CornerDownRight, LayoutTemplate, Loader2, Plus, Type } from 'lucide-react'
import { toast } from 'sonner'
import { api, describeError } from '@/lib/api'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { humanize } from '@/lib/schema'
import type { TypeDef } from '@/lib/types'
import { arrayTargets, type FieldTarget } from './field-targets'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { CodeBlock } from '@/components/app/common'
import { SectionCard } from '@/components/app/layout'

/** A section type has a `variant` list or presets; anything else is offered as a block first. */
const looksLikeSection = (t: TypeDef) => !!(t.presets?.length || t.preview?.image || t.preview?.category || t.fields?.some((f) => f.name === 'variant' && Array.isArray(f.options?.list)))

interface AddResult { saved: boolean; already: boolean; owner: 'code' | 'live'; changes: { kind: string; path: string }[]; code?: string; note?: string }

export function PluginTypesCard({ plugin, pluginTitle }: { plugin: string; pluginTitle: string }) {
  const p = useProject()
  const types = useMemo(() => (p.schema.types ?? []).filter((t) => t.plugin === plugin && t.type === 'object'), [p.schema, plugin])
  const targets = useMemo(() => arrayTargets(p.schema), [p.schema])
  const [adding, setAdding] = useState<TypeDef | null>(null)
  if (!types.length) return null
  const canWrite = p.can('schema:write')
  return (
    <SectionCard id="plugin-types" title={<span className="flex items-center gap-2"><Blocks className="size-4 text-muted-foreground" aria-hidden />Blocks and sections</span>}
      description={`Types ${pluginTitle} adds. Editors can use one once a field lists it: a rich-text field offers it in Insert, a page builder in Add section.`}>
      <ul className="divide-y rounded-lg border" data-testid="plugin-types">
        {types.map((t) => {
          const used = targets.filter((x) => x.members.includes(t.name))
          const Icon = looksLikeSection(t) ? LayoutTemplate : Type
          return (
            <li key={t.name} className="flex flex-col gap-3 px-3 py-3 sm:flex-row sm:items-start" data-testid="plugin-type" data-type={t.name}>
              <Icon className="mt-0.5 hidden size-4 shrink-0 text-muted-foreground sm:block" aria-hidden />
              <div className="min-w-0 flex-1 space-y-1.5">
                <p className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">{t.title ?? humanize(t.name)}<code className="font-mono text-xs font-normal text-muted-foreground">{t.name}</code></p>
                {(t.preview?.description ?? t.description) && <p className="text-xs text-muted-foreground">{t.preview?.description ?? t.description}</p>}
                {used.length ? (
                  <ul className="flex flex-wrap gap-1.5" aria-label={`Fields that use ${t.title ?? t.name}`} data-testid="plugin-type-used">
                    {used.map((u) => <li key={`${u.type}.${u.field}`}><Badge variant="secondary" className="h-5 gap-1 px-1.5 text-[11px] font-normal"><CornerDownRight className="size-3" aria-hidden />{u.typeTitle} › {u.title}</Badge></li>)}
                  </ul>
                ) : <p className="text-xs text-muted-foreground" data-testid="plugin-type-unused">Not in any field yet.</p>}
              </div>
              <Button type="button" variant="outline" size="sm" className="self-start" disabled={!canWrite} title={canWrite ? undefined : 'Changing fields needs the schema permission'}
                onClick={() => setAdding(t)} data-testid="plugin-type-add"><Plus />Add to field…</Button>
            </li>
          )
        })}
      </ul>
      {adding && <AddToFieldDialog member={adding} targets={targets.filter((x) => !x.members.includes(adding.name) && x.type !== adding.name)} onClose={() => setAdding(null)} />}
    </SectionCard>
  )
}

function AddToFieldDialog({ member, targets, onClose }: { member: TypeDef; targets: FieldTarget[]; onClose: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const section = looksLikeSection(member)
  // Page builders first for a section, rich-text fields first for a block.
  const sorted = useMemo(() => [...targets].sort((a, b) => Number(section ? a.richText : !a.richText) - Number(section ? b.richText : !b.richText)), [targets, section])
  const [choice, setChoice] = useState<string>('')
  const [check, setCheck] = useState<{ key: string; result?: AddResult; error?: { title: string; description?: string } } | null>(null)
  const [busy, setBusy] = useState(false)
  const target = sorted.find((x) => `${x.type}.${x.field}` === choice)
  const title = member.title ?? humanize(member.name)
  const call = (t: FieldTarget, dryRun: boolean) => api<AddResult>(`/v1/projects/${p.pid}/schema/types/${encodeURIComponent(t.type)}/members`, { method: 'POST', body: { field: t.field, member: member.name, dryRun } })
  const pick = async (key: string) => {
    setChoice(key)
    const t = sorted.find((x) => `${x.type}.${x.field}` === key)
    if (!t) return
    setCheck({ key })
    try { setCheck({ key, result: await call(t, true) }) } catch (e) { setCheck({ key, error: describeError(e) }) }
  }
  const apply = async () => {
    if (!target) return
    setBusy(true)
    try {
      await call(target, false)
      await qc.invalidateQueries({ queryKey: qk.schema(p.pid) })
      toast.success(`${title} added to ${target.typeTitle} › ${target.title}`, { description: target.richText ? 'Editors find it under Insert in that field.' : 'Editors find it under Add section in that field.' })
      onClose()
    } catch (e) {
      const d = describeError(e)
      toast.error(d.title, { description: d.description })
    } finally { setBusy(false) }
  }
  const result = check?.key === choice ? check.result : undefined
  const error = check?.key === choice ? check.error : undefined
  const code = result?.owner === 'code'
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-lg" data-testid="add-to-field-dialog">
        <DialogHeader>
          <DialogTitle>Add {title} to a field</DialogTitle>
          <DialogDescription>The field then accepts {title.toLowerCase()} {section ? 'sections' : 'blocks'}. Nothing else in the schema changes, and documents stay as they are.</DialogDescription>
        </DialogHeader>
        {sorted.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="add-to-field-none">No field can take it yet: add a list field (a page builder or a rich-text field) to a type first, on the Schema screen.</p>
        ) : (
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="add-to-field-target">Field</Label>
              <Select value={choice} onValueChange={pick}>
                <SelectTrigger id="add-to-field-target" className="w-full" data-testid="add-to-field-select"><SelectValue placeholder="Choose a field" /></SelectTrigger>
                <SelectContent>
                  {sorted.map((t) => (
                    <SelectItem key={`${t.type}.${t.field}`} value={`${t.type}.${t.field}`}>
                      {t.typeTitle} › {t.title}<span className="ml-1 text-xs text-muted-foreground">{t.richText ? 'rich text' : 'list'}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {choice && !result && !error && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden />Checking the change…</p>}
            {error && <Alert variant="destructive" data-testid="add-to-field-error"><AlertTitle>{error.title}</AlertTitle>{error.description && <AlertDescription>{error.description}</AlertDescription>}</Alert>}
            {result && !code && (
              <div className="rounded-lg border bg-muted/30 p-3 text-sm" data-testid="add-to-field-plan">
                <p className="flex items-center gap-2 font-medium"><Check className="size-4 text-emerald-600" aria-hidden />Safe to add</p>
                <p className="mt-1 text-muted-foreground">{target?.typeTitle} › {target?.title} will accept {title}. {target?.richText ? 'It appears under Insert.' : 'It appears under Add section, with its preview and presets.'}</p>
              </div>
            )}
            {result && code && (
              <Alert data-testid="add-to-field-code">
                <AlertTitle>This project's schema lives in code</AlertTitle>
                <AlertDescription className="space-y-2">
                  <span className="block">Add the type in the site's separe.config.ts and deploy it:</span>
                  <CodeBlock lang="ts" label="separe.config.ts" code={`// ${target?.type}: the "${target?.field}" field\nof: [\n  // …the members it has,\n  defineArrayMember({ type: '${member.name}' }),\n]`} />
                  <span className="block">Then run <code className="font-mono text-xs">separe schema deploy</code>.</span>
                </AlertDescription>
              </Alert>
            )}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>{code ? 'Close' : 'Cancel'}</Button>
          {!code && <Button type="button" onClick={apply} disabled={!result || busy} data-testid="add-to-field-apply">{busy ? <Loader2 className="animate-spin" /> : <Plus />}Add to field</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
