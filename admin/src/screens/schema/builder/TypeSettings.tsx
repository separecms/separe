// Type builder: the Settings tab, the settings of the type itself as one page of sections with an index on the left
// (wide screens): what the type is (title, name for new types, description, icon, a taxonomy's shape), the tabs and
// fieldsets its fields can join, and the type's options in plain words (TypeOptions.tsx). A read-only builder (a schema
// managed in code, a plugin's type, no schema:write) shows the same sections with the values as text.
import { useId, useState } from 'react'
import { EyeOff, Plus, Trash2 } from 'lucide-react'
import { camelName, inGroup, type BuilderContext, type Draft, type Json, type Section as SectionKind } from '@separecms/type-editor'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { IconPicker } from '../wizard/IconPicker'
import { useProject } from '@/lib/project'
import { schemaTypeIcon } from '../icons'
import { Facts, SettingsSection, TypeOptions, goToSection as go, optionSections } from './TypeOptions'
import { KindSection, kindOrTaxonomy } from './KindSection'
import { PRIVATE_HINT } from '@/components/app/Private' // TES-858

export interface TypeSettingsProps {
  draft: Draft
  ctx: BuilderContext
  /** The project has more than one language. */
  multiLocale: boolean
  /** Add a date and time field at the end of the type (the publishing dates offer it). */
  addOptionField: (kind: 'datetime' | 'byline', name: string, title: string) => void
  readOnly: boolean
  /** TES-686: the saved type (undefined: a new type), to say when the kind changes on save. */
  saved?: Json | null
  problems: string[]
  update: (patch: Json, merge?: string) => void
  addSection: (kind: SectionKind, title: string) => void
  updateSection: (kind: SectionKind, name: string, patch: Json) => void
  removeSection: (kind: SectionKind, name: string) => void
}

function Sections({ kind, title, hint, addLabel, placeholder, draft, readOnly, addSection, updateSection, removeSection }: Pick<TypeSettingsProps, 'draft' | 'readOnly' | 'addSection' | 'updateSection' | 'removeSection'> & { kind: SectionKind; title: string; hint: string; addLabel: string; placeholder: string }) {
  const [text, setText] = useState('')
  const list = (draft.def[kind] ?? []) as { name: string; title: string; collapsed?: boolean; visibility?: 'public' | 'private' }[]
  const used = (name: string) => draft.def.fields.filter((f) => (kind === 'groups' ? inGroup(f, name) : f.fieldset === name)).length // TES-859: a field on several tabs counts on each
  const noun = kind === 'groups' ? 'tab' : 'fieldset'
  const size = (name: string) => `${used(name)} ${used(name) === 1 ? 'field' : 'fields'}`
  const add = () => { if (text.trim()) { addSection(kind, text.trim()); setText('') } }
  return (
    <SettingsSection id={kind} testId={`type-${kind}`} title={title} hint={hint} state={list.length ? list.map((s) => s.title || s.name).join(' · ') : 'None'}>
      {readOnly ? (list.length
        ? <Facts items={list.map((s) => [s.title || s.name, `${size(s.name)}${s.visibility === 'private' ? ', private' : ''}`] as const)} />
        : <p className="text-sm text-muted-foreground">{kind === 'groups' ? 'This type has no tabs: the form shows every field on one page.' : 'This type has no fieldsets.'}</p>) : (
        <>
          {list.length > 0 && (
            <ul className="space-y-1.5">
              {list.map((s) => (
                <li key={s.name} className="flex items-center gap-2">
                  <Input value={s.title} aria-label={`${title}: title of ${s.name}`} className="h-8" onChange={(e) => updateSection(kind, s.name, { title: e.target.value })} />
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{size(s.name)}</span>
                  {/* TES-858: a private tab or fieldset makes every field in it private. */}
                  {draft.def.type === 'document' && (
                    <label className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground" title={`Every field in this ${noun} is private. ${PRIVATE_HINT.field}.`}>
                      <Switch size="sm" checked={s.visibility === 'private'} aria-label={`${s.title || s.name}: private ${noun}`} data-testid={`private-${noun}`}
                        onCheckedChange={(v) => updateSection(kind, s.name, { visibility: v ? 'private' : undefined })} />
                      <EyeOff className="size-3.5" aria-hidden />Private
                    </label>
                  )}
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${s.title || s.name}`} onClick={() => removeSection(kind, s.name)}><Trash2 /></Button>
                </li>
              ))}
            </ul>
          )}
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); add() }}>
            <Input value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} aria-label={addLabel} className="h-8" />
            <Button type="submit" variant="outline" size="sm" disabled={!text.trim()}><Plus />Add</Button>
          </form>
        </>
      )}
    </SettingsSection>
  )
}

export function TypeSettings(p: TypeSettingsProps) {
  const { draft, ctx, multiLocale, addOptionField, readOnly, problems, update } = p
  const id = useId()
  const t = draft.def
  const [nameEdited, setNameEdited] = useState(() => !!t.name && t.name !== camelName(String(t.title ?? '')))
  const tax = t.taxonomy && typeof t.taxonomy === 'object' ? (t.taxonomy as { hierarchical?: boolean; maxDepth?: number }) : null
  // TES-483: one reusable group per project can hold the custom profile fields (the profiles module).
  const project = useProject()
  const otherProfile = project.storedSchema.types.find((x) => x.profile === true && x.name !== t.name)
  const profileSwitch = t.type === 'object' && (project.moduleOn('profiles') || t.profile === true)
  const what = t.profile === true ? 'Profile fields' : t.type === 'object' ? 'Reusable field group' : tax ? 'Taxonomy' : 'Document type'
  const Icon = schemaTypeIcon(t as never)
  const index = [...(kindOrTaxonomy(t) ? [{ id: 'kind', title: 'Kind' }] : []), { id: 'about', title: 'About' }, ...(t.type === 'document' ? [{ id: 'groups', title: 'Tabs' }, { id: 'fieldsets', title: 'Fieldsets' }, ...optionSections(t)] : [])]
  return (
    <div data-testid="type-settings" data-readonly={readOnly || undefined} className="mx-auto flex w-full max-w-5xl items-start gap-10 p-4 sm:p-6">
      {index.length > 1 && (
        <nav aria-label={`${what} settings`} className="sticky top-6 hidden w-44 shrink-0 lg:block" data-testid="type-settings-index">
          <p className="px-2 pb-1.5 text-xs font-medium text-muted-foreground">On this page</p>
          <ul className="space-y-0.5">
            {index.map((s) => (
              <li key={s.id}><button type="button" onClick={() => go(s.id)} className="w-full rounded-md px-2 py-1 text-left text-sm text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">{s.title}</button></li>
            ))}
          </ul>
        </nav>
      )}
      <div className="@container min-w-0 flex-1">
        {problems.length > 0 && <ul role="alert" className="mb-6 space-y-1 rounded-lg border border-destructive/40 bg-destructive/5 p-2.5 text-xs text-destructive">{problems.map((m, i) => <li key={i}>{m}</li>)}</ul>}
        <KindSection t={t} saved={p.saved} readOnly={readOnly} update={(patch) => update(patch)} />
        <SettingsSection id="about" testId="type-about" title="About" hint={`What this ${what === 'Profile fields' ? 'group' : what.toLowerCase()} is, for editors and for agents.`}>
          {readOnly ? (
            <Facts items={[
              ['Title', String(t.title ?? '')],
              ['Name', <code className="font-mono text-xs">{t.name}</code>],
              ['Description', String(t.description ?? '')],
              ['Icon', <span className="inline-flex items-center gap-2"><Icon className="size-4 text-muted-foreground" aria-hidden />{typeof t.icon === 'string' && <code className="font-mono text-xs">{t.icon}</code>}</span>],
              profileSwitch && ['Profile fields', t.profile === true ? 'Yes' : 'No'],
              tax && ['Terms nest under each other', tax.hierarchical ? 'Yes' : 'No'],
            ]} />
          ) : (
            <>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-title`}>Title</Label>
                <Input id={`${id}-title`} value={String(t.title ?? '')} onChange={(e) => update({ title: e.target.value || undefined, ...(draft.isNew && !nameEdited ? { name: camelName(e.target.value) } : {}) }, 'type-title')} />
              </div>
              {draft.isNew ? (
                <div className="space-y-1.5">
                  <Label htmlFor={`${id}-name`}>Name</Label>
                  <Input id={`${id}-name`} value={t.name} className="font-mono text-xs" onChange={(e) => { setNameEdited(true); update({ name: e.target.value.replace(/\s+/g, '') }, 'type-name') }} />
                  <p className="text-xs text-muted-foreground">The type's name in the API (<code>_type</code>). It cannot be changed after the first save.</p>
                </div>
              ) : (
                <div className="space-y-1">
                  <p className="text-sm leading-none font-medium">Name</p>
                  <p><code className="font-mono text-xs" data-testid="type-name">{t.name}</code></p>
                  <p className="text-xs text-muted-foreground">The type's name in the API (<code>_type</code>). It cannot be changed.</p>
                </div>
              )}
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-desc`}>Description</Label>
                <Textarea id={`${id}-desc`} rows={2} className="min-h-0" value={String(t.description ?? '')} onChange={(e) => update({ description: e.target.value || undefined }, 'type-desc')} />
                <p className="text-xs text-muted-foreground">What this content is, for editors and for agents.</p>
              </div>
              <div className="space-y-1.5"><Label htmlFor={`${id}-icon`}>Icon</Label><div><IconPicker id={`${id}-icon`} value={typeof t.icon === 'string' ? t.icon : undefined} onChange={(icon) => update({ icon })} /></div></div>
              {profileSwitch && (
                <div className="flex items-start justify-between gap-3 pt-1" data-testid="type-profile">
                  <div className="min-w-0"><Label htmlFor={`${id}-profile`}>Profile fields</Label>
                    <p className="mt-0.5 text-xs text-muted-foreground">{otherProfile && t.profile !== true ? `“${otherProfile.title ?? otherProfile.name}” already holds this project's profile fields.` : 'People fill these fields in on their profile. Each field says who sees it: the website, the team, or only the person.'}</p></div>
                  <Switch id={`${id}-profile`} checked={t.profile === true} disabled={!!otherProfile && t.profile !== true} onCheckedChange={(v) => update(v ? { profile: true } : { profile: undefined, fields: t.fields.map(({ audience: _a, ...f }) => f) })} />
                </div>
              )}
              {tax && (
                <div className="flex items-start justify-between gap-3 pt-1">
                  <div><Label htmlFor={`${id}-hier`}>Terms nest under each other</Label><p className="mt-0.5 text-xs text-muted-foreground">A hierarchy, like Europe › Slovakia. Off: a flat list.</p></div>
                  <Switch id={`${id}-hier`} checked={!!tax.hierarchical} onCheckedChange={(v) => update({ taxonomy: v ? { ...tax, hierarchical: true } : {} })} />
                </div>
              )}
            </>
          )}
        </SettingsSection>
        {t.type === 'document' && (
          <>
            <Sections {...p} kind="groups" title="Tabs" hint="Tabs split a long form: Content, SEO, Settings. A field joins a tab in its settings, or by dragging it under the tab in the list." addLabel="New tab title" placeholder="New tab, e.g. SEO" />
            <Sections {...p} kind="fieldsets" title="Fieldsets" hint="A fieldset is a titled box that folds, for fields that belong together. A field joins one in its settings." addLabel="New fieldset title" placeholder="New fieldset, e.g. Address" />
            <TypeOptions draft={draft} ctx={ctx} readOnly={readOnly} multiLocale={multiLocale} update={update} addOptionField={addOptionField} />
          </>
        )}
      </div>
    </div>
  )
}
