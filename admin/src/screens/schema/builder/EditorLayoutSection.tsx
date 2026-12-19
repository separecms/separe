// The type builder's Editor layout (the `editor` option of a document type that is not a Notion-style page): the mode
// (Form, or Article: a writing canvas with a sidebar), the article's title, lead, body and image, and the panels: titled
// groups of fields in the sidebar or below the article or the form, in order, each on every tab or on the tabs picked.
// Every control writes the keys an agent sends with upsert_type (@separecms/type-editor: editorModePatch, articlePatch,
// panelsPatch). Page (Notion-style) is the type's kind: KindSection.tsx. A schema managed in code shows the values.
import { useId, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronUp, Plus, Trash2, X } from 'lucide-react'
import { articlePatch, editorLayoutOf, editorModePatch, panelsPatch, type BuilderContext, type Draft, type Json } from '@separecms/type-editor'
import { panelName, panelTitle, type EditorPanel } from '@separecms/editor-layout'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { DragHandle, SortableList } from '../sortable'
import { TabPicker, type TabOption } from './TabPicker'
import { Facts, goToSection } from './TypeOptions'

const NONE = '__none'
const DEFAULT = '__default'
type Panel = EditorPanel & { position: 'sidebar' | 'below' }

export function EditorLayoutSection({ draft, readOnly, update, section }: {
  draft: Draft; ctx: BuilderContext; readOnly: boolean; update: (patch: Json) => void
  /** The Settings section around it (SettingsSection), given the state line. */
  section: (state: string, children: ReactNode) => ReactNode
}) {
  const t = draft.def as Json
  const l = editorLayoutOf(t)
  const fields = ((t.fields ?? []) as { name: string; title?: string; type: string; hidden?: unknown; of?: unknown }[]).filter((f) => f.hidden !== true)
  const titleOf = (name: string | null | undefined) => (name ? fields.find((f) => f.name === name)?.title ?? panelTitle(name) : undefined)
  const tabs = (t.groups ?? []) as TabOption[]
  const article = l.mode === 'article'
  const setPanels = (next: Panel[]) => update(panelsPatch(t, next))
  const state = `${article ? 'Article' : 'Form'}${l.panels.length ? ` · ${l.panels.length} ${l.panels.length === 1 ? 'panel' : 'panels'}` : ''}`

  if (readOnly) return section(state, (
    <Facts items={[
      ['Mode', article ? 'Article: a writing canvas with a sidebar' : 'Form'],
      article && ['Title', titleOf(l.title) ?? 'None'], article && ['Lead', titleOf(l.lead) ?? 'None'], article && ['Text', titleOf(l.body) ?? 'None'],
      article && ['Image', l.image ? `${titleOf(l.image)}${l.imageDefault ? ' (the featured image)' : ''}` : 'None'],
      ...l.panels.map((p) => [`Panel “${p.title || panelTitle(p.name)}”`, `${p.position === 'below' ? 'Below' : 'Sidebar'}: ${p.fields.map((f) => titleOf(f)).join(', ')}`] as const),
    ]} />
  ))

  const strings = fields.filter((f) => f.type === 'string')
  const leads = fields.filter((f) => (f.type === 'string' || f.type === 'text') && f.name !== l.title)
  const bodies = fields.filter((f) => f.type === 'array' && Array.isArray(f.of) && f.of.some((m) => (m as { type?: string })?.type === 'block'))
  const images = fields.filter((f) => f.type === 'image')
  return section(state, (
    <>
      <RadioGroup value={article ? 'article' : 'form'} onValueChange={(v) => update(editorModePatch(t, v as 'form' | 'article'))} aria-label="Editor mode" className="grid gap-2 @lg:grid-cols-2" data-testid="editor-mode">
        <ModeCard value="form" title="Form" hint="The fields one under another, on their tabs." current={!article}><Diagram mode="form" /></ModeCard>
        <ModeCard value="article" title="Article" hint="A writing canvas: the title, the lead and the text in a reading column, the rest in a sidebar." current={article}><Diagram mode="article" /></ModeCard>
      </RadioGroup>
      <p className="text-xs text-muted-foreground">A Notion-style page is a kind of type. <button type="button" className="font-medium text-foreground underline underline-offset-2" onClick={() => goToSection('kind')}>Change the kind</button></p>
      {article && (
        <div className="grid gap-3 @lg:grid-cols-2" data-testid="article-fields">
          <Pick label="Title" hint="The large heading." value={l.title} options={strings} none="Automatic" onChange={(v) => update(articlePatch(t, { title: v ?? undefined }))} />
          <Pick label="Lead" hint="A sentence or two under the title." value={l.lead} options={leads} none="None" onChange={(v) => update(articlePatch(t, { lead: v ?? undefined }))} />
          <Pick label="Text" hint="The rich text in the reading column." value={l.body} options={bodies} none="Automatic" onChange={(v) => update(articlePatch(t, { body: v ?? undefined }))} />
          <Pick label="Image" hint="At the top of the sidebar." value={l.imageDefault ? DEFAULT : l.image} options={images} none="None" noneValue={null}
            extra={{ value: DEFAULT, title: 'The featured image' }} onChange={(v) => update(articlePatch(t, { image: v === DEFAULT ? undefined : v }))} />
        </div>
      )}
      <div className="space-y-2" data-testid="editor-panels">
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-sm font-medium">Panels</p>
          <p className="text-xs text-muted-foreground">{l.free.length ? `${l.free.length} ${l.free.length === 1 ? 'field stays' : 'fields stay'} in the form` : 'Every field has its place'}</p>
        </div>
        {!l.panels.length && <p className="rounded-md border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">No panels. A panel groups fields in the sidebar or below the {article ? 'article' : 'form'}, and folds.</p>}
        <SortableList items={l.panels} onReorder={(next) => setPanels(next)} idPrefix="panel" className="space-y-2">
          {(p, i, handle) => (
            <PanelRow key={p.name} panel={p} index={i} count={l.panels.length} handle={handle} article={article} tabs={tabs} free={l.free} titleOf={titleOf}
              onChange={(np) => setPanels(l.panels.map((x, j) => (j === i ? np : x)))}
              onMove={(d) => { const n = [...l.panels]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); setPanels(n) }}
              onRemove={() => setPanels(l.panels.filter((_, j) => j !== i))} />
          )}
        </SortableList>
        <Button type="button" variant="outline" size="sm" data-testid="add-panel"
          onClick={() => setPanels([...l.panels, { name: panelName('Panel', l.panels.map((x) => x.name)), title: `Panel ${l.panels.length + 1}`, position: 'sidebar', fields: l.free[0] ? [l.free[0].name] : [] }])}
          disabled={!l.free.length}><Plus />Add panel</Button>
      </div>
    </>
  ))
}

function ModeCard({ value, title, hint, current, children }: { value: string; title: string; hint: string; current: boolean; children: ReactNode }) {
  const id = useId()
  return (
    <Label htmlFor={id} className={cn('flex cursor-pointer flex-col items-stretch gap-2 rounded-lg border p-3 font-normal transition-colors hover:bg-accent/40', current && 'border-primary ring-1 ring-primary')}>
      <span className="flex items-center gap-2"><RadioGroupItem id={id} value={value} /><span className="text-sm font-medium">{title}</span></span>
      {children}
      <span className="text-xs text-muted-foreground">{hint}</span>
    </Label>
  )
}

/** A small picture of the layout: the text column, the sidebar, the panels below. */
function Diagram({ mode, below = true }: { mode: 'form' | 'article'; below?: boolean }) {
  const bar = 'h-1 rounded-full bg-muted-foreground/25'
  return (
    <span aria-hidden className="flex h-16 gap-1.5 rounded-md border bg-muted/30 p-1.5">
      <span className="flex flex-1 flex-col gap-1 px-2 pt-1">
        {mode === 'article' ? <><span className="h-2 w-3/5 rounded-sm bg-foreground/60" /><span className={cn(bar, 'w-4/5')} /><span className={cn(bar, 'w-full')} /><span className={cn(bar, 'w-11/12')} /></>
          : [0, 1, 2].map((i) => <span key={i} className="flex flex-col gap-0.5"><span className="h-1 w-1/4 rounded-full bg-foreground/40" /><span className="h-1.5 w-full rounded-sm border bg-background" /></span>)}
        {below && <span className="mt-auto h-1.5 w-full rounded-sm bg-primary/30" />}
      </span>
      {mode === 'article' && <span className="flex w-1/4 flex-col gap-1 rounded-sm border-l bg-background/70 p-1"><span className="h-1.5 w-full rounded-sm bg-primary/30" /><span className="h-1.5 w-full rounded-sm bg-primary/30" /></span>}
    </span>
  )
}

function Pick({ label, hint, value, options, none, noneValue = null, extra, onChange }: {
  label: string; hint: string; value: string | null; options: { name: string; title?: string }[]; none: string; noneValue?: null
  extra?: { value: string; title: string }; onChange: (v: string | null) => void
}) {
  const id = useId()
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-sm">{label}</Label>
      <Select value={value ?? NONE} onValueChange={(v) => onChange(v === NONE ? noneValue : v)}>
        <SelectTrigger id={id} className="w-full" aria-label={label}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>{none}</SelectItem>
          {extra && <SelectItem value={extra.value}>{extra.title}</SelectItem>}
          {options.map((o) => <SelectItem key={o.name} value={o.name}>{o.title ?? panelTitle(o.name)}</SelectItem>)}
        </SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  )
}

function PanelRow({ panel, index, count, handle, article, tabs, free, titleOf, onChange, onMove, onRemove }: {
  panel: Panel; index: number; count: number; handle: Parameters<typeof DragHandle>[0]['handle']; article: boolean; tabs: TabOption[]
  free: { name: string; title: string }[]; titleOf: (n: string) => string | undefined
  onChange: (p: Panel) => void; onMove: (d: -1 | 1) => void; onRemove: () => void
}) {
  const id = useId()
  const [adding, setAdding] = useState('')
  const title = panel.title ?? panelTitle(panel.name)
  const group = panel.group === undefined ? [] : Array.isArray(panel.group) ? panel.group : [panel.group]
  return (
    <div className="rounded-lg border bg-card p-3" data-testid="editor-panel-row" data-panel={panel.name}>
      <div className="flex items-center gap-2">
        <DragHandle handle={handle} label={`Drag to reorder: ${title}`} />
        <Input value={panel.title ?? ''} placeholder={panelTitle(panel.name)} aria-label={`Panel ${index + 1}: title`} className="h-8 flex-1" onChange={(e) => onChange({ ...panel, title: e.target.value })} />
        <Tooltip><TooltipTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label={`Move ${title} up`} disabled={index === 0} onClick={() => onMove(-1)}><ChevronUp /></Button></TooltipTrigger><TooltipContent>Move up</TooltipContent></Tooltip>
        <Tooltip><TooltipTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label={`Move ${title} down`} disabled={index === count - 1} onClick={() => onMove(1)}><ChevronDown /></Button></TooltipTrigger><TooltipContent>Move down</TooltipContent></Tooltip>
        <Tooltip><TooltipTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${title}`} onClick={onRemove}><Trash2 /></Button></TooltipTrigger><TooltipContent>Remove the panel (its fields go back to the form)</TooltipContent></Tooltip>
      </div>
      <div className="mt-3 grid gap-3 pl-8 @lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-muted-foreground" id={`${id}-pos`}>Position</p>
          <ToggleGroup type="single" variant="outline" size="sm" value={panel.position} aria-labelledby={`${id}-pos`} onValueChange={(v) => v && onChange({ ...panel, position: v as Panel['position'] })}>
            <ToggleGroupItem value="sidebar" className="px-3">Sidebar</ToggleGroupItem>
            <ToggleGroupItem value="below" className="px-3">Below the {article ? 'article' : 'form'}</ToggleGroupItem>
          </ToggleGroup>
          <div className="flex items-center gap-2 pt-1">
            <Switch id={`${id}-collapsed`} checked={panel.collapsed === true} onCheckedChange={(v) => onChange({ ...panel, collapsed: v || undefined })} />
            <Label htmlFor={`${id}-collapsed`} className="text-sm font-normal">Folded at first</Label>
          </div>
        </div>
        {tabs.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">Tabs</p>
            <TabPicker tabs={tabs} value={group} label={`Tabs of ${title}`} onChange={(names) => onChange({ ...panel, group: names.length ? (names.length === 1 ? names[0] : names) : undefined })}
              hint={group.length ? 'Shown on these tabs.' : panel.position === 'sidebar' ? 'None picked: on every tab.' : 'None picked: on the tabs of its fields.'} />
          </div>
        )}
      </div>
      <div className="mt-3 pl-8">
        <p className="mb-1.5 text-xs font-medium text-muted-foreground">Fields</p>
        <ul className="flex flex-wrap gap-1.5" aria-label={`Fields of ${title}`}>
          {panel.fields.map((f) => (
            <li key={f} className="inline-flex h-7 items-center gap-1 rounded-md border bg-background pr-1 pl-2 text-xs">
              {titleOf(f) ?? f}
              <button type="button" className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" aria-label={`Remove ${titleOf(f) ?? f} from ${title}`}
                onClick={() => onChange({ ...panel, fields: panel.fields.filter((x) => x !== f) })}><X className="size-3" /></button>
            </li>
          ))}
          {free.length > 0 && (
            <li>
              <Select value={adding} onValueChange={(v) => { setAdding(''); onChange({ ...panel, fields: [...panel.fields, v] }) }}>
                <SelectTrigger size="sm" className="h-7 text-xs" aria-label={`Add a field to ${title}`}><Plus className="size-3" /><SelectValue placeholder="Add a field" /></SelectTrigger>
                <SelectContent>{free.map((f) => <SelectItem key={f.name} value={f.name}>{f.title}</SelectItem>)}</SelectContent>
              </Select>
            </li>
          )}
        </ul>
        {!panel.fields.length && <p className="mt-1 text-xs text-destructive">Add a field, or remove the panel.</p>}
      </div>
    </div>
  )
}
