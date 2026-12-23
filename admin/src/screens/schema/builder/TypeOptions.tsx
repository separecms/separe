// Type builder (TES-480): the options of a document type in plain words, as sections of the builder's Settings tab.
// Each section says what is set in one line and shows its controls (read-only: the values as text):
// what lists show (preview), sort options (orderings), publishing dates and scheduling, who can read the documents
// (visibility), the featured image, page layout (Notion-style pages, with mentions and synced blocks in the body, 0.93),
// nesting (a page tree), translation and the
// reusable groups whose fields the type includes. Every control writes the same keys an agent sends with upsert_type;
// the model is in @separecms/type-editor (previewPatch, orderingPatch, datesPatch, featuredPatch, pagesPatch, treePatch,
// includePatch). What does not apply to a kind of type (a taxonomy, a website form, one per site) is not offered.
// TES-686: pages on or off, and nesting for a form of fields, are the type's kind: set in the Kind section (KindSection.tsx).
import { Fragment, useId, useState, type ReactNode } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import {
  bylineOf, bylinePatch, commentsOf, commentsPatch, correctionsLogOf, correctionsLogPatch, mentionsOf, mentionsPatch, offeredGroups, syncedBlocksOf, syncedBlocksPatch, linkedViewsOf, linkedViewsPatch, datesOf, datesPatch, embargoOf, embargoPatch, featuredOf, featuredPatch, fieldChoices, fieldGroups, groupValue, includePatch, includesOf, orderingPatch, orderingsOf, pagesPatch, previewOf, previewPatch, schedulePatch, studioCreateOf, studioCreatePatch, treePatch, typeTraits,
  type BuilderContext, type Draft, type Json,
} from '@separecms/type-editor'
import { TabPicker } from './TabPicker' // TES-859
import { EditorLayoutSection } from './EditorLayoutSection'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { useOptionalProject } from '@/lib/project'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const NONE = '__none'
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const PLAIN = /^[a-zA-Z_][a-zA-Z0-9_]*$/
const TEXT_TYPES = ['string', 'text', 'slug', 'email', 'url', 'number', 'date', 'datetime', 'time', 'country', 'color']
const SORT_TYPES = ['string', 'text', 'number', 'date', 'datetime', 'time', 'boolean', 'email', 'url', 'range', 'country']

export interface TypeOptionsProps {
  draft: Draft
  ctx: BuilderContext
  readOnly: boolean
  /** The project has more than one language. */
  multiLocale: boolean
  update: (patch: Json, merge?: string) => void
  /**
   * Add a field of a palette kind with this name and title at the end of the type: a date and time field for the
   * publishing dates, a byline for the authors (TES-688).
   */
  addOptionField: (kind: 'datetime' | 'byline', name: string, title: string) => void
}

/** The sections a type of this shape has, in the order of the Settings tab (also its index). */
export function optionSections(t: Json): { id: string; title: string }[] {
  const traits = typeTraits(t)
  if (!traits.document) return []
  const plain = !traits.form && !traits.taxonomy
  return [
    !traits.taxonomy && { id: 'preview', title: 'In lists' },
    !traits.singleton && !traits.taxonomy && { id: 'orderings', title: 'Sorting' },
    plain && { id: 'publishing', title: 'Publishing' },
    { id: 'visibility', title: 'Who can read it' },
    plain && !traits.singleton && { id: 'websites', title: 'Websites' }, // TES-960
    traits.form && { id: 'submissions', title: 'Submissions' }, // TES-826
    plain && { id: 'featured', title: 'Featured image' },
    plain && !traits.singleton && { id: 'pages', title: 'Editor layout' },
    !traits.form && { id: 'comments', title: 'Comments' }, // TES-521 (shown after Page layout)
    plain && !traits.singleton && { id: 'tree', title: 'Nesting' },
    plain && { id: 'translation', title: 'Translation' },
    !traits.taxonomy && { id: 'include', title: 'Shared fields' },
  ].filter((x): x is { id: string; title: string } => !!x)
}

/**
 * One section of the Settings tab: what it is and what is set on the left, the controls (or the values) on the right;
 * stacked on a narrow screen. `state` is the section in one line, so a glance answers "is it on?".
 */
export function SettingsSection({ id, title, hint, state, children, testId }: { id: string; title: string; hint?: ReactNode; state?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section id={`type-section-${id}`} aria-labelledby={`type-section-${id}-title`} data-testid={testId ?? `type-option-${id}`}
      className="grid scroll-mt-6 gap-x-10 gap-y-3 border-t py-6 first:border-t-0 first:pt-0 @2xl:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
      <div className="min-w-0">
        <h3 id={`type-section-${id}-title`} tabIndex={-1} className="text-sm font-semibold outline-none">{title}</h3>
        {hint && <p className="mt-1 text-xs text-pretty text-muted-foreground">{hint}</p>}
        {state !== undefined && <p className="mt-2 text-xs font-medium [overflow-wrap:anywhere]" data-testid={`type-option-${id}-state`}>{state}</p>}
      </div>
      <div className="min-w-0 max-w-xl space-y-3">{children}</div>
    </section>
  )
}

/** Scroll to a section of the Settings tab and focus its heading. */
export function goToSection(section: string) {
  const el = document.getElementById(`type-section-${section}`)
  el?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  el?.querySelector<HTMLElement>('h3')?.focus({ preventScroll: true })
}

/**
 * TES-686: a switch that is the same choice as the type's kind (pages on or off, nesting on or off for a form of fields)
 * is not a second control: the state in words and a link to the Kind section.
 */
function SetByKind({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className="flex items-start justify-between gap-3" data-testid={testId}>
      <div className="min-w-0"><p className="text-sm font-medium">{label}</p><p className="mt-0.5 text-xs text-muted-foreground">{value}. The type's kind sets this.</p></div>
      <Button type="button" variant="outline" size="sm" onClick={() => goToSection('kind')}>Change the kind</Button>
    </div>
  )
}

/** Values as text (a read-only builder shows these instead of inputs). */
export function Facts({ items }: { items: (readonly [string, ReactNode] | false | null | undefined)[] }) {
  return (
    <dl className="grid gap-x-6 gap-y-2 text-sm @xs:grid-cols-[minmax(0,8rem)_minmax(0,1fr)] @xl:grid-cols-[minmax(0,13rem)_minmax(0,1fr)]" data-testid="facts">
      {items.filter((x): x is readonly [string, ReactNode] => !!x).map(([k, v]) => (
        <Fragment key={k}><dt className="text-muted-foreground">{k}</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{v === undefined || v === null || v === '' ? <span className="text-muted-foreground">Not set</span> : v}</dd></Fragment>
      ))}
    </dl>
  )
}
const yesNo = (v: boolean) => (v ? 'Yes' : 'No')

function Toggle({ label, hint, checked, onChange, disabled }: { label: string; hint?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId()
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0"><Label htmlFor={id} className="text-sm">{label}</Label>{hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}</div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </div>
  )
}

/** TES-960: documents choose the websites they appear on (`siteScoped`); otherwise they are on every website of the project. */
function WebsitesOption({ t, readOnly, update }: { t: Json; readOnly: boolean; update: (patch: Json) => void }) {
  const on = t.siteScoped === true
  const several = (useOptionalProject()?.project.settings.sites?.length ?? 0) > 0
  return (
    <SettingsSection id="websites" title="Websites" hint="For a project with several websites (Settings › Websites)." state={on ? 'Each document chooses' : 'On every website'}>
      {readOnly ? <Facts items={[['Each document chooses its websites', yesNo(on)]]} /> : (
        <Toggle label="Each document chooses its websites" checked={on} onChange={(v) => update({ siteScoped: v || undefined })}
          hint={several ? 'Off: the documents are on every website. After you turn it on, choose the websites of the documents that exist in Settings › Websites.' : 'Off: the documents are on every website. With one website it makes no difference.'} />
      )}
    </SettingsSection>
  )
}

/**
 * TES-521, TES-623: comment threads on documents of the type, on by default (off stores `options.comments: false`). The
 * comments module decides whether comments exist at all; while it is off the switch still saves the option and says
 * that nothing shows until the module is on.
 */
function CommentsOption({ t, readOnly, update }: { t: Json; readOnly: boolean; update: (patch: Json) => void }) {
  const on = commentsOf(t)
  const moduleOn = useOptionalProject()?.moduleOn('workspace.comments') ?? true
  const offNote = !moduleOn && <p className="text-xs text-muted-foreground" data-testid="comments-module-off">Comments are off for this project, so no comments show until an admin turns them on (Server admin › Modules & plugins).</p>
  return (
    <SettingsSection id="comments" title="Comments" hint="Private comment threads on a document, a field or a block, with @mentions and notifications. Never part of the content or the API websites read."
      state={on ? (moduleOn ? 'On' : 'On (module off)') : 'Off'}>
      {readOnly ? <><Facts items={[['People can comment', yesNo(on)]]} />{offNote}</> : (
        <>
          <Toggle label="People can comment" hint="Members who can read a document discuss it in threads in the editor's comments panel; mentions notify them. On for every type by default." checked={on} onChange={(v) => update(commentsPatch(t, v))} />
          {offNote}
        </>
      )}
    </SettingsSection>
  )
}

/**
 * 0.93 (TES-482): what the page body takes besides text: mentions of pages and of people (`editor.mentions`), and synced
 * blocks (a `syncedBlock` member, with the types an original may have). The same keys an agent sends with upsert_type.
 */
function BodyOptions({ t, ctx, update }: { t: Json; ctx: BuilderContext; update: (patch: Json) => void }) {
  const mentions = mentionsOf(t)
  const synced = syncedBlocksOf(t)
  const self = typeof t.name === 'string' ? t.name : ''
  // Originals: types with a rich-text field; this type itself last (a page can show another page of its type).
  const candidates = [...(ctx.richTextTypes ?? []).filter((x) => x.name !== self), ...(ctx.richTextTypes ?? []).filter((x) => x.name === self)]
  const kept = synced.to.filter((n) => !candidates.some((c) => c.name === n)).map((name) => ({ name, title: name }))
  const listId = useId()
  if (!mentions.body) return null
  const toggleOriginal = (name: string, on: boolean) => {
    const next = on ? [...synced.to, name] : synced.to.filter((n) => n !== name)
    if (next.length) update(syncedBlocksPatch(t, next))
  }
  return (
    <>
      {mentions.own ? (
        <p className="text-xs text-muted-foreground" data-testid="mentions-own">The text field declares its own mention member: change who can be mentioned in that field's settings.</p>
      ) : (
        <>
          <Toggle label="Mention pages" hint={<>Type @ to mention and link another page.{mentions.documents && mentions.to ? ` Pages of: ${mentions.to.map((n) => ctx.documentTypes.find((x) => x.name === n)?.title ?? n).join(', ')}.` : ''}</>}
            checked={mentions.documents} onChange={(v) => update(mentionsPatch(t, { documents: v }, ctx.mentionTargets ?? []))} />
          <Toggle label="Mention people" hint="Type @ to mention a member who may read the page. They are notified." checked={mentions.people} onChange={(v) => update(mentionsPatch(t, { people: v }, ctx.mentionTargets ?? []))} />
        </>
      )}
      <Toggle label="Synced blocks" hint="The same content in many pages: edit the original once and every page shows the change (type / and choose Synced block)."
        checked={synced.on} disabled={!synced.on && !candidates.length}
        onChange={(v) => update(syncedBlocksPatch(t, v ? [candidates[0]?.name].filter((x): x is string => !!x) : []))} />
      {!synced.on && !candidates.length && <p className="text-xs text-muted-foreground" data-testid="synced-no-types">Add a type with a rich text field for the originals first, such as “Snippet” with a title and a body.</p>}
      {synced.on && (
        <fieldset className="space-y-2 rounded-md border p-3" data-testid="synced-originals">
          <legend id={listId} className="px-1 text-xs font-medium">The originals are</legend>
          {[...candidates, ...kept].map((c) => {
            const checked = synced.to.includes(c.name)
            const last = checked && synced.to.length === 1
            return (
              <label key={c.name} className="flex items-center gap-2 text-sm">
                <Checkbox checked={checked} disabled={last} onCheckedChange={(v) => toggleOriginal(c.name, v === true)} aria-describedby={last ? `${listId}-last` : undefined} />
                <span className="min-w-0 truncate">{c.title}{c.name === self ? ' (this type)' : ''}</span>
              </label>
            )
          })}
          <p id={`${listId}-last`} className="text-xs text-muted-foreground">Documents of these types can be shown as synced blocks. At least one; turn the switch off to remove synced blocks.</p>
        </fieldset>
      )}
    </>
  )
}

/** TES-688: "Automatic" in words: the field it resolves to right now, and why. */
function automaticWords(a: ReturnType<typeof bylineOf>['automatic'], shown: (name: string | undefined) => ReactNode): ReactNode {
  if (!a) return 'Automatic: no field holds the authors'
  return <>Automatic: {shown(a.name)} ({a.kind === 'byline' ? 'the first byline field' : `a relation named “${a.name}”`})</>
}

const KIND_WORDS = { byline: 'byline', reference: 'relation', references: 'relation to several' } as const

/**
 * TES-688: which field holds the authors (`options.byline`): Automatic (the default; the line under it says which field
 * that is right now, by the server's own order), or a byline or reference field of the type. SEO, feeds and author
 * archives read the people from it. Without a byline field, a button adds one (like the date fields above).
 */
function AuthorsOption({ byline, fieldTitle, shown, onChange, onAdd }: { byline: ReturnType<typeof bylineOf>; fieldTitle: (name: string) => string; shown: (name: string | undefined) => ReactNode; onChange: (v: string | undefined) => void; onAdd: () => void }) {
  const options = byline.candidates.map((c) => ({ name: c.name, title: `${fieldTitle(c.name)} (${KIND_WORDS[c.kind]})` }))
  return (
    <div className="space-y-1.5" data-testid="byline-option">
      <FieldSelect label="Authors" none="Automatic" value={byline.field} options={options} onChange={onChange} />
      <p className="text-xs text-muted-foreground" data-testid="byline-automatic">
        {byline.field ? 'SEO, AI visibility, feeds and author pages read the people from this field.' : <>{automaticWords(byline.automatic, shown)}. SEO, AI visibility, feeds and author pages read the people from it.</>}
      </p>
      {!byline.candidates.some((c) => c.kind === 'byline') && <Button type="button" variant="outline" size="sm" onClick={onAdd}><Plus />Add a “Byline” field</Button>}
    </div>
  )
}

/** A select over fields of the type; a value that is not one of them (an expression, a nested path) stays as it is. */
function FieldSelect({ label, hint, value, options, onChange, none, disabled }: { label: string; hint?: ReactNode; value: string | undefined; options: { name: string; title: string }[]; onChange: (v: string | undefined) => void; none: string; disabled?: boolean }) {
  const custom = value && !options.some((o) => o.name === value) ? value : null
  return (
    <div className="space-y-1.5">
      <Label className="text-sm">{label}</Label>
      <Select value={value ?? NONE} onValueChange={(v) => onChange(v === NONE ? undefined : v)} disabled={disabled}>
        <SelectTrigger className="w-full" aria-label={label}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>{none}</SelectItem>
          {options.map((o) => <SelectItem key={o.name} value={o.name}>{o.title}</SelectItem>)}
          {custom && <SelectItem value={custom}>{PLAIN.test(custom) ? custom : `Custom: ${custom}`}</SelectItem>}
        </SelectContent>
      </Select>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

export function TypeOptions({ draft, ctx, readOnly, multiLocale, update, addOptionField }: TypeOptionsProps) {
  const addDateField = (name: string, title: string) => addOptionField('datetime', name, title)
  const t = draft.def as Json
  const traits = typeTraits(t)
  const id = useId()
  const [sortField, setSortField] = useState('')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [groupToAdd, setGroupToAdd] = useState('')
  if (!traits.document) return null

  const has = new Set(optionSections(t).map((s) => s.id))
  const included = includesOf(t)
  const fromGroups = included.flatMap((e) => (ctx.groupFields?.[e.type] ?? []).map((f) => ({ name: f.name, title: f.title, type: f.type })))
  const own = fieldChoices(draft)
  const all = [...own, ...fromGroups]
  const of = (types: string[]) => all.filter((f) => types.includes(f.type))
  const titleOf = (name: string | undefined) => (name ? all.find((f) => f.name === name)?.title ?? name : undefined)
  /** A field by its title; an expression or a path that is not a field of the type, as code. */
  const shown = (name: string | undefined): ReactNode => (name ? all.find((f) => f.name === name)?.title ?? <code className="font-mono text-xs">{name}</code> : undefined)

  const preview = previewOf(t)
  const orderings = orderingsOf(t)
  const dates = datesOf(t)
  const embargo = embargoOf(t) // TES-559
  const featured = featuredOf(t)
  const byline = bylineOf(t) // TES-688
  const editor = isObj(t.editor) ? t.editor : {}
  const linked = linkedViewsOf(t) // TES-522 (0.77)
  const mentions = mentionsOf(t) // 0.93 (TES-482)
  const synced = syncedBlocksOf(t)
  const typeTitle = (name: string) => ctx.documentTypes.find((x) => x.name === name)?.title ?? name
  const tree = isObj(t.tree) ? (t.tree as { maxDepth?: number; orderable?: boolean }) : null
  const sortable = [...of(SORT_TYPES), { name: '_createdAt', title: 'Created', type: 'datetime' }, { name: '_updatedAt', title: 'Last changed', type: 'datetime' }]
  const dateFields = own.filter((f) => (f.type === 'date' || f.type === 'datetime') && !f.localized)
  const stampFields = own.filter((f) => f.type === 'datetime' && !f.localized)
  const images = own.filter((f) => f.type === 'image' && !f.localized)
  const groups = offeredGroups(ctx, !!t.singleton).filter((g) => !included.some((e) => e.type === g.name))
  const tabs = (draft.def.groups ?? []) as { name: string; title: string; visibility?: 'public' | 'private' }[]
  const privateType = t.visibility === 'private'
  const perDocument = t.perDocumentVisibility === true
  const groupTitle = (name: string) => ctx.objectTypes.find((g) => g.name === name)?.title ?? name
  const groupSize = (name: string) => { const n = ctx.groupFields?.[name]?.length ?? 0; return `${n} ${n === 1 ? 'field' : 'fields'}` }

  return (
    <>
      {has.has('preview') && (
        <SettingsSection id="preview" title="In lists" hint="What a document shows in lists, in references and in search."
          state={preview.title ? [titleOf(preview.title), titleOf(preview.subtitle)].filter(Boolean).join(' · ') : 'Automatic'}>
          {readOnly ? <Facts items={[['Title', shown(preview.title) ?? 'Automatic'], ['Second line', shown(preview.subtitle) ?? 'None'], ['Image', shown(preview.media) ?? (featured.choice === 'none' ? 'None' : 'The featured image')]]} /> : (
            <>
              <FieldSelect label="Title" none="Automatic" value={preview.title} options={of(TEXT_TYPES)} onChange={(v) => update(previewPatch(t, 'title', v))} />
              <FieldSelect label="Second line" none="None" value={preview.subtitle} options={of(TEXT_TYPES).filter((f) => f.name !== preview.title)} disabled={!preview.title} onChange={(v) => update(previewPatch(t, 'subtitle', v))} />
              <FieldSelect label="Image" none={featured.choice === 'none' ? 'None' : 'The featured image'} value={preview.media} options={of(['image'])} disabled={!preview.title} onChange={(v) => update(previewPatch(t, 'media', v))}
                hint={preview.title ? undefined : 'Pick a title first.'} />
            </>
          )}
        </SettingsSection>
      )}

      {has.has('orderings') && (
        <SettingsSection id="orderings" title="Sorting" hint="Sort options editors can pick in the list of documents. The first one is used when the list opens."
          state={orderings.length ? (orderings.length === 1 ? '1 sort option' : `${orderings.length} sort options`) : 'Default'}>
          {readOnly ? (orderings.length
            ? <Facts items={orderings.map((o) => [o.title || o.name, <>{shown(o.field) ?? 'No field'}, {o.direction === 'desc' ? 'Z to A, newest first' : 'A to Z, oldest first'}{o.extra > 0 && `, then ${o.extra} more`}</>] as const)} />
            : <p className="text-sm text-muted-foreground">No sort options of its own: lists use the default order.</p>) : (
            <>
              {orderings.length > 0 && (
                <ul className="space-y-2">
                  {orderings.map((o) => (
                    <li key={o.name} className="space-y-1.5 rounded-lg border p-2" data-testid="type-ordering">
                      <div className="flex items-center gap-2">
                        <Input value={o.title} aria-label={`Sort option ${o.name}: title`} className="h-8" onChange={(e) => update(orderingPatch(t, o.name, { title: e.target.value }), `ord-${o.name}`)} />
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove the sort option ${o.title || o.name}`} onClick={() => update(orderingPatch(t, o.name, null))}><Trash2 /></Button>
                      </div>
                      <div className="grid gap-2 @md:grid-cols-2">
                        <Select value={o.field || NONE} onValueChange={(v) => update(orderingPatch(t, o.name, { field: v === NONE ? '' : v }))}>
                          <SelectTrigger className="w-full" size="sm" aria-label={`Sort option ${o.name}: field`}><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {!o.field && <SelectItem value={NONE}>Pick a field</SelectItem>}
                            {sortable.map((f) => <SelectItem key={f.name} value={f.name}>{f.title}</SelectItem>)}
                            {o.field && !sortable.some((f) => f.name === o.field) && <SelectItem value={o.field}>{o.field}</SelectItem>}
                          </SelectContent>
                        </Select>
                        <Select value={o.direction} onValueChange={(v) => update(orderingPatch(t, o.name, { direction: v as 'asc' | 'desc' }))}>
                          <SelectTrigger className="w-full" size="sm" aria-label={`Sort option ${o.name}: direction`}><SelectValue /></SelectTrigger>
                          <SelectContent><SelectItem value="asc">A to Z, oldest first</SelectItem><SelectItem value="desc">Z to A, newest first</SelectItem></SelectContent>
                        </Select>
                      </div>
                      {o.extra > 0 && <p className="text-xs text-muted-foreground">Then by {o.extra} more {o.extra === 1 ? 'field' : 'fields'} (kept; the type's JSON has them).</p>}
                    </li>
                  ))}
                </ul>
              )}
              <form className="grid grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)_auto] gap-2" onSubmit={(e) => { e.preventDefault(); if (!sortField) return; update(orderingPatch(t, null, { field: sortField, direction: sortDir })); setSortField('') }}>
                <Select value={sortField || NONE} onValueChange={(v) => setSortField(v === NONE ? '' : v)}>
                  <SelectTrigger className="w-full" size="sm" aria-label="Field of the new sort option"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value={NONE}>Sort by…</SelectItem>{sortable.map((f) => <SelectItem key={f.name} value={f.name}>{f.title}</SelectItem>)}</SelectContent>
                </Select>
                <Select value={sortDir} onValueChange={(v) => setSortDir(v as 'asc' | 'desc')}>
                  <SelectTrigger className="w-full" size="sm" aria-label="Direction of the new sort option"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="asc">A to Z</SelectItem><SelectItem value="desc">Z to A</SelectItem></SelectContent>
                </Select>
                <Button type="submit" variant="outline" size="sm" disabled={!sortField}><Plus />Add</Button>
              </form>
            </>
          )}
        </SettingsSection>
      )}

      {has.has('publishing') && (
        <SettingsSection id="publishing" title="Publishing" hint="Who wrote a document, the dates it keeps, whether editors can schedule a publish, and notes for readers about later changes."
          state={[dates.published && 'Publish date', dates.updated && 'Update date', dates.planned && 'Planned date', !dates.schedule && 'No scheduling', embargo && 'Embargo'].filter(Boolean).join(' · ') || 'No dates kept'}>
          {readOnly ? (
            <>
              <Facts items={[['Authors', byline.field ? shown(byline.field) : automaticWords(byline.automatic, shown)], ['Publish date', shown(dates.published) ?? 'Not kept'], ['Last update date', shown(dates.updated) ?? 'Not kept'], ['Planned date', shown(dates.planned) ?? (dates.published ? 'The publish date' : 'None')], ['Editors can schedule a publish', yesNo(dates.schedule)], ['Embargo: cannot be published before', shown(embargo) ?? 'None'],
                ['Corrections and updates for readers', yesNo(!!correctionsLogOf(t))]]} />
              <p className="text-xs text-muted-foreground" data-testid="byline-in-code">The schema sets the authors with <code className="font-mono">options.byline</code> (a field name; without it, Automatic).</p>
            </>
          ) : (
            <>
              <AuthorsOption byline={byline} fieldTitle={(n) => titleOf(n) ?? n} shown={shown} onChange={(v) => update(bylinePatch(t, v))} onAdd={() => addOptionField('byline', 'byline', 'Byline')} />
              <FieldSelect label="Publish date" none="Not kept" value={dates.published} options={dateFields} onChange={(v) => update(datesPatch(t, 'published', v))}
                hint="Filled in when a document is published for the first time. A date an editor set by hand stays." />
              {!dateFields.length && <Button type="button" variant="outline" size="sm" onClick={() => addDateField('publishedAt', 'Published at')}><Plus />Add a “Published at” field</Button>}
              <FieldSelect label="Last update date" none="Not kept" value={dates.updated} options={stampFields.filter((f) => f.name !== dates.published)} onChange={(v) => update(datesPatch(t, 'updated', v))}
                hint="Set on every publish, except when the editor marks the change as minor. Needs a date and time field." />
              {!stampFields.some((f) => f.name !== dates.published) && <Button type="button" variant="outline" size="sm" onClick={() => addDateField('updatedAt', 'Updated at')}><Plus />Add an “Updated at” field</Button>}
              <FieldSelect label="Planned date" none={dates.published ? 'The publish date' : 'None'} value={dates.planned} options={dateFields.filter((f) => f.name !== dates.published && f.name !== dates.updated)} onChange={(v) => update(datesPatch(t, 'planned', v))}
                hint="When a draft is planned or due. The publishing calendar shows drafts on this day and moves the date when a card is dragged. Publishing leaves it alone." />
              <Toggle label="Editors can schedule a publish" hint="Off: documents of this type are published by hand or with a release." checked={dates.schedule} onChange={(v) => update(schedulePatch(t, v))} />
              <FieldSelect label="Embargo: cannot be published before" none="None" value={embargo} options={stampFields.filter((f) => f.name !== dates.updated)} onChange={(v) => update(embargoPatch(t, v))}
                hint="A document whose date here is in the future cannot be published before that time, by anyone or anything. Schedule the publish for the embargo time instead." />
              {!embargo && !stampFields.some((f) => f.name !== dates.updated) && <Button type="button" variant="outline" size="sm" onClick={() => addDateField('embargoUntil', 'Embargo until')}><Plus />Add an “Embargo until” field</Button>}
              <Toggle label="Corrections and updates for readers" hint="A built-in list of dated notes (correction, update, clarification) that websites show under the document. When an editor publishes a change to a published document, the Studio asks what changed." checked={!!correctionsLogOf(t)} onChange={(v) => update(correctionsLogPatch(t, v))} />{/* TES-567 */}
            </>
          )}
        </SettingsSection>
      )}

      <SettingsSection id="visibility" title="Who can read it" hint="Whether the website and public tokens get these documents."
        state={traits.form ? 'Private' : perDocument ? `Per document, ${privateType ? 'private' : 'public'} by default` : privateType ? 'Private' : 'Public'}>
        {traits.form ? <p className="text-sm text-muted-foreground">Submissions of a website form are always private: only your team and tokens you grant can read them.</p>
          : readOnly ? <Facts items={[['Private', yesNo(privateType)], ['Each document can be public or private', yesNo(perDocument)]]} /> : (
            <>
              <Toggle label="Private" hint={perDocument ? 'New documents start private. An editor can make one public.' : 'Never returned to the website or public tokens. Only members and tokens you grant read it.'} checked={privateType}
                onChange={(v) => update({ visibility: v ? 'private' : undefined })} />
              <Toggle label="Each document can be public or private" hint="Editors choose per document. The setting above is where new documents start." checked={perDocument} onChange={(v) => update({ perDocumentVisibility: v || undefined })} />
            </>
          )}
      </SettingsSection>

      {traits.form && (
        <SettingsSection id="submissions" title="Submissions" hint="Submissions arrive through the website's form. Someone who calls or visits can be added by hand too."
          state={studioCreateOf(t) ? 'Admins can add them by hand' : 'Only from the form'}>
          {readOnly ? <Facts items={[['Project admins can add a submission by hand', yesNo(studioCreateOf(t))]]} /> : (
            <Toggle label="Project admins can add a submission by hand" hint="Shows New in Submissions for project admins; nobody else sees it. Off: submissions come only from the form." checked={studioCreateOf(t)} onChange={(v) => update(studioCreatePatch(t, v))} />
          )}
        </SettingsSection>
      )}

      {has.has('websites') && <WebsitesOption t={t} readOnly={readOnly} update={update} />}

      {has.has('featured') && (
        <SettingsSection id="featured" title="Featured image" hint="The document's presentation image: lists, references and the share image for social networks."
          state={featured.choice === 'none' ? 'Off' : featured.choice === 'builtin' ? 'Built in' : titleOf(featured.choice) ?? featured.choice}>
          {readOnly ? <Facts items={[['Image', featured.choice === 'none' ? 'None' : featured.choice === 'builtin' ? 'A built-in image field' : <>The field {shown(featured.choice)}</>], featured.choice !== 'none' && ['Required', yesNo(featured.required)]]} /> : (
            <>
              <div className="space-y-1.5">
                <Label className="text-sm">Image</Label>
                <Select value={featured.choice} onValueChange={(v) => update(featuredPatch(t, { choice: v }))}>
                  <SelectTrigger className="w-full" aria-label="Featured image"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">None</SelectItem>
                    <SelectItem value="builtin">A built-in image field</SelectItem>
                    {images.map((f) => <SelectItem key={f.name} value={f.name}>The field {f.title}</SelectItem>)}
                    {featured.choice !== 'none' && featured.choice !== 'builtin' && !images.some((f) => f.name === featured.choice) && <SelectItem value={featured.choice}>{featured.choice}</SelectItem>}
                  </SelectContent>
                </Select>
              </div>
              {featured.choice !== 'none' && <Toggle label="Required" hint="A document cannot be published without it." checked={featured.required} onChange={(v) => update(featuredPatch(t, { required: v }))} />}
            </>
          )}
        </SettingsSection>
      )}

      {has.has('pages') && (
        !traits.pages ? <EditorLayoutSection draft={draft} ctx={ctx} readOnly={readOnly} update={update}
          section={(state, children) => <SettingsSection id="pages" title="Editor layout" hint="How documents of this type are edited: a form of fields, or an article with a writing canvas and a sidebar. Panels group fields in the sidebar or below the text." state={state}>{children}</SettingsSection>} /> :
        <SettingsSection id="pages" title="Editor layout" hint="A page like in Notion: a large title, the fields as properties at the top and the text full width." state="Page">
          {readOnly ? <Facts items={[['Edit as a page', yesNo(traits.pages)], traits.pages && ['Icon', yesNo(editor.icon === true)], traits.pages && ['Cover image', yesNo(editor.cover === true)], traits.pages && !!linked.body && ['Linked views in the text', yesNo(linked.on)],
            traits.pages && !!mentions.body && !mentions.own && ['Mention pages', yesNo(mentions.documents)], traits.pages && !!mentions.body && !mentions.own && ['Mention people', yesNo(mentions.people)],
            traits.pages && !!synced.body && ['Synced blocks', synced.on ? synced.to.map(typeTitle).join(', ') : 'No']]} /> : (
            <>
              <SetByKind label="Edit as a page" value={traits.pages ? 'Yes: a Notion-style page' : 'No: a form of fields'} testId="pages-by-kind" />
              {traits.pages && (
                <>
                  <Toggle label="Icon" hint="An emoji next to the title." checked={editor.icon === true} onChange={(v) => update(pagesPatch(t, { icon: v }))} />
                  <Toggle label="Cover image" hint="A wide image at the top of the page." checked={editor.cover === true} onChange={(v) => update(pagesPatch(t, { cover: v }))} />
                  {linked.body && <Toggle label="Linked views in the text" hint="Editors show a view of another database in the page, such as the tasks of a project (type / and choose Linked view)." checked={linked.on} onChange={(v) => update(linkedViewsPatch(t, v))} />}
                  <BodyOptions t={t} ctx={ctx} update={update} />
                  <p className="text-xs text-muted-foreground">A page needs a text field for its title (named “title”, or the first one) and shows the first rich text field as its body.</p>
                </>
              )}
            </>
          )}
        </SettingsSection>
      )}

      {has.has('comments') && <CommentsOption t={t} readOnly={readOnly} update={update} />}

      {has.has('tree') && (
        <SettingsSection id="tree" title="Nesting" hint="A page tree, like a handbook or docs. Each document can have a parent." state={tree ? (tree.maxDepth ? `Up to ${tree.maxDepth} levels` : 'Pages nest') : 'Flat'}>
          {readOnly ? <Facts items={[['Documents nest under each other', yesNo(!!tree)], tree && ['Levels', tree.maxDepth ? String(tree.maxDepth) : 'No limit'], tree && ['Editors order siblings by hand', yesNo(tree.orderable !== false)]]} /> : (
            <>
              {/* Pages may nest or not; for a form of fields, nesting is the choice between a collection and a page tree. */}
              {traits.pages
                ? <Toggle label="Documents nest under each other" checked={!!tree} onChange={(v) => update(treePatch(t, { on: v }))} />
                : <SetByKind label="Documents nest under each other" value={tree ? 'Yes: a page tree' : 'No: a collection'} testId="tree-by-kind" />}
              {tree && (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor={`${id}-depth`} className="text-sm">Levels</Label>
                    <Input id={`${id}-depth`} type="number" min={1} max={20} inputMode="numeric" placeholder="No limit" value={tree.maxDepth ?? ''} className="max-w-40"
                      onChange={(e) => { const n = Number(e.target.value); update(treePatch(t, { maxDepth: e.target.value === '' || !Number.isInteger(n) || n < 1 || n > 20 ? undefined : n }), 'tree-depth') }} />
                    <p className="text-xs text-muted-foreground">How deep documents may nest, 1 to 20. Empty: no limit.</p>
                  </div>
                  <Toggle label="Editors order siblings by hand" hint="Off: siblings follow the list's sort option." checked={tree.orderable !== false} onChange={(v) => update(treePatch(t, { orderable: v }))} />
                </>
              )}
            </>
          )}
        </SettingsSection>
      )}

      {has.has('translation') && (
        <SettingsSection id="translation" title="Translation" hint={<>How the languages of the project are kept.{!multiLocale && ' This project has one language so far; add more in Settings › Languages.'}</>} state={t.i18n === 'document' ? 'A document per language' : 'In the fields'}>
          {readOnly ? <Facts items={[['Languages are kept', t.i18n === 'document' ? 'One document per language' : 'In the fields'], t.i18n === 'document' && ['Keep copied fields in sync', yesNo(t.translationSync === true)]]} /> : (
            <>
              <div className="space-y-1.5">
                <Label className="text-sm">Languages are kept</Label>
                <Select value={t.i18n === 'document' ? 'document' : 'field'} onValueChange={(v) => update({ i18n: v === 'document' ? 'document' : undefined, ...(v === 'document' ? {} : { translationSync: undefined }) })}>
                  <SelectTrigger className="w-full" aria-label="How languages are kept"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="field">In the fields</SelectItem>
                    <SelectItem value="document" disabled={traits.singleton}>One document per language</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">{t.i18n === 'document'
                  ? 'Each language is its own document, linked to the original. Good when pages differ between languages.'
                  : 'One document. A field holds a value per language when “A value per language” is on in its settings.'}</p>
              </div>
              {t.i18n === 'document' && <Toggle label="Keep copied fields in sync" hint="Fields that are copied, not translated (a price, a date), follow the original document." checked={t.translationSync === true} onChange={(v) => update({ translationSync: v || undefined })} />}
            </>
          )}
        </SettingsSection>
      )}

      {has.has('include') && (
        <SettingsSection id="include" title="Shared fields" hint="Include a reusable group: its fields become fields of this type, shared with every type that includes it. A change to the group changes them all."
          state={included.length ? included.map((e) => groupTitle(e.type)).join(', ') : 'None'}>
          {readOnly ? (included.length
            ? <Facts items={included.map((e) => [groupTitle(e.type), `${groupSize(e.type)}${fieldGroups(e).length ? `, on ${fieldGroups(e).length > 1 ? 'the tabs' : 'the tab'} ${fieldGroups(e).map((g) => tabs.find((x) => x.name === g)?.title ?? g).join(', ')}` : ''}`] as const)} />
            : <p className="text-sm text-muted-foreground">This type includes no reusable group.</p>) : (
            <>
              {included.length > 0 && (
                <ul className="space-y-2">
                  {included.map((e) => (
                    <li key={e.type} className="space-y-1.5 rounded-lg border p-2" data-testid="type-include" data-group={e.type}>
                      <div className="flex items-center gap-2">
                        <p className="min-w-0 flex-1 truncate text-sm font-medium">{groupTitle(e.type)} <span className="font-normal text-muted-foreground">· {groupSize(e.type)}</span></p>
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Stop including ${groupTitle(e.type)}`} onClick={() => update(includePatch(t, e.type, null))}><Trash2 /></Button>
                      </div>
                      {tabs.length > 0 && (
                        <TabPicker tabs={tabs} value={fieldGroups(e)} label={`Tabs for the fields of ${groupTitle(e.type)}`} onChange={(names) => update(includePatch(t, e.type, { group: groupValue(names) }))} />
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {groups.length > 0 ? (
                <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (!groupToAdd) return; update(includePatch(t, groupToAdd, {})); setGroupToAdd('') }}>
                  <Select value={groupToAdd || NONE} onValueChange={(v) => setGroupToAdd(v === NONE ? '' : v)}>
                    <SelectTrigger className="w-full min-w-0" size="sm" aria-label="Reusable group to include"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value={NONE}>Pick a reusable group…</SelectItem>{groups.map((g) => <SelectItem key={g.name} value={g.name}>{g.title}</SelectItem>)}</SelectContent>
                  </Select>
                  <Button type="submit" variant="outline" size="sm" disabled={!groupToAdd}><Plus />Include</Button>
                </form>
              ) : !included.length && <p className="text-xs text-muted-foreground">This schema has no reusable groups yet. Make one from Schema › Add › Reusable field group.</p>}
              <p className="text-xs text-muted-foreground">To keep a group's values under one name instead (<code>seo.title</code>), add the group as a field from the palette.</p>
            </>
          )}
        </SettingsSection>
      )}
    </>
  )
}
