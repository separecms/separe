// TES-686: "Kinds of document type", the block of the agent guide (get_schema { format: "guide" }) that says how to make
// each kind the Studio's Add document type wizard offers, and the choices of its Options step. It is generated from
// the wizard's own source (src/schema/builder.ts): the titles and descriptions are KIND_INFO, the keys KIND_KEYS, and
// every example is the output of buildType for a minimal draft of that kind, so the wizard and the guide cannot drift
// (test/kinds-guide.test.ts fails for a kind without an entry).
import { KIND_INFO, KIND_KEYS, TYPE_KINDS, buildType, fieldDraft, newDraft, titleFromName, type TypeDraft, type TypeKind } from './builder.ts'

type Json = Record<string, unknown>

/** The name of each kind's example (a Record, so a new kind needs one). */
const EXAMPLE_NAME: Record<TypeKind, string> = { standard: 'post', notion: 'note', tree: 'docPage', singleton: 'siteSettings', form: 'contact' }

/** What else an agent needs to know about a kind, besides its keys. */
const NOTES: Record<TypeKind, string> = {
  standard: '',
  notion: '',
  tree: 'Documents get built-in parent and order fields.',
  singleton: 'The document id is the type name ("siteSettings"); per website "siteSettings--<site id>", created with {"site": "<site id>"}.',
  form: 'Make and change forms with create_form and update_form, not upsert_type.',
}

/** The smallest draft of a kind: one field, every option off. */
export function minimalDraft(kind: TypeKind): TypeDraft {
  const name = EXAMPLE_NAME[kind]
  return {
    ...newDraft(kind, { name, title: titleFromName(name) }), icon: undefined, private: kind === 'form', translation: 'none', featuredImage: false, dates: false, maxDepth: undefined, perSite: false,
    fields: [kind === 'form' ? fieldDraft('email', 'Email', { required: true }) : fieldDraft('string', 'Title')],
  }
}

/** The options of the wizard's Options step, each as the keys it adds to a collection's type. */
const OPTIONS: [string, Partial<TypeDraft>, string][] = [
  ['Private', { private: true }, 'never returned to the website or public tokens; perDocumentVisibility: true lets editors make single documents public or private'],
  ['Translation in the fields', { translation: 'field' }, 'one document, a value per language in text fields'],
  ['A document per language', { translation: 'document' }, 'linked to the original; not for one per site'],
  ['Publishing dates', { dates: true }, 'publishedAt is set on the first publish, updatedAt on every publish'],
  ['Featured image', { featuredImage: true }, 'see Featured image below'],
]

const compact = (v: unknown) => JSON.stringify(v)

/** What an option changes: its top-level keys, the fields it adds and the fields it changes. */
function delta(a: Json, b: Json): string {
  const out: string[] = []
  for (const k of Object.keys(b)) if (k !== 'fields' && compact(a[k]) !== compact(b[k])) out.push(`${k}: ${compact(b[k])}`)
  const before = new Map(((a.fields ?? []) as Json[]).map((f) => [f.name, compact(f)]))
  const added = ((b.fields ?? []) as Json[]).filter((f) => !before.has(f.name))
  const changed = ((b.fields ?? []) as Json[]).filter((f) => before.has(f.name) && before.get(f.name) !== compact(f))
  if (changed.length) out.push(`fields: ${changed.map(compact).join(', ')}`)
  if (added.length) out.push(`adds the fields ${added.map((f) => `${String(f.name)} (${String(f.type)})`).join(', ')}`)
  return out.join('; ')
}

/** The guide entries: one per kind, then the options. */
export function kindsGuideEntries(): { kind?: TypeKind; text: string }[] {
  const kinds = TYPE_KINDS.map((kind) => {
    const info = KIND_INFO[kind]
    const note = NOTES[kind]
    return { kind, text: `${info.title} (${info.description.replace(/\.$/, '')}): ${KIND_KEYS[kind]}.${note ? ` ${note}` : ''} e.g. ${compact(buildType(minimalDraft(kind)))}` }
  })
  const base = buildType(minimalDraft('standard')) as unknown as Json
  const options = OPTIONS.map(([title, patch, what]) => `${title}: ${delta(base, buildType({ ...minimalDraft('standard'), ...patch }) as unknown as Json)} (${what})`).join('. ')
  return [
    { text: 'Kinds of document type (what the Studio\'s Add document type offers; a type is one kind, options combine freely):' },
    ...kinds,
    { text: `Options (any kind but website forms): ${options}. Change a kind or an option with upsert_type (dryRun first): a website form and a content type do not change into each other` },
  ]
}

/** The block as guide lines. */
export const kindsGuide = (): string[] => kindsGuideEntries().map((e) => (e.kind ? `  ${e.text}` : e.text))
