// Type builder (TES-686): the Kind section, first in a document type's Settings. It shows the kind with the wizard's own
// titles, descriptions and icons (KIND_INFO; the kind is read with kindOfType, the inverse of buildType) and lets a
// person who may edit the schema change it. A change of kind is a schema change like any other: kindPatch sets the keys
// buildType writes for the new kind, and the builder's save runs the server's dry run and the review (its impact on
// existing documents, and force when they would fail). Kinds that would lose data or meaning are shown as not
// available with the reason (kindChangeProblem). Read-only (a schema managed in code, a plugin's type, no
// schema:write): the kind and the definition keys that make it.
import { useId } from 'react'
import { Tags } from 'lucide-react'
import { KIND_INFO, KIND_KEYS, TYPE_KINDS, kindChangeProblem, kindOfType, type TypeKind } from '@separecms/schema-builder'
import { kindPatch, type Json } from '@separecms/type-editor'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { structureIcon } from '@/components/structure/icons'
import { useProject } from '@/lib/project'
import { KindOptions } from '../kind-options'
import { SettingsSection } from './TypeOptions'

/** The type's kind, or "taxonomy" (null: not a document type). */
export const kindOrTaxonomy = (t: Json): TypeKind | 'taxonomy' | null => kindOfType(t) ?? (t.type === 'document' && t.taxonomy && typeof t.taxonomy === 'object' ? 'taxonomy' : null)

export function KindSection({ t, saved, readOnly, update }: { t: Json; saved?: Json | null; readOnly: boolean; update: (patch: Json) => void }) {
  const p = useProject()
  const id = useId()
  const kind = kindOrTaxonomy(t)
  if (!kind) return null
  const was = saved ? kindOrTaxonomy(saved) : null
  const changed = !!was && was !== kind
  const title = kind === 'taxonomy' ? 'Taxonomy' : KIND_INFO[kind].title
  const Icon = kind === 'taxonomy' ? Tags : structureIcon(KIND_INFO[kind].icon)
  const from = was ?? kind
  const unavailable = Object.fromEntries(TYPE_KINDS.map((k) => [k, kindChangeProblem(from, k)]).filter(([, why]) => why)) as Partial<Record<TypeKind, string>>
  const sites = p.project.settings.sites?.length ?? 0
  return (
    <SettingsSection id="kind" title="Kind" hint="What kind of type this is, as in Add document type. Changing it is a schema change: the review before saving shows what the server says about existing documents." state={title}>
      {readOnly || kind === 'taxonomy' ? (
        <>
          <div className="flex items-start gap-3 rounded-lg border bg-muted/30 p-3" data-testid="type-kind-current" data-kind={kind}>
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground" aria-hidden><Icon className="size-4" /></span>
            <span className="min-w-0 space-y-0.5">
              <span className="block text-sm font-medium">{title}</span>
              <span className="block text-xs text-muted-foreground">{kind === 'taxonomy' ? 'Terms that documents are sorted by, edited as a list or a tree.' : KIND_INFO[kind].description}</span>
            </span>
          </div>
          {kind === 'taxonomy'
            ? <p className="text-xs text-muted-foreground">{kindChangeProblem('taxonomy', 'standard')}</p>
            : <p className="text-xs text-muted-foreground" data-testid="type-kind-code">{kind === 'standard' ? "The default: the type's definition sets " : "Set in the type's definition: "}<code className="font-mono [overflow-wrap:anywhere]">{KIND_KEYS[kind]}</code>.{p.schemaOwner === 'code' && ' This schema is managed in code: change it there and deploy.'}</p>}
        </>
      ) : (
        <>
          <KindOptions value={kind} onChange={(k) => update(kindPatch(t, k))} unavailable={unavailable} idPrefix={`${id}-kind`} testId="type-kind" />
          {kind === 'singleton' && (
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0"><Label htmlFor={`${id}-persite`} className="text-sm">One per website</Label>
                <p className="mt-0.5 text-xs text-muted-foreground">{sites ? `A document for each website of this project, with the id ${String(t.name)}--<website>.` : 'Add websites in Settings › Websites to use this.'}</p></div>
              <Switch id={`${id}-persite`} checked={t.singleton === 'perSite'} disabled={!sites && t.singleton !== 'perSite'} onCheckedChange={(v) => update({ singleton: v ? 'perSite' : true })} />
            </div>
          )}
          {changed && (
            <p role="status" className="rounded-md border border-amber-500/40 bg-amber-500/5 p-2.5 text-xs text-amber-800 dark:text-amber-300" data-testid="type-kind-changed">
              {KIND_INFO[was as TypeKind].title} becomes {title} when you save. {kind === 'singleton'
                ? <>One per site keeps one document, with the id <code className="font-mono">{String(t.name)}</code>; documents with other ids stay stored. </>
                : was === 'singleton' ? 'The one document stays and new ones can be added. ' : ''}
              The review before saving shows the documents this type has and whether any would fail.
            </p>
          )}
        </>
      )}
    </SettingsSection>
  )
}
