// Type builder: the settings of one field in plain words. Basics (title, name, help text), what the kind needs (options,
// the types a reference points at, a slug's source …), rules, the default value, visibility (hidden always or "hide
// when", read-only), translation and layout (width, tab, fieldset). Anything else stays editable as JSON under Advanced.
// A read-only builder shows the same facts as text (FieldFacts): nothing in it looks editable.
// TES-480: the options a field type declares in its `optionsSchema` (GET /v1/field-types; plugin field types too) get a
// generated form (TypeOptionsForm), and a saved field renames at any depth (the path goes to rename_field).
import { useEffect, useId, useState, type ReactNode } from 'react'
import { Lock, PencilLine, X } from 'lucide-react'
import {
  CONDITION_WORDS, FIELD_NAME_HINT, camelName, conditionValue, fieldGroups, groupValue, inverseFor, takesInverse, nameFromTitle, privateReason, formReferenceOf, formReferencePatch, kindInfo, kindOf, linesToOptions, optionControls, optionLines, optionPatch, optionValue, renamePath, ruleOf, simpleCondition, titleFromName, withRule,
  type BuilderContext, type Draft, type DraftField, type Found, type Json, type OptionControl,
} from '@separecms/type-editor'
import { Button } from '@/components/ui/button'
import { Notice } from '@/components/app/Notice'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { CodeBlock } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { paletteIcon } from './kinds'
import { Facts } from './TypeOptions'
import { TabPicker } from './TabPicker' // TES-859
import { PRIVATE_HINT } from '@/components/app/Private' // TES-858
import { ComputedSettings } from './ComputedSettings' // TES-482 (N2)
import { ReferenceSettings } from '@/components/forms/ReferenceSettings' // TES-686: a website form's linked document

export interface SettingsProps {
  draft: Draft
  found: Found
  ctx: BuilderContext
  problems: string[]
  readOnly: boolean
  /** The project has more than one language and the type keeps translations in its fields. */
  canLocalize: boolean
  /** May this person rename saved fields (admins: it moves values in every dataset)? */
  canRename: boolean
  /** Change the field: a patch (undefined removes a key). `merge`: typing in one input is one undo step. */
  update: (patch: Json, merge?: string) => void
  replace: (json: Json) => void
  rename: () => void
  /** The server's field type registry (GET /v1/field-types), by name: titles and the options each type takes. */
  fieldTypes?: ReadonlyMap<string, FieldTypeInfo>
  /** Close the panel (a side panel shows the button; a sheet has its own). */
  onClose?: () => void
}

export interface FieldTypeInfo { name: string; title?: string; description?: string; optionsSchema?: unknown; plugin?: string }

/** Options the panel has its own control for (per kind), so the generated form does not ask twice. */
const OWN_CONTROLS: Record<string, string[]> = {
  select: ['list', 'layout'], multiSelect: ['list', 'layout'], tags: ['list', 'layout'], slug: ['source'], longText: ['rows'], image: ['hotspot', 'points'], gallery: ['hotspot'], file: ['accept'], user: ['multiple'],
  phone: ['inputType'], boolean: ['consent', 'consentText'],
}
/** Kinds the palette shapes itself (rich text, lists, references): their array and reference options stay in JSON. */
const NO_GENERATED = new Set(['richText', 'list', 'references', 'reference', 'array', 'rollup', 'formula'])
/** TES-482 (N2): computed kinds store nothing: no rules, no default, no read-only switch, no translation. */
const COMPUTED_KINDS = new Set(['rollup', 'formula'])

const NONE = '__none'
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const TEXT_KINDS = new Set(['text', 'longText', 'slug', 'email', 'url'])
const LOCALIZABLE = new Set(['text', 'longText', 'richText', 'slug', 'url', 'image', 'file'])
/** TES-858: fields that can be private (not URLs, values computed when read, or text without a value). */
const PRIVATE_KINDS = (kind: string, f: Json) => kind !== 'message' && !['slug', 'rollup', 'formula', 'inverse'].includes(String(f.type))
const DEFAULTABLE = new Set(['text', 'longText', 'number', 'boolean', 'select', 'email', 'url', 'date', 'color', 'range'])
const LIST_KINDS = new Set(['tags', 'multiSelect', 'references', 'list', 'gallery'])
const WIDTHS: [string, string][] = [['full', 'Full width'], ['1/2', 'Half'], ['1/3', 'One third'], ['2/3', 'Two thirds'], ['1/4', 'One quarter'], ['3/4', 'Three quarters']]

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="space-y-3 border-t px-4 py-4"><h3 className="text-sm font-semibold">{title}</h3>{children}</section>
}

function Row({ label, hint, children, htmlFor }: { label: string; hint?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return <div className="space-y-1.5"><Label htmlFor={htmlFor} className="text-sm">{label}</Label>{children}{hint && <p className="text-xs text-muted-foreground">{hint}</p>}</div>
}

function Toggle({ label, hint, checked, onChange, disabled }: { label: string; hint?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId()
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0"><Label htmlFor={id} className="text-sm">{label}</Label>{hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}</div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </div>
  )
}

/** A number input that stores a number or nothing. */
function NumberBox({ id, value, onChange, disabled, placeholder, min }: { id?: string; value: unknown; onChange: (v: number | undefined) => void; disabled?: boolean; placeholder?: string; min?: number }) {
  return <Input id={id} type="number" inputMode="decimal" min={min} disabled={disabled} placeholder={placeholder} value={typeof value === 'number' ? value : ''}
    onChange={(e) => onChange(e.target.value === '' || Number.isNaN(Number(e.target.value)) ? undefined : Number(e.target.value))} />
}

/** The field's JSON, applied when it parses. */
function Advanced({ field, readOnly, replace }: { field: DraftField; readOnly: boolean; replace: (json: Json) => void }) {
  const json = JSON.stringify(clean(field), null, 2)
  const [text, setText] = useState(json)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { setText(json); setError(null) }, [json])
  const apply = () => {
    if (text === json) return
    try {
      const v = JSON.parse(text)
      if (!isObj(v) || typeof v.type !== 'string') throw new Error('The field is an object with a "type"')
      if (field._saved && v.name !== field._saved) throw new Error('Rename a saved field with Rename, so its values move too')
      setError(null); replace(v)
    } catch (e) { setError(e instanceof Error ? e.message : 'Not valid JSON') }
  }
  return (
    <details className="group border-t px-4 py-3">
      <summary className="cursor-pointer text-sm font-semibold outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/60">Advanced: the field as JSON</summary>
      <div className="mt-3 space-y-2">
        <p className="text-xs text-muted-foreground">Everything the schema knows about this field, including options the builder has no control for. Changes apply when you leave the box.</p>
        <Textarea value={text} readOnly={readOnly} spellCheck={false} rows={Math.min(18, text.split('\n').length + 1)} aria-label="Field JSON" aria-invalid={!!error || undefined}
          className="font-mono text-xs" onChange={(e) => setText(e.target.value)} onBlur={apply} />
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      </div>
    </details>
  )
}

/** The head of the panel: what the field is, and the close button of a side panel. */
function Head({ field, ctx, onClose }: { field: DraftField; ctx: BuilderContext; onClose?: () => void }) {
  const info = kindInfo(field, ctx)
  const Icon = paletteIcon(info)
  return (
    <div className="flex items-center gap-2.5 border-b px-4 py-3">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background text-muted-foreground"><Icon className="size-4" aria-hidden /></span>
      <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold" data-testid="field-settings-title">{String(field.title || (field.name ? titleFromName(String(field.name)) : 'Field'))}</p><p className="truncate text-xs text-muted-foreground">{info.title} · {info.description}</p></div>
      {onClose && <Button type="button" variant="ghost" size="icon-sm" aria-label="Close the field settings" onClick={onClose} data-testid="field-settings-close"><X /></Button>}
    </div>
  )
}

const clean = (n: Json): Json => Object.fromEntries(Object.entries(n).filter(([k]) => !k.startsWith('_')).map(([k, v]) => [k, (k === 'fields' || k === 'of') && Array.isArray(v) ? v.map((x) => (isObj(x) ? clean(x) : x)) : v]))
const RULE_WORDS: Record<string, string> = { min: 'Smallest or shortest', max: 'Largest or longest', length: 'Exact length', integer: 'Whole numbers only', regex: 'Pattern', unique: 'Unique' }
const OWN_OPTIONS = new Set(['list', 'layout', 'source', 'rows', 'hotspot', 'accept', 'placeholder'])
const say = (v: unknown): ReactNode => (typeof v === 'boolean' ? (v ? 'Yes' : 'No') : typeof v === 'string' || typeof v === 'number' ? String(v) : <code className="font-mono text-xs">{JSON.stringify(v)}</code>)

/** A field of a read-only builder: what the settings say, as text. */
function FieldFacts({ draft, found, ctx, canLocalize, onClose }: Pick<SettingsProps, 'draft' | 'found' | 'ctx' | 'canLocalize' | 'onClose'>) {
  const f = found.node
  const kind = kindOf(f, ctx)
  const rule = ruleOf(f)
  const options = isObj(f.options) ? f.options : {}
  const refNode: Json | null = f.type === 'reference' || f.type === 'byline' ? f : f.type === 'array' && f.of?.length === 1 && f.of[0].type === 'reference' ? f.of[0] : null // TES-569: a byline points at people
  const typeTitle = (name: string) => [...ctx.documentTypes, ...ctx.taxonomies].find((t) => t.name === name)?.title ?? name
  const refTo = refNode && Array.isArray(refNode.to) ? refNode.to.filter(isObj).map((t) => typeTitle(String(t.type))) : []
  const choices = kind === 'select' || kind === 'multiSelect' ? linesToOptions(optionLines(f)) : []
  const cond = simpleCondition(f)
  const sibling = (name: string) => { const x = found.list.find((s) => s.name === name); return String(x?.title || name) }
  const defaultValue = f.initialValue
  const tab = fieldGroups(f).map((g) => draft.def.groups?.find((x) => x.name === g)?.title ?? g).join(', ') || undefined // TES-859: every tab it shows on
  const fieldset = typeof f.fieldset === 'string' ? draft.def.fieldsets?.find((g) => g.name === f.fieldset)?.title ?? f.fieldset : undefined
  const width = WIDTHS.find(([v]) => v === f.width)?.[1] ?? 'Full width'
  const more = Object.entries(options).filter(([k]) => !OWN_OPTIONS.has(k))
  const rules = Object.entries(rule).filter(([k, v]) => k in RULE_WORDS && v !== undefined && v !== false)
  const path = found.path.join('.')
  return (
    <div data-testid="field-settings" data-readonly className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <Head field={f} ctx={ctx} onClose={onClose} />
      <div className="@container divide-y">
        <section className="space-y-3 px-4 py-4">
          <h3 className="text-sm font-semibold">Basics</h3>
          <Facts items={[
            ['Title', String(f.title || (f.name ? titleFromName(String(f.name)) : ''))],
            ['Name', <code className="font-mono text-xs">{found.depth === 0 ? String(f.name ?? '') : path}</code>],
            ['Help text', f.description ? String(f.description) : <span className="text-muted-foreground">None</span>],
            (f.placeholder ?? options.placeholder) != null && ['Placeholder', String(f.placeholder ?? options.placeholder)],
          ]} />
        </section>
        {/* TES-482 (N2): a computed field shows how it is computed and its preview, read-only. */}
        {COMPUTED_KINDS.has(kind) && <ComputedSettings draft={draft} field={f} update={() => {}} readOnly />}
        {!COMPUTED_KINDS.has(kind) && (choices.length > 0 || refNode || kind === 'slug' || more.length > 0 || options.rows != null || options.hotspot != null || options.accept != null || kind === 'user') && (
          <section className="space-y-3 px-4 py-4">
            <h3 className="text-sm font-semibold">Options</h3>
            <Facts items={[
              choices.length > 0 && ['Options', <ul className="space-y-0.5">{choices.map((o, i) => <li key={i}>{isObj(o) ? <>{String(o.title)} <code className="font-mono text-xs text-muted-foreground">{String(o.value)}</code></> : String(o)}</li>)}</ul>],
              choices.length > 0 && options.layout != null && ['Shown as', options.layout === 'radio' ? 'Radio buttons' : String(options.layout)],
              refNode && ['Points at', refTo.length ? refTo.join(', ') : <span className="text-muted-foreground">Nothing yet</span>],
              refNode && f.type !== 'byline' && [kind.startsWith('taxonomy:') ? 'Several terms' : 'Several documents', say(f.type === 'array')],
              isObj(f.inverse) && ['On the other side', String(f.inverse.title ?? titleFromName(String(f.inverse.name)))], // TES-911
              kind === 'user' && ['Several people', say(f.multiple === true)],
              kind === 'slug' && ['Made from', typeof options.source === 'string' ? sibling(options.source) : 'Typed by hand'],
              options.rows != null && ['Rows', say(options.rows)],
              options.hotspot != null && ['Focal point and crop', say(options.hotspot)],
              options.accept != null && ['Accepted files', say(options.accept)],
              ...more.map(([k, v]) => [titleFromName(k), say(v)] as const),
            ]} />
          </section>
        )}
        {kind !== 'message' && (
          <section className="space-y-3 px-4 py-4">
            <h3 className="text-sm font-semibold">Rules</h3>
            <Facts items={[['Required', isObj(rule.required) ? 'While a condition holds' : say(rule.required === true)], ...rules.map(([k, v]) => [RULE_WORDS[k], say(v)] as const)]} />
          </section>
        )}
        <section className="space-y-3 px-4 py-4">
          <h3 className="text-sm font-semibold">Editing</h3>
          <Facts items={[
            defaultValue !== undefined && ['Default value', say(defaultValue)],
            ['Hidden', f.hidden === true ? 'Always' : cond ? `When ${sibling(cond.field)} ${(CONDITION_WORDS.find((w) => w.op === cond.op)?.title ?? cond.op).toLowerCase()}${cond.value === undefined ? '' : ` ${String(cond.value)}`}` : isObj(f.hidden) ? 'When a condition with several rules holds' : 'Never'],
            kind !== 'message' && ['Read-only', isObj(f.readOnly) ? 'While a condition holds' : say(f.readOnly === true)],
            canLocalize && LOCALIZABLE.has(kind) && ['A value per language', say(f.localized === true)],
            found.depth === 0 && draft.def.type === 'document' && ['Private', privateReason(draft.def, f) ?? 'No'], // TES-858
            typeof f.audience === 'string' && ['Audience', f.audience === 'public' ? 'Public' : f.audience === 'private' ? 'Private' : 'Team'],
          ]} />
        </section>
        <section className="space-y-3 px-4 py-4">
          <h3 className="text-sm font-semibold">Layout</h3>
          <Facts items={[['Width', width], found.depth === 0 && [fieldGroups(f).length > 1 ? 'Tabs' : 'Tab', tab ?? 'No tab'], found.depth === 0 && fieldset !== undefined && ['Fieldset', fieldset]]} />
        </section>
        <details className="px-4 py-3">
          <summary className="cursor-pointer text-sm font-semibold outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/60">The field as JSON</summary>
          <CodeBlock code={JSON.stringify(clean(f), null, 2)} lang="json" wrap={false} label="Field JSON" className="mt-3" />
        </details>
      </div>
    </div>
  )
}

export function FieldSettings(props: SettingsProps) {
  return props.readOnly ? <FieldFacts draft={props.draft} found={props.found} ctx={props.ctx} canLocalize={props.canLocalize} onClose={props.onClose} /> : <FieldForm {...props} />
}

function FieldForm({ draft, found, ctx, problems, readOnly, canLocalize, canRename, update, replace, rename, fieldTypes, onClose }: SettingsProps) {
  const f = found.node
  const id = useId()
  const kind = kindOf(f, ctx)
  const top = found.depth === 0
  const rule = ruleOf(f)
  const options = isObj(f.options) ? f.options : {}
  const setOption = (key: string, value: unknown, merge?: string) => {
    const next = { ...options }
    if (value === undefined || value === '' || value === false) delete next[key]; else next[key] = value
    update({ options: Object.keys(next).length ? next : undefined }, merge)
  }
  const setRule = (key: string, value: unknown, merge?: string) => update({ validation: withRule(f, key, value) }, merge)
  // The name follows the title until it is typed by hand. TES-758: the name a title gives is free in the field's list
  // ("tags2" when "tags" is taken), so a new title never takes another field's name.
  const follows = () => !f.name || f.name === nameFromTitle(found.list, f._k, String(f.title ?? '')) || f.name === camelName(String(f.title ?? ''))
  const [nameEdited, setNameEdited] = useState(() => !follows())
  useEffect(() => { setNameEdited(!follows()) }, [f._k]) // eslint-disable-line react-hooks/exhaustive-deps
  const saved = !!f._saved
  const path = saved ? renamePath(draft, f._k) : null
  const isForm = draft.def.form != null && typeof draft.def.form === 'object'
  const typeInfo = fieldTypes?.get(String(f.type))
  const generated = NO_GENERATED.has(kind) || kind.startsWith('taxonomy:') || kind.startsWith('group:') ? []
    : optionControls(typeInfo?.optionsSchema, [...(OWN_CONTROLS[kind] ?? []), ...(TEXT_KINDS.has(kind) ? ['placeholder', 'layout', 'direction'] : [])])
  const siblings = found.list.filter((x) => x._k !== f._k && typeof x.name === 'string')
  const computed = COMPUTED_KINDS.has(kind)

  // References: the reference itself, or the one member of a list of references.
  const refNode: Json | null = f.type === 'reference' || f.type === 'byline' ? f : f.type === 'array' && f.of?.length === 1 && f.of[0].type === 'reference' ? f.of[0] : null // TES-569: a byline points at people
  const refTo = refNode && Array.isArray(refNode.to) ? refNode.to.filter(isObj).map((t) => String(t.type)) : []
  // The types a reference may point at: the schema's document types, and the type being edited (a related post).
  const refTargets = ctx.documentTypes.concat(ctx.documentTypes.some((t) => t.name === draft.def.name) || draft.def.type !== 'document' ? [] : [{ name: draft.def.name, title: `${String(draft.def.title ?? draft.def.name)} (this type)` }])
  const patchRef = (patch: Json) => {
    if (!refNode) return
    const next: Json = { ...refNode, ...patch }
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k]
    if (f.type === 'reference' || f.type === 'byline') update(patch); else update({ of: [next] })
  }
  const inverse = isObj(f.inverse) ? f.inverse : null // TES-911: the relation on the other side
  const isTax = kind.startsWith('taxonomy:')
  const refOptions = refNode && isObj(refNode.options) ? refNode.options : {}
  const setRefOption = (key: string, on: boolean) => { const next = { ...refOptions }; if (on) next[key] = true; else delete next[key]; patchRef({ options: Object.keys(next).length ? next : undefined }) }
  const several = (on: boolean) => {
    if (!refNode) return
    const ref: Json = { type: 'reference', to: refNode.to, ...(refNode.options ? { options: refNode.options } : {}), ...(refNode.weak ? { weak: true } : {}) }
    update(on ? { type: 'array', of: [ref], to: undefined, weak: undefined, options: undefined } : { type: 'reference', to: ref.to, options: ref.options, weak: ref.weak, of: undefined })
  }

  const cond = simpleCondition(f)
  // TES-517 C8: `hidden` is true (always) or a condition (hidden while it holds), as in Sanity.
  const complexCondition = isObj(f.hidden) && !cond
  const condWord = CONDITION_WORDS.find((w) => w.op === cond?.op)
  const setCondition = (next: { field?: string; op?: string; value?: unknown } | null) => {
    if (!next || !next.field) { update({ hidden: undefined }); return }
    const op = next.op ?? '=='
    const needs = CONDITION_WORDS.find((w) => w.op === op)?.value ?? true
    update({ hidden: { field: next.field, op, ...(needs ? { value: next.value ?? '' } : {}) } }, `cond-${f._k}`)
  }

  const defaultValue = f.initialValue
  const setDefault = (v: unknown, merge?: string) => update({ initialValue: v === '' || v === undefined ? undefined : v }, merge)
  const groups = draft.def.groups ?? []
  const fieldsets = draft.def.fieldsets ?? []
  // TES-858: private because of its tab or fieldset (its own switch then cannot make it public).
  const inherited = top ? privateReason(draft.def, { ...f, visibility: undefined }) : null

  return (
    <div data-testid="field-settings" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <Head field={f} ctx={ctx} onClose={onClose} />
      {problems.length > 0 && (
        <Notice tone="bad" size="sm" className="mx-4 mt-3 w-auto"><ul className="space-y-1">{problems.map((m, i) => <li key={i}>{m}</li>)}</ul></Notice>
      )}
      <fieldset disabled={readOnly} className="min-w-0 border-0 p-0 [&>section:first-child]:border-t-0">
        <Section title="Basics">
          <Row label="Title" htmlFor={`${id}-title`} hint="The label editors see.">
            <Input id={`${id}-title`} value={String(f.title ?? '')} placeholder={f.name ? titleFromName(String(f.name)) : undefined} onChange={(e) => update({ title: e.target.value || undefined, ...(!saved && !nameEdited ? { name: nameFromTitle(found.list, f._k, e.target.value) ?? f.name } : {}) }, `title-${f._k}`)} />
          </Row>
          <Row label="Name" htmlFor={`${id}-name`} hint={saved
            ? path ? `The key in the API${top ? '' : ` (${path})`}. Renaming a saved field moves its values in every document.` : 'The key in the API. Save the type first; then this field can be renamed with its values.'
            : `The key in the API and in queries. ${FIELD_NAME_HINT}`}>
            <div className="flex gap-2">
              <div className="relative min-w-0 flex-1">
                <Input id={`${id}-name`} value={String(f.name ?? '')} readOnly={saved} className={cn('font-mono text-xs', saved && 'bg-muted/50 pr-8')}
                  onChange={(e) => { setNameEdited(true); update({ name: e.target.value.replace(/\s+/g, '') }, `name-${f._k}`) }} />
                {saved && <Lock className="pointer-events-none absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />}
              </div>
              {saved && path && <Button type="button" variant="outline" size="sm" className="h-9" onClick={rename} disabled={!canRename} title={canRename ? undefined : 'Only project admins rename saved fields'}><PencilLine />Rename</Button>}
            </div>
          </Row>
          <Row label={kind === 'message' ? 'Note text' : 'Help text'} htmlFor={`${id}-help`} hint={kind === 'message' ? 'Shown in the form. Markdown works.' : 'A short hint under the label. Optional.'}>
            <Textarea id={`${id}-help`} rows={2} className="min-h-0" value={String(f.description ?? '')} onChange={(e) => update({ description: e.target.value || undefined }, `help-${f._k}`)} />
          </Row>
          {TEXT_KINDS.has(kind) && (
            <Row label="Placeholder" htmlFor={`${id}-ph`} hint="Grey text in the empty input.">
              <Input id={`${id}-ph`} value={String(f.placeholder ?? options.placeholder ?? '')} onChange={(e) => update({ placeholder: e.target.value || undefined }, `ph-${f._k}`)} />
            </Row>
          )}
        </Section>

        {/* TES-482 (N2): rollups and formulas: their own settings, checked and previewed by the server. */}
        {computed && <ComputedSettings draft={draft} field={f} update={update} readOnly={readOnly} />}

        {(kind === 'select' || kind === 'multiSelect') && (
          <Section title="Options">
            <OptionsBox id={`${id}-opts`} field={f} onChange={(list) => setOption('list', list, `opts-${f._k}`)} />
            {kind === 'select' && <Toggle label="Show as radio buttons" hint="Instead of a dropdown. Good for two to five options." checked={options.layout === 'radio'} onChange={(v) => setOption('layout', v ? 'radio' : undefined)} />}
          </Section>
        )}

        {/* TES-686: a website form's reference field: the Submissions form builder's own settings (public types, several, at most). */}
        {refNode && isForm && (
          <Section title="Linked document">
            <ReferenceSettings id={id} row={formReferenceOf(f)} set={(patch) => {
              const cur = formReferenceOf(f)
              const to = patch.to === undefined ? cur.to : typeof patch.to === 'string' ? [patch.to] : patch.to
              update(formReferencePatch(f, { to, multiple: patch.multiple ?? cur.multiple, max: 'max' in patch ? patch.max : cur.max }))
            }} />
          </Section>
        )}

        {refNode && !isTax && !isForm && (
          <Section title="Relation">
            <p className="text-sm font-medium">Points at</p>
            <div role="group" aria-label="Document types this field may point at" className="max-h-48 space-y-0.5 overflow-y-auto rounded-lg border p-1">
              {refTargets.map((t) => (
                <label key={t.name} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent">
                  <Checkbox checked={refTo.includes(t.name)} onCheckedChange={(c) => patchRef({ to: (c ? [...refTo, t.name] : refTo.filter((x) => x !== t.name)).map((type) => ({ type })) })} />
                  <span className="min-w-0 flex-1 truncate">{t.title}</span><code className="font-mono text-[11px] text-muted-foreground">{t.name}</code>
                </label>
              ))}
              {!refTargets.length && <p className="p-2 text-sm text-muted-foreground">No document types to point at yet.</p>}
            </div>
            {f.type !== 'byline' && <Toggle label="Several documents" hint="A list in an order editors choose." checked={f.type === 'array'} onChange={several} />}
            {takesInverse(draft.def, f, top) && (
              <>
                <Toggle label="Show on the other side" hint="The documents it points at list this relation too. Computed: nothing is stored there." checked={!!inverse} onChange={(on) => update({ inverse: on ? inverseFor(draft.def) : undefined })} />
                {inverse && (
                  <div className="grid grid-cols-2 gap-2" data-testid="relation-inverse">
                    <Row label="Title there" htmlFor={`${id}-inv-title`}>
                      <Input id={`${id}-inv-title`} value={String(inverse.title ?? '')} placeholder={titleFromName(String(inverse.name ?? ''))} onChange={(e) => update({ inverse: { ...inverse, title: e.target.value || undefined } }, `inv-title-${f._k}`)} />
                    </Row>
                    <Row label="Name there" htmlFor={`${id}-inv-name`}>
                      <Input id={`${id}-inv-name`} className="font-mono text-xs" value={String(inverse.name ?? '')} onChange={(e) => update({ inverse: { ...inverse, name: e.target.value.replace(/\s+/g, '') } }, `inv-name-${f._k}`)} />
                    </Row>
                  </div>
                )}
              </>
            )}
          </Section>
        )}

        {isTax && (
          <Section title="Terms">
            <Toggle label="Several terms" hint="Off: editors pick exactly one term." checked={f.type === 'array'} onChange={several} />
            <Toggle label="Editors may add terms" hint="A term that does not exist yet is created from the field." checked={refOptions.allowCreate === true} onChange={(v) => setRefOption('allowCreate', v)} />
            {ctx.taxonomies.find((t) => `taxonomy:${t.name}` === kind)?.hierarchical && <Toggle label="Only the last level" hint="Terms that have sub-terms cannot be picked." checked={refOptions.leafOnly === true} onChange={(v) => setRefOption('leafOnly', v)} />}
          </Section>
        )}

        {kind === 'user' && <Section title="People"><Toggle label="Several people" checked={f.multiple === true} onChange={(v) => update({ multiple: v || undefined })} /></Section>}

        {kind === 'slug' && (
          <Section title="Made from">
            <Row label="Source field" hint="The slug is generated from this field's text.">
              <Select value={typeof options.source === 'string' ? options.source : NONE} onValueChange={(v) => setOption('source', v === NONE ? undefined : v)}>
                <SelectTrigger className="w-full" aria-label="Source field"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value={NONE}>None (typed by hand)</SelectItem>{siblings.filter((x) => x.type === 'string').map((x) => <SelectItem key={x._k} value={String(x.name)}>{String(x.title || x.name)}</SelectItem>)}</SelectContent>
              </Select>
            </Row>
          </Section>
        )}

        {kind === 'longText' && <Section title="Size"><Row label="Rows" htmlFor={`${id}-rows`} hint="The height of the box."><NumberBox id={`${id}-rows`} min={1} value={options.rows} onChange={(v) => setOption('rows', v, `rows-${f._k}`)} /></Row></Section>}
        {kind === 'image' && <Section title="Image">
          <Toggle label="Focal point and crop" hint="Editors mark what must stay visible when the image is cropped." checked={options.hotspot === true} onChange={(v) => setOption('hotspot', v)} />
          {/* TES-573: points (shoppable images); which types a point may link to, a URL switch and a maximum are in the JSON (options.points) */}
          <Toggle label="Points on the image" hint="Editors mark items on the image and link each to a document or a URL, as in a shoppable lookbook." checked={options.points === true || isObj(options.points)} onChange={(v) => setOption('points', v ? (isObj(options.points) ? options.points : true) : undefined)} />
        </Section>}
        {/* TES-685: the image field's switch, for each image of a gallery */}
        {kind === 'gallery' && <Section title="Images"><Toggle label="Focal point and crop" hint="Editors mark what must stay visible when each image is cropped." checked={options.hotspot === true} onChange={(v) => setOption('hotspot', v)} /></Section>}
        {kind === 'file' && <Section title="File"><Row label="Accepted files" htmlFor={`${id}-accept`} hint='MIME types, e.g. "application/pdf". Empty: any file.'><Input id={`${id}-accept`} value={String(options.accept ?? '')} onChange={(e) => setOption('accept', e.target.value, `accept-${f._k}`)} /></Row></Section>}

        {isForm && kind === 'boolean' && (
          <Section title="Consent">
            <Toggle label="Consent the visitor must give" hint="The form cannot be sent without the tick, and the wording is stored with each submission." checked={options.consent === true}
              onChange={(v) => update({ options: v ? { ...options, consent: true, consentText: String(f.title ?? '') || 'I agree that my details are stored to answer my request.' } : (() => { const { consent: _c, consentText: _t, ...rest } = options; return Object.keys(rest).length ? rest : undefined })(), validation: withRule(f, 'required', v) })} />
          </Section>
        )}

        {generated.length > 0 && (
          <Section title={typeInfo?.plugin ? `Options · from the plugin ${typeInfo.plugin}` : 'More options'}>
            <div className="space-y-3" data-testid="generated-options" data-type={String(f.type)}>
              {generated.map((c) => <GeneratedOption key={c.key} control={c} value={optionValue(f, c.key)} onChange={(v, merge) => update(optionPatch(f, c.key, v), merge ? `opt-${c.key}-${f._k}` : undefined)} />)}
            </div>
          </Section>
        )}

        {kind !== 'message' && !computed && (
          <Section title="Rules">
            {kind !== 'boolean' && <Toggle label="Required" hint={isObj(rule.required) ? 'Required while a condition holds (edit it under Advanced). Turn on to make it always required.' : 'A document cannot be published without it.'} checked={rule.required === true} onChange={(v) => setRule('required', v)} />}
            {(kind === 'text' || kind === 'longText') && (
              <div className="grid grid-cols-2 gap-3">
                <Row label="Shortest" htmlFor={`${id}-min`}><NumberBox id={`${id}-min`} min={0} placeholder="characters" value={rule.min} onChange={(v) => setRule('min', v, `min-${f._k}`)} /></Row>
                <Row label="Longest" htmlFor={`${id}-max`}><NumberBox id={`${id}-max`} min={0} placeholder="characters" value={rule.max} onChange={(v) => setRule('max', v, `max-${f._k}`)} /></Row>
              </div>
            )}
            {(kind === 'number' || kind === 'range') && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <Row label="Smallest" htmlFor={`${id}-min`}><NumberBox id={`${id}-min`} value={rule.min} onChange={(v) => setRule('min', v, `min-${f._k}`)} /></Row>
                  <Row label="Largest" htmlFor={`${id}-max`}><NumberBox id={`${id}-max`} value={rule.max} onChange={(v) => setRule('max', v, `max-${f._k}`)} /></Row>
                </div>
                {kind === 'number' && <Toggle label="Whole numbers only" checked={rule.integer === true} onChange={(v) => setRule('integer', v)} />}
              </>
            )}
            {(LIST_KINDS.has(kind) && !(isForm && refNode)) || (isTax && f.type === 'array') ? (
              <div className="grid grid-cols-2 gap-3">
                <Row label="At least" htmlFor={`${id}-min`}><NumberBox id={`${id}-min`} min={0} placeholder="items" value={rule.min} onChange={(v) => setRule('min', v, `min-${f._k}`)} /></Row>
                <Row label="At most" htmlFor={`${id}-max`}><NumberBox id={`${id}-max`} min={0} placeholder="items" value={rule.max} onChange={(v) => setRule('max', v, `max-${f._k}`)} /></Row>
              </div>
            ) : null}
            {kind === 'text' && (
              <Row label="Pattern" htmlFor={`${id}-regex`} hint='A regular expression the text must match, e.g. "^[A-Z]{2}-\\d+$". Optional.'>
                <Input id={`${id}-regex`} className="font-mono text-xs" value={String(rule.regex ?? '')} onChange={(e) => setRule('regex', e.target.value, `regex-${f._k}`)} />
              </Row>
            )}
            {(kind === 'text' || kind === 'slug' || kind === 'email' || kind === 'number') && top && draft.def.type === 'document' && <Toggle label="Unique" hint="No two documents of this type share the value." checked={rule.unique === true} onChange={(v) => setRule('unique', v)} />}
          </Section>
        )}

        {DEFAULTABLE.has(kind) && (
          <Section title="Default value">
            {kind === 'boolean'
              ? <Toggle label="On for new documents" checked={defaultValue === true} onChange={(v) => setDefault(v || undefined)} />
              : kind === 'select'
                ? (
                  <Select value={typeof defaultValue === 'string' ? defaultValue : NONE} onValueChange={(v) => setDefault(v === NONE ? undefined : v)}>
                    <SelectTrigger className="w-full" aria-label="Default value"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value={NONE}>None</SelectItem>{linesToOptions(optionLines(f)).map((o) => { const v = isObj(o) ? String(o.value) : String(o); return <SelectItem key={v} value={v}>{isObj(o) ? String(o.title) : v}</SelectItem> })}</SelectContent>
                  </Select>
                )
                : kind === 'number' || kind === 'range'
                  ? <NumberBox value={defaultValue} onChange={(v) => setDefault(v, `def-${f._k}`)} placeholder="None" />
                  : <Input aria-label="Default value" placeholder="None" value={typeof defaultValue === 'string' ? defaultValue : ''} onChange={(e) => setDefault(e.target.value, `def-${f._k}`)} />}
            <p className="text-xs text-muted-foreground">New documents start with this value.</p>
          </Section>
        )}

        <Section title="Visibility">
          <Toggle label="Always hidden in the editor" hint="The value stays in the API and is still checked." checked={f.hidden === true} onChange={(v) => update({ hidden: v || undefined })} />
          {kind !== 'message' && !computed && <Toggle label="Read-only" hint={isObj(f.readOnly) ? 'Read-only while a condition holds (edit it under Advanced). Turn on to make it always read-only.' : 'Editors see the value but cannot change it. Agents and the API still can.'} checked={f.readOnly === true} onChange={(v) => update({ readOnly: v || undefined })} />}
          {f.hidden !== true && <div className="space-y-1.5">
            <Label className="text-sm" id={`${id}-cond`}>Hide when</Label>
            {complexCondition
              ? <p className="rounded-md border bg-muted/40 p-2 text-xs text-muted-foreground">This field has a condition with several rules. Edit it under Advanced. <Button type="button" variant="link" size="xs" className="h-auto p-0" onClick={() => update({ hidden: undefined })}>Remove it</Button></p>
              : (
                <div role="group" aria-labelledby={`${id}-cond`} className={cn('grid gap-2', cond && 'sm:grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)]')}>
                  <Select value={cond?.field ?? NONE} onValueChange={(v) => setCondition(v === NONE ? null : { ...cond, field: v })}>
                    <SelectTrigger className="w-full" aria-label="Field the condition looks at"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>Never (always shown)</SelectItem>
                      {siblings.map((x) => <SelectItem key={x._k} value={String(x.name)}>{String(x.title || x.name)}</SelectItem>)}
                      {cond && !siblings.some((x) => x.name === cond.field) && <SelectItem value={cond.field}>{cond.field}</SelectItem>}
                    </SelectContent>
                  </Select>
                  {cond && (
                    <Select value={condWord ? cond.op : NONE} onValueChange={(v) => setCondition({ ...cond, op: v })}>
                      <SelectTrigger className="w-full" aria-label="Condition"><SelectValue /></SelectTrigger>
                      <SelectContent>{CONDITION_WORDS.map((w) => <SelectItem key={w.op} value={w.op}>{w.title}</SelectItem>)}{!condWord && <SelectItem value={NONE}>{cond.op}</SelectItem>}</SelectContent>
                    </Select>
                  )}
                  {cond && (condWord?.value ?? true) && (
                    <Input className="sm:col-span-2" aria-label="Value to compare with" placeholder="Value, e.g. news, true or 10" value={cond.value === undefined ? '' : String(cond.value)}
                      onChange={(e) => setCondition({ ...cond, value: conditionValue(e.target.value) })} />
                  )}
                </div>
              )}
            <p className="text-xs text-muted-foreground">While it is hidden, the field is not checked either. Its value is kept.</p>
          </div>}
        </Section>

        {/* TES-483: a field of the profile type says who reads its value. */}
        {draft.def.profile === true && top && (
          <Section title="Who sees it">
            <Row label="Audience" hint="Everyone: websites may show it where a profile is public. The team: people signed in to the Studio. Only the person and admins: hidden from everyone else.">
              <Select value={typeof f.audience === 'string' ? f.audience : 'members'} onValueChange={(v) => update({ audience: v === 'members' ? undefined : v })}>
                <SelectTrigger className="w-full" aria-label="Audience" data-testid="field-audience"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="public">Everyone (websites)</SelectItem><SelectItem value="members">The team</SelectItem><SelectItem value="private">Only the person and admins</SelectItem></SelectContent>
              </Select>
            </Row>
          </Section>
        )}

        {top && draft.def.type === 'document' && PRIVATE_KINDS(kind, f) && (
          <Section title="Who reads it">
            {/* TES-858: a private field: not on the website; only people and tokens allowed to read private fields. */}
            <Toggle label="Private field" hint={inherited ? `${inherited}, so this field is private too.` : <>{PRIVATE_HINT.field}. Editors and admins see it; viewers, website tokens and anonymous readers do not.</>}
              checked={inherited ? true : f.visibility === 'private'} disabled={!!inherited} onChange={(v) => update({ visibility: v ? 'private' : undefined })} />
          </Section>
        )}

        {canLocalize && LOCALIZABLE.has(kind) && (
          <Section title="Translation">
            <Toggle label="A value per language" hint="Editors fill this field in for each language of the project." checked={f.localized === true} onChange={(v) => update({ localized: v || undefined })} />
          </Section>
        )}

        <Section title="Layout">
          <Row label="Width" hint="Fields that are not full width sit side by side.">
            <Select value={typeof f.width === 'string' ? f.width : 'full'} onValueChange={(v) => update({ width: v === 'full' ? undefined : v })}>
              <SelectTrigger className="w-full" aria-label="Width"><SelectValue /></SelectTrigger>
              <SelectContent>{WIDTHS.map(([v, t]) => <SelectItem key={v} value={v}>{t}</SelectItem>)}</SelectContent>
            </Select>
          </Row>
          {top && groups.length > 0 && (
            <Row label="Tabs" hint="A field can show on several tabs; it keeps one value.">
              <TabPicker tabs={groups} value={fieldGroups(f)} label="Tabs" onChange={(names) => update({ group: groupValue(names) })} />{/* TES-859 */}
            </Row>
          )}
          {top && fieldsets.length > 0 && (
            <Row label="Fieldset">
              <Select value={typeof f.fieldset === 'string' ? f.fieldset : NONE} onValueChange={(v) => update({ fieldset: v === NONE ? undefined : v })}>
                <SelectTrigger className="w-full" aria-label="Fieldset"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value={NONE}>None</SelectItem>{fieldsets.map((g) => <SelectItem key={g.name} value={g.name}>{g.title}</SelectItem>)}</SelectContent>
              </Select>
            </Row>
          )}
          {top && !groups.length && !fieldsets.length && <p className="text-xs text-muted-foreground">Tabs and fieldsets are made in the type's settings.</p>}
        </Section>
      </fieldset>
      <Advanced field={f} readOnly={readOnly} replace={replace} />
    </div>
  )
}

/** One option of a field type, drawn from its `optionsSchema`: a switch, a text or number input, a select, checkboxes or lines. */
function GeneratedOption({ control: c, value, onChange }: { control: OptionControl; value: unknown; onChange: (v: unknown, merge?: boolean) => void }) {
  const id = useId()
  if (c.kind === 'boolean') {
    const on = value === undefined ? c.default === true : value === true
    // A switch that is on by default stores `false` when turned off; one that is off by default stores nothing.
    return <Toggle label={c.title} hint={c.hint} checked={on} onChange={(v) => onChange(v === (c.default === true) ? undefined : v)} />
  }
  if (c.kind === 'text') return <Row label={c.title} hint={c.hint} htmlFor={id}><Input id={id} value={typeof value === 'string' ? value : ''} placeholder={typeof c.default === 'string' ? c.default : undefined} onChange={(e) => onChange(e.target.value, true)} /></Row>
  if (c.kind === 'number') return <Row label={c.title} hint={c.hint} htmlFor={id}><NumberBox id={id} min={c.min} value={value} placeholder={typeof c.default === 'number' ? String(c.default) : undefined} onChange={(v) => onChange(v, true)} /></Row>
  if (c.kind === 'choice') {
    const cur = value === undefined || value === null ? NONE : String(value)
    const def = c.choices.find((x) => x.value === c.default)
    return (
      <Row label={c.title} hint={c.hint}>
        <Select value={cur} onValueChange={(v) => { const hit = c.choices.find((x) => String(x.value) === v); onChange(v === NONE ? undefined : hit ? hit.value : v) }}>
          <SelectTrigger className="w-full" aria-label={c.title}><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value={NONE}>{def ? `Default (${def.title})` : 'Default'}</SelectItem>{c.choices.map((x) => <SelectItem key={String(x.value)} value={String(x.value)}>{x.title}</SelectItem>)}</SelectContent>
        </Select>
      </Row>
    )
  }
  if (c.kind === 'choices') {
    const list = Array.isArray(value) ? value : []
    return (
      <div className="space-y-1.5">
        <Label className="text-sm" id={id}>{c.title}</Label>
        <div role="group" aria-labelledby={id} className="space-y-0.5 rounded-lg border p-1">
          {c.choices.map((x) => (
            <label key={String(x.value)} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent">
              <Checkbox checked={list.includes(x.value)} onCheckedChange={(on) => onChange(on ? [...list, x.value] : list.filter((v) => v !== x.value))} /><span className="min-w-0 flex-1 truncate">{x.title}</span>
            </label>
          ))}
        </div>
        {c.hint && <p className="text-xs text-muted-foreground">{c.hint}</p>}
      </div>
    )
  }
  if (c.kind !== 'lines') return null
  return <LinesBox id={id} control={c} value={value} onChange={onChange} />
}

/** A list of plain values, one per line (kept as text while typing). */
function LinesBox({ id, control: c, value, onChange }: { id: string; control: Extract<OptionControl, { kind: 'lines' }>; value: unknown; onChange: (v: unknown, merge?: boolean) => void }) {
  const lines = (Array.isArray(value) ? value : []).map(String).join('\n')
  const parse = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => (c.numbers ? Number(l) : l)).filter((v) => !(typeof v === 'number' && Number.isNaN(v)))
  const [text, setText] = useState(lines)
  useEffect(() => { setText((t) => (JSON.stringify(parse(t)) === JSON.stringify(parse(lines)) ? t : lines)) }, [lines]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Row label={c.title} htmlFor={id} hint={<>{c.hint ? `${c.hint}. ` : ''}One per line.</>}>
      <Textarea id={id} rows={3} className="min-h-0 font-mono text-xs" value={text} onChange={(e) => { setText(e.target.value); onChange(parse(e.target.value), true) }} />
    </Row>
  )
}

/** A select's options, one per line; kept as text while typing so empty lines and half-typed labels do not jump. */
function OptionsBox({ id, field, onChange }: { id: string; field: DraftField; onChange: (list: unknown[]) => void }) {
  const lines = optionLines(field).join('\n')
  const [text, setText] = useState(lines)
  useEffect(() => { setText((t) => (JSON.stringify(linesToOptions(t.split('\n'))) === JSON.stringify(linesToOptions(lines.split('\n'))) ? t : lines)) }, [lines])
  return (
    <Row label="Options, one per line" htmlFor={id} hint='What is stored is what you type. For another label write "value | Label".'>
      <Textarea id={id} rows={5} className="min-h-0 font-mono text-xs" value={text} onChange={(e) => { setText(e.target.value); onChange(linesToOptions(e.target.value.split('\n'))) }} />
    </Row>
  )
}
