// 2026-11-17: the form of a plugin settings page, generated from the page's fields (a subset of the plugin's options
// schema). Sections are cards; every field says where its value comes from and can be reset (the instance falls back
// to the default, a project to the server's value); keys the server's separe.config sets are locked ("Set in code");
// secrets are write-only. A sticky save bar appears with unsaved changes, ⌘S saves, and leaving the page with unsaved
// changes asks first (useUnsavedChangesGuard).
//
// Owner, same day ("designed for non-humans"): each setting is a row with a plain label, what it does, why it matters
// (`options.details`), the recommended value, what the plugin will do with the current value (`options.effect`), a
// link into the plugin's guide (`options.docsAnchor`) and the right input for the value (./settings-widgets.tsx:
// picture cards, segmented controls, sliders with units, colour pickers showing the colour in use, font specimens,
// the grouped type list). `options.advanced` fields fold into an "Advanced" group per section.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { BookOpen, ChevronDown, Inbox, KeyRound, Lightbulb, Loader2, Lock, MessageSquareText, RotateCcw, Save, Server, Users } from 'lucide-react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { ApiError, projectApi, type ProjectApi } from '@/lib/api'
import type { FieldDef, TypeDef, ValidationIssue } from '@/lib/types'
import { guideLink, type SettingsPageView, type SettingsSecret } from '@/lib/plugin-settings'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { FormCtx, type FormContextValue } from '@/fields/context'
import { FieldInput, FieldList, IssueList } from '@/fields/Field'
import { SectionCard, modKey } from '@/components/app/common'
import { noAutofill } from '@/lib/autofill'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { useUnsavedChangesGuard } from '@/lib/unsaved-guard'
import { usePluginField } from './PluginsProvider'
import { SettingsChoices, SettingsColor, SettingsDatasetList, SettingsFontPicker, SettingsNumber, SettingsTypeList, choiceLayout, choicesOf, hintOf } from './settings-widgets'

const SITES = 'sites'
type Values = Record<string, unknown>
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
const isSecret = (f: FieldDef) => !!(f.options as { secret?: boolean } | undefined)?.secret
const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)

export interface SettingsFormContext { pid: string; ds: string; papi: ProjectApi; to: FormContextValue['to'] }

/** A value as a person reads it: the choice's title, the number with its unit, On/Off, a list. */
export function formatSetting(f: FieldDef, v: unknown, plugin: string): string {
  if (isEmpty(v)) return 'not set'
  const c = choicesOf(f, plugin).find((x) => String(x.value) === String(v))
  if (c) return c.title
  const unit = hintOf<string>(f, 'unit') ?? hintOf<string>(f, 'append')
  if (typeof v === 'number') return unit ? `${v.toLocaleString('en')} ${unit}` : v.toLocaleString('en')
  if (typeof v === 'boolean') return v ? 'on' : 'off'
  if (Array.isArray(v)) return v.every((x) => typeof x === 'string') ? (v as string[]).join(', ') : `${v.length} ${v.length === 1 ? 'item' : 'items'}`
  if (typeof v === 'string') return v
  return 'set'
}

export function PluginSettingsForm({ view, onSave, context, aside }: {
  view: SettingsPageView
  /** PUT the changed keys (null resets one); resolves with the new view. */
  onSave: (values: Values) => Promise<SettingsPageView>
  /** Project pages: the project for field components (media, references); instance pages: none. */
  context?: SettingsFormContext
  /** Beside the form (a live preview), drawn from the current (unsaved) values. */
  aside?: (values: Values) => ReactNode
}) {
  const project = view.scope === 'project'
  const readOnly = view.readOnly
  const plugin = view.plugin.name
  const byName = useMemo(() => new Map(view.schema.map((f) => [f.name, f])), [view.schema])
  const initial = useMemo<Values>(() => ({ ...view.values }), [view])
  const [values, setValues] = useState<Values>(initial)
  const [resets, setResets] = useState<Set<string>>(new Set())
  const [secretDraft, setSecretDraft] = useState<Record<string, string | null | undefined>>({})
  const [issues, setIssues] = useState<Map<string, ValidationIssue[]>>(new Map())
  const [saving, setSaving] = useState(false)
  useEffect(() => { setValues(initial); setResets(new Set()); setSecretDraft({}); setIssues(new Map()) }, [initial])

  const plainNames = view.schema.filter((f) => !isSecret(f)).map((f) => f.name)
  const changedKeys = plainNames.filter((k) => resets.has(k) || !same(values[k], initial[k]))
  const changedSecrets = Object.entries(secretDraft).filter(([, v]) => v === null || (typeof v === 'string' && v !== '')).map(([k]) => k)
  const dirty = changedKeys.length + changedSecrets.length > 0
  useUnsavedChangesGuard(dirty && !readOnly)

  const titleOf = (k: string) => byName.get(k)?.title ?? k
  const discard = () => { setValues(initial); setResets(new Set()); setSecretDraft({}); setIssues(new Map()) }
  const save = async () => {
    if (!dirty || saving || readOnly) return
    const payload: Values = {}
    for (const k of changedKeys) {
      const v = values[k]
      payload[k] = resets.has(k) || v === undefined || (Array.isArray(v) && k === SITES && !v.length) ? null : v
    }
    for (const k of changedSecrets) payload[k] = secretDraft[k]
    setSaving(true)
    try {
      await onSave(payload)
      toast.success(`${view.plugin.title}: ${view.page.title} saved`)
    } catch (e) {
      if (e instanceof ApiError && Array.isArray(e.details)) {
        const m = new Map<string, ValidationIssue[]>()
        for (const d of e.details as { path: string; message: string }[]) m.set(d.path, [...(m.get(d.path) ?? []), { path: d.path, keyedPath: d.path, code: 'invalid', level: 'error', message: d.message }])
        setIssues(m)
        toast.error(e.code === 'invalid_options' ? 'Some values are not valid' : e.message, { description: (e.details as { path: string; message: string }[]).map((d) => `${titleOf(d.path.split(/[.[]/)[0])}: ${d.message}`).join(' · ') })
      } else toastError(e)
    } finally { setSaving(false) }
  }
  const reset = (k: string) => {
    setResets((s) => new Set(s).add(k))
    setValues((v) => { const n = { ...v }; if (view.inherited[k] === undefined) delete n[k]; else n[k] = view.inherited[k]; return n })
  }
  const undoReset = (k: string) => {
    setResets((s) => { const n = new Set(s); n.delete(k); return n })
    setValues((v) => ({ ...v, [k]: initial[k] }))
  }
  const change = (next: Values) => {
    // An edit after Reset sets a value again.
    const touched = Object.keys({ ...next, ...values }).filter((k) => !same(next[k], values[k]))
    if (touched.some((k) => resets.has(k))) setResets((s) => { const n = new Set(s); for (const k of touched) n.delete(k); return n })
    setValues(next)
  }
  const setOne = (k: string, v: unknown) => { const n = { ...values }; if (v === undefined) delete n[k]; else n[k] = v; change(n) }

  const ctx = context ?? { pid: '', ds: 'production', papi: projectApi(''), to: () => '#' }
  const formCtx = (fields: FieldDef[], ro: boolean): FormContextValue => {
    const typeDef: TypeDef = { name: 'pluginSettings', type: 'document', title: view.page.title, fields } as TypeDef
    return { ...ctx, schema: { types: [typeDef] }, typeDef, locale: 'en', locales: [{ id: 'en', title: 'English' }], defaultLocale: 'en', issueMap: issues, focus: null, readOnly: ro, doc: values as Record<string, any> }
  }
  const docsHref = (anchor?: string) => anchor ? guideLink(view.plugin, view.scope, context ? (...s: string[]) => context.to(...s) : undefined, anchor) : null

  const fieldRow = (name: string) => {
    const f = byName.get(name)
    if (!f) return null
    if (isSecret(f)) {
      return <SecretRow key={name} field={f} info={view.secrets[name] ?? { set: false, source: null }} project={project} value={secretDraft[name]} readOnly={readOnly}
        onChange={(v) => setSecretDraft((s) => ({ ...s, [name]: v }))} issues={issues.get(name)} />
    }
    const lock = view.locked[name]
    const overridden = view.overridden.includes(name) && !resets.has(name)
    const from = view.inheritedFrom[name] ?? 'default'
    const fallback = view.inherited[name] ?? hintOf(f, 'fallback')
    return (
      <SettingRow key={name} field={f} plugin={plugin} value={values[name]} fallback={fallback} readOnly={readOnly || !!lock} project={project}
        lock={lock?.reason} overridden={overridden} resetPending={resets.has(name)} from={from} inheritedValue={view.inherited[name] ?? hintOf(f, 'fallback')}
        issues={issuesUnder(issues, name)} docs={docsHref(hintOf<string>(f, 'docsAnchor'))}
        onReset={() => reset(name)} onUndo={() => undoReset(name)} onChange={(v) => setOne(name, v)}
        renderGeneric={(ro) => (
          <FormCtx.Provider value={formCtx([f], ro)}>
            <FieldInput field={withExample(f)} value={values[name]} onChange={(v) => setOne(name, v)} path={name} id={`setting-${name}`} readOnly={ro} level={1} />
          </FormCtx.Provider>
        )} />
    )
  }

  const section = (fields: string[]) => {
    const basic = fields.filter((n) => hintOf(byName.get(n), 'advanced') !== true)
    const advanced = fields.filter((n) => hintOf(byName.get(n), 'advanced') === true)
    return (
      <>
        {basic.length > 0 && <div className="divide-y">{basic.map(fieldRow)}</div>}
        {advanced.length > 0 && <AdvancedGroup first={!basic.length} open={advanced.some((n) => view.overridden.includes(n) || changedKeys.includes(n) || issues.has(n))} count={advanced.length}>{advanced.map(fieldRow)}</AdvancedGroup>}
      </>
    )
  }

  const sites = byName.get(SITES)
  const sections = view.page.sections
  // A page that says what to do while none of its key fields is set ("No deploy targets yet").
  const emptyDef = view.page.empty
  const emptyPage = emptyDef && !emptyDef.fields.some((n) => (byName.get(n) && isSecret(byName.get(n)!) ? !!view.secrets[n]?.set || (typeof secretDraft[n] === "string" && !!secretDraft[n]) : !isEmpty(values[n]))) ? emptyDef : null
  const formBody = (
    <div className="min-w-0 space-y-6">
      {view.problems.map((p) => <Alert key={p} variant="destructive"><AlertDescription>{p}</AlertDescription></Alert>)}
      {emptyPage && (
        <Alert data-testid="settings-empty"><Inbox /><AlertTitle>{emptyPage.title}</AlertTitle>{emptyPage.description && <AlertDescription>{emptyPage.description}</AlertDescription>}</Alert>
      )}
      {sections.map((s, i) => s.title
        ? <SectionCard key={i} id={`settings-section-${i}`} title={s.title} description={s.description}>{section(s.fields)}</SectionCard>
        : <section key={i} aria-label={view.page.title} className="rounded-xl border bg-card px-4 py-5 sm:px-6">{s.description && <p className="mb-4 text-sm text-muted-foreground">{s.description}</p>}{section(s.fields)}</section>)}
      {sites && (
        <SectionCard id="settings-per-site" title="Per website" description="Values for one website of this project (Settings › Websites). An empty value uses the one above.">
          <div className="space-y-2" data-setting={SITES}>
            <FormCtx.Provider value={formCtx([sites], readOnly)}>
              <FieldList fields={[{ ...sites, title: 'Websites' } as FieldDef]} value={values} onChange={(v) => change({ ...values, [SITES]: (v ?? {})[SITES] })} path="" />
            </FormCtx.Provider>
          </div>
        </SectionCard>
      )}
    </div>
  )
  const side = aside?.(values)
  return (
    <form className="space-y-6" data-testid="plugin-settings-form" data-scope={view.scope} data-page={view.page.id} noValidate
      onSubmit={(e) => { e.preventDefault(); void save() }}
      onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void save() } }}>
      {side ? (
        <div className="@container"><div className="grid gap-6 @4xl:grid-cols-[minmax(0,1fr)_minmax(0,22rem)] @4xl:items-start @6xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
          <div className="w-full max-w-lg min-w-0 @4xl:sticky @4xl:top-4 @4xl:order-last @4xl:max-w-none">{side}</div>
          {formBody}
        </div></div>
      ) : formBody}
      {!readOnly && <SaveBar dirty={dirty} saving={saving} changed={[...changedKeys, ...changedSecrets].map((k) => (k === SITES ? 'Per website' : titleOf(k)))} onDiscard={discard} />}
    </form>
  )
}

/** Issues at a key and below it (`opportunities.minImpressions`). */
function issuesUnder(m: Map<string, ValidationIssue[]>, name: string): ValidationIssue[] {
  const out: ValidationIssue[] = []
  for (const [p, list] of m) if (p === name || p.startsWith(`${name}.`) || p.startsWith(`${name}[`)) out.push(...list)
  return out
}

/** `options.example` becomes the input's placeholder ("e.g. …") unless the option has its own. */
function withExample(f: FieldDef): FieldDef {
  const ex = hintOf<string>(f, 'example')
  if (!ex || hintOf(f, 'placeholder') || f.placeholder) return f
  return { ...f, options: { ...(f.options ?? {}), placeholder: `e.g. ${ex}` } }
}

/** Fields that need the width of the card (lists, objects, long texts, pictures), so the label goes above them. */
function isWide(f: FieldDef, plugin: string, custom: boolean): boolean {
  if (custom) return true
  const w = hintOf<string>(f, 'widget')
  if (w === 'font' || w === 'documentTypes') return true
  const choices = choicesOf(f, plugin)
  if (choices.length && choiceLayout(f, choices) === 'cards') return true
  if (choices.length && choiceLayout(f, choices) === 'radio') return true
  if (f.type === 'number' && hintOf(f, 'slider') === true) return true
  return ['object', 'array', 'text', 'image', 'file'].includes(f.type)
}

/** One setting: label, source, what it does and why, the input, what the plugin does with the value, Reset. */
function SettingRow({ field: f, plugin, value, fallback, readOnly, project, lock, overridden, resetPending, from, inheritedValue, issues, docs, onReset, onUndo, onChange, renderGeneric }: {
  field: FieldDef; plugin: string; value: unknown; fallback: unknown; readOnly: boolean; project: boolean
  lock?: string; overridden: boolean; resetPending: boolean; from: 'default' | 'config'; inheritedValue: unknown
  issues: ValidationIssue[]; docs: { href: string; external: boolean } | null
  onReset: () => void; onUndo: () => void; onChange: (v: unknown) => void; renderGeneric: (readOnly: boolean) => ReactNode
}) {
  const name = f.name
  const id = `setting-${name}`
  const label = f.title ?? name
  const custom = !!usePluginField(f, f.type)
  const wide = isWide(f, plugin, custom)
  const choices = choicesOf(f, plugin)
  const widget = hintOf<string>(f, 'widget')
  const details = hintOf<string>(f, 'details')
  const recommended = hintOf<string | number>(f, 'recommended')
  const unit = hintOf<string>(f, 'unit')
  const effect = hintOf<string>(f, 'effect')
  const shown = isEmpty(value) ? fallback : value
  const [whyOpen, setWhyOpen] = useState(false)

  let control: ReactNode
  if (custom) control = renderGeneric(readOnly)
  else if (widget === 'font' && f.type === 'string') {
    control = <SettingsFontPicker id={id} label={label} value={value} fallback={fallback} readOnly={readOnly} onChange={onChange} allowOther={hintOf(f, 'allowOther') === true}
      choices={choices.map((c) => ({ ...c, group: 'Included with Separe', family: String(c.value) }))}
      otherHint={project ? 'A Google Fonts family name. Install it once in this project (Share images › Fonts) so cards can use it.' : 'A Google Fonts family name. Each project installs it once (Share images); until then its cards use the default font.'} />
  } else if (widget === 'documentTypes' && project && f.type === 'array') control = <SettingsTypeList label={label} value={value} onChange={onChange} readOnly={readOnly} emptyMeans={hintOf<string>(f, 'emptyMeans')} />
  else if (widget === 'datasets' && project && f.type === 'array') control = <SettingsDatasetList label={label} value={value} onChange={onChange} readOnly={readOnly} emptyMeans={hintOf<string>(f, 'emptyMeans')} />
  else if (choices.length && (f.type === 'string' || f.type === 'number')) control = <SettingsChoices id={id} label={label} choices={choices} layout={choiceLayout(f, choices)} value={value} fallback={fallback} readOnly={readOnly} onChange={onChange} />
  else if (f.type === 'number') control = <SettingsNumber id={id} field={f} label={label} value={value} fallback={fallback} readOnly={readOnly} onChange={onChange} />
  else if (f.type === 'color') control = <SettingsColor id={id} label={label} value={value} fallback={fallback} readOnly={readOnly} onChange={onChange} />
  else if (f.type === 'boolean') {
    const on = typeof value === 'boolean' ? value : fallback === true
    control = (
      <div className="flex min-h-9 items-center gap-3">
        <Switch id={id} checked={on} disabled={readOnly} onCheckedChange={(c) => onChange(c)} />
        <span className="text-sm text-muted-foreground" aria-hidden>{on ? hintOf<string>(f, 'onLabel') ?? 'On' : hintOf<string>(f, 'offLabel') ?? 'Off'}</span>
      </div>
    )
  } else control = renderGeneric(readOnly)

  const effectText = effect && !isEmpty(shown) ? effect.replaceAll('{value}', formatSetting(f, shown, plugin)) : null
  const head = (
    <div className="min-w-0 space-y-1">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <label htmlFor={id} className="text-sm leading-snug font-medium">{label}</label>
        <SourceBadge lock={lock} overridden={overridden} resetPending={resetPending} project={project} from={from} />
      </div>
      {f.description && <p className="text-sm leading-relaxed text-muted-foreground" id={`${id}-description`}>{f.description}</p>}
      {(recommended !== undefined || details || docs) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          {recommended !== undefined && <span className="text-muted-foreground" data-testid="setting-recommended">Recommended: <span className="font-medium text-foreground">{typeof recommended === 'number' && unit ? `${recommended} ${unit}` : recommended}</span></span>}
          {details && (
            <button type="button" className="inline-flex items-center gap-1 font-medium text-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none" aria-expanded={whyOpen} aria-controls={`${id}-why`} onClick={() => setWhyOpen((o) => !o)}>
              <Lightbulb className="size-3.5 text-muted-foreground" aria-hidden />Why it matters<ChevronDown className={cn('size-3 transition-transform', whyOpen && 'rotate-180')} aria-hidden />
            </button>
          )}
          {docs && (docs.external
            ? <a href={docs.href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-foreground underline-offset-2 hover:underline"><BookOpen className="size-3.5 text-muted-foreground" aria-hidden />Learn more</a>
            : <Link to={docs.href} className="inline-flex items-center gap-1 font-medium text-foreground underline-offset-2 hover:underline" data-testid="setting-docs"><BookOpen className="size-3.5 text-muted-foreground" aria-hidden />Learn more</Link>)}
        </div>
      )}
      {details && whyOpen && <p id={`${id}-why`} className="rounded-md bg-muted/50 px-3 py-2 text-xs leading-relaxed text-muted-foreground" data-testid="setting-why">{details}</p>}
    </div>
  )
  return (
    <div className="@container py-5 first:pt-0 last:pb-0" data-setting={name} data-overridden={overridden || undefined} data-locked={lock ? true : undefined} data-widget={widget ?? (choices.length ? choiceLayout(f, choices) : f.type)}>
      <div className={cn('grid min-w-0 gap-3', !wide && '@2xl:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] @2xl:gap-8')}>
        {head}
        <div className={cn('min-w-0 space-y-2', !wide && '@2xl:pt-0.5', wide && (f.type === 'number' || (choices.length > 0 && choiceLayout(f, choices) === 'radio')) && 'max-w-2xl')}>
          {control}
          {effectText && <p className="flex items-start gap-1.5 text-xs leading-relaxed text-muted-foreground" data-testid="setting-effect"><MessageSquareText className="mt-px size-3.5 shrink-0" aria-hidden /><span>{effectText}</span></p>}
        </div>
      </div>
      <IssueList issues={issues} className="mt-2" />
      <ResetLine lock={lock} overridden={overridden} resetPending={resetPending} project={project} from={from} readOnly={readOnly}
        inherited={formatSetting(f, inheritedValue, plugin)} hasInherited={!isEmpty(inheritedValue)} onReset={onReset} onUndo={onUndo} label={label} />
    </div>
  )
}

/** The fields marked `advanced`, folded away until someone needs them (open when one is set or has a problem). */
function AdvancedGroup({ open: initiallyOpen, count, children, first }: { open: boolean; count: number; children: ReactNode; first?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen)
  return (
    <Collapsible open={open} onOpenChange={setOpen} className={cn(!first && 'mt-5 border-t pt-4')} data-testid="settings-advanced">
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="-ml-2 gap-1.5 text-muted-foreground">
          <ChevronDown className={cn('size-4 transition-transform', !open && '-rotate-90')} aria-hidden />Advanced<span className="text-xs font-normal">({count})</span>
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="divide-y pt-4">{children}</CollapsibleContent>
    </Collapsible>
  )
}

const inheritedName = (project: boolean, from: 'default' | 'config') => (project && from === 'config' ? 'the server\'s default (set in its separe.config)' : 'the default')

/** Where the value comes from, next to the label. */
function SourceBadge({ lock, overridden, resetPending, project, from }: { lock?: string; overridden: boolean; resetPending: boolean; project: boolean; from: 'default' | 'config' }) {
  const cls = 'h-5 gap-1 px-1.5 text-[11px] font-normal'
  if (lock) return <Badge variant="outline" className={cls} data-testid="setting-locked-badge"><Lock className="size-3" aria-hidden />Set in code</Badge>
  if (resetPending) return null
  if (overridden) return <Badge variant="secondary" className={cls} data-testid="setting-overridden">{project ? <Users className="size-3" aria-hidden /> : null}{project ? 'Set for this project' : 'Changed'}</Badge>
  if (project && from !== 'default') {
    return <Badge variant="outline" className={cn(cls, 'text-muted-foreground')} data-testid="setting-inherited"><Server className="size-3" aria-hidden />{from === 'config' ? 'Server default, set in code' : 'Default'}</Badge>
  }
  return null
}

/** Reset (and what it gives), Undo, or the lock's reason. */
function ResetLine({ lock, overridden, resetPending, project, from, readOnly, inherited, hasInherited, onReset, onUndo, label }: {
  lock?: string; overridden: boolean; resetPending: boolean; project: boolean; from: 'default' | 'config'; readOnly: boolean
  inherited: string; hasInherited: boolean; onReset: () => void; onUndo: () => void; label: string
}) {
  if (lock) return <p className="mt-2 text-xs text-muted-foreground" data-testid="setting-locked">{lock}</p>
  const target = inheritedName(project, from)
  if (resetPending) {
    return (
      <p className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        <span data-testid="setting-reset-pending">Goes back to {target}{hasInherited ? ` (${inherited})` : ''} when you save.</span>
        {!readOnly && <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={onUndo}>Undo</Button>}
      </p>
    )
  }
  if (!overridden) return null
  return (
    <div className="mt-2 flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      {hasInherited && <span>{project ? (from === 'default' ? 'Default' : 'Server') : 'Default'}: <span className="font-medium text-foreground" data-testid="setting-inherited-value">{inherited}</span></span>}
      {!readOnly && (
        <Tooltip><TooltipTrigger asChild>
          <Button type="button" variant="ghost" size="xs" className="h-6 gap-1 px-1.5 text-xs text-muted-foreground" onClick={onReset} data-testid="setting-reset" aria-label={`Reset ${label} to ${target}`}>
            <RotateCcw className="size-3" aria-hidden />Reset
          </Button>
        </TooltipTrigger><TooltipContent>Use {target} again</TooltipContent></Tooltip>
      )}
    </div>
  )
}

/** Secrets are write-only: undefined = keep, null = remove, a string = replace. */
function SecretRow({ field, info, project, value, onChange, readOnly, issues }: {
  field: FieldDef; info: SettingsSecret; project: boolean; value: string | null | undefined
  onChange: (v: string | null | undefined) => void; readOnly: boolean; issues?: ValidationIssue[]
}) {
  const name = field.name
  const id = `secret-${name}`
  const editing = typeof value === 'string'
  const own = project ? info.source === 'project' : info.source === 'instance'
  const lockedByConfig = info.source === 'config' && !project
  const example = hintOf<string>(field, 'example')
  const state: ReactNode = value === null ? <Badge variant="outline" className="h-5 px-1.5 text-[11px] text-destructive">{project && own ? 'Removed on save: the server\'s default applies' : 'Removed on save'}</Badge>
    : !info.set ? <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal text-muted-foreground">Not set</Badge>
    : info.source === 'config' ? <Badge variant="outline" className="h-5 gap-1 px-1.5 text-[11px] font-normal"><Lock className="size-3" aria-hidden />Set in code</Badge>
    : <Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-normal">{info.hint ? `Saved · ${info.hint}` : 'Saved'}</Badge>
  return (
    <div className="space-y-2 py-5 first:pt-0 last:pb-0" data-setting={name} data-secret={name} data-secret-source={info.source ?? 'none'}>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="flex items-center gap-1.5 text-sm font-medium"><KeyRound className="size-3.5 text-muted-foreground" aria-hidden />{field.title ?? name}</label>
        {state}
      </div>
      {field.description && <p className="-mt-1 text-sm text-muted-foreground">{field.description}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {editing || !own ? (
          <Input id={id} type="password" {...noAutofill(true)} value={value ?? ''} readOnly={readOnly || lockedByConfig} disabled={readOnly || lockedByConfig}
            placeholder={info.set ? (project && !own ? 'Use this project\'s own key' : 'New value') : example ? `e.g. ${example}` : 'Not set'}
            onChange={(e) => onChange(e.target.value === '' ? (own ? '' : undefined) : e.target.value)} className="max-w-md min-w-0 flex-1 font-mono" aria-invalid={issues?.length ? true : undefined} />
        ) : (
          <Input id={id} value="••••••••••••" readOnly disabled className="max-w-md min-w-0 flex-1 font-mono" aria-label={`${field.title ?? name} (saved)`} />
        )}
        {!readOnly && own && !editing && value !== null && <Button type="button" variant="outline" size="sm" onClick={() => onChange('')}>Replace</Button>}
        {!readOnly && own && value !== null && <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)} data-testid="secret-remove">Remove</Button>}
        {!readOnly && value !== undefined && <Button type="button" variant="ghost" size="sm" onClick={() => onChange(undefined)}>Keep current</Button>}
      </div>
      {lockedByConfig && <p className="text-xs text-muted-foreground">Set in the server's separe.config; change it there and restart.</p>}
      {project && (info.source === 'instance' || info.source === 'config') && !editing && <p className="text-xs text-muted-foreground">The server's separe.config sets it for every project. Enter a key to use this project's own.</p>}
      {!info.set && !project && <p className="text-xs text-muted-foreground">Stored encrypted. Nobody can read it back, not even admins; replace it when it changes.</p>}
      {issues?.map((i, n) => <p key={n} className="text-xs text-destructive">{i.message}</p>)}
    </div>
  )
}

/** Sticky at the bottom of the page while there are unsaved changes; quiet otherwise. */
function SaveBar({ dirty, saving, changed, onDiscard }: { dirty: boolean; saving: boolean; changed: string[]; onDiscard: () => void }) {
  return (
    <div className={cn('sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center justify-end gap-2 border-t bg-background/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-xl sm:border',
      !dirty && 'static border-transparent bg-transparent backdrop-blur-none')} data-testid="settings-save-bar" data-dirty={dirty || undefined}>
      {dirty && <span className="mr-auto min-w-0 text-sm text-muted-foreground" aria-live="polite">Unsaved changes: {changed.join(', ')}</span>}
      {dirty && <Button type="button" variant="ghost" onClick={onDiscard} disabled={saving} data-testid="settings-discard"><RotateCcw />Discard</Button>}
      <Button type="submit" disabled={!dirty || saving} data-testid="settings-save" title={`Save (${modKey}S)`}>{saving ? <Loader2 className="animate-spin" /> : <Save />}Save</Button>
    </div>
  )
}
