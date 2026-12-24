// TES-945: a schema change in plain sentences: what is made or changed, and what happens to stored content. Computed
// from the card, so a viewer who may not see the impact gets the same sentences without counts (withoutImpact).
import type { SchemaCard, SchemaCardChange, SchemaCardType } from './schema-change.ts'

type Card = Pick<SchemaCard, 'types' | 'impactHidden' | 'documents'> & Partial<Pick<SchemaCard, 'alsoAffects'>>

const q = (s: string) => `“${s}”`
/** "A, B and C"; a long list ends with how many more. */
function listed(items: string[], max = 6): string {
  const shown = items.slice(0, max), rest = items.length - shown.length
  if (rest > 0) return `${shown.join(', ')} and ${rest} more`
  return shown.length < 2 ? shown[0] ?? '' : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`
}
const docs = (n: number) => `${n} stored ${n === 1 ? 'document' : 'documents'}`
/** The field of a label ("Projects › SEO › Title" → "SEO › Title"). */
const field = (label: string) => q(label.split(' › ').slice(1).join(' › ') || label)

const KIND_WORDS: Record<NonNullable<SchemaCardType['kind']>, string> = {
  standard: 'content type', singleton: 'type with a single document', tree: 'page type whose pages nest', notion: 'page type with an icon, a cover and pages that nest' }

function madeWords(t: SchemaCardType): string[] {
  if (t.taxonomy) {
    const terms = t.terms ? ` It starts with ${t.terms.count} ${t.terms.count === 1 ? 'term' : 'terms'}: ${listed(t.terms.sample.map((x) => x.title), 8)}${t.terms.count > t.terms.sample.length ? ', …' : ''}.` : ' It starts without terms.'
    return [`Makes the taxonomy ${q(t.title)}${t.taxonomy.hierarchical ? '; its terms nest' : ''}.${terms}`]
  }
  const fields = t.fields ?? []
  return [[`Makes the ${t.group ? 'group of fields' : KIND_WORDS[t.kind ?? 'standard']} ${q(t.title)} with ${fields.length} ${fields.length === 1 ? 'field' : 'fields'}: ${listed(fields, 8)}.`, ...(t.settings ?? [])].join(' ')]
}

const ADDS = new Set(['field_added'])
/** Kinds of change that leave every stored value as it is and valid. */
const LABELS = new Set(['metadata_changed', 'type_metadata_changed', 'fields_reordered'])

function changedWords(t: SchemaCardType, hidden: boolean): string[] {
  const out: string[] = []
  const by = (kinds: Set<string> | string) => t.changes.filter((c) => (typeof kinds === 'string' ? c.kind === kinds : kinds.has(c.kind)))
  const n = t.impact?.documents ?? 0
  const added = by(ADDS).concat(by('field_required_added').filter((c) => !c.before))
  if (added.length) {
    out.push(`Adds ${listed(added.map((c) => field(c.label)))} to ${q(t.title)}.${hidden ? ' Stored documents keep their values; the new field is empty in them.' : n ? ` The ${docs(n)} ${n === 1 ? 'keeps its' : 'keep their'} values; ${added.length === 1 ? 'the new field is' : 'the new fields are'} empty in ${n === 1 ? 'it' : 'them'}.` : ''}`)
  }
  for (const c of by('field_removed')) {
    const held = t.removedWithData.find((r) => r.path === c.path)?.documents ?? 0
    out.push(`Removes ${field(c.label)} from ${q(t.title)}. ${hidden ? 'Values in stored documents stay stored, but the Studio stops showing them.' : held ? `${docs(held)} ${held === 1 ? 'holds a value; it stays' : 'hold a value; the values stay'} stored, but the Studio stops showing ${held === 1 ? 'it' : 'them'}.` : 'No stored document holds a value.'}`)
  }
  for (const r of t.renames) {
    out.push(`Renames ${field(r.label)} to ${q(r.to)} in ${q(t.title)}. ${r.documents === null ? 'Values move to the new name' : r.documents ? `The value moves in ${docs(r.documents)}` : 'No stored document holds a value'}; a website that reads the old name needs an update.`)
  }
  for (const c of by('field_type_changed')) {
    out.push(`Changes the kind of ${field(c.label)} in ${q(t.title)}${c.before && c.after ? ` from ${c.before} to ${c.after}` : ''}. Stored values are not converted.`)
  }
  const rest = t.changes.filter((c) => !added.includes(c) && !['field_removed', 'field_type_changed'].includes(c.kind) && !(c.kind === 'field_required_added' && !c.before))
  const names = (list: SchemaCardChange[]) => listed([...new Set(list.map((c) => (c.path.includes('.') ? field(c.label) : q(t.title))))])
  const labels = rest.filter((c) => LABELS.has(c.kind)), other = rest.filter((c) => !LABELS.has(c.kind))
  if (labels.length) out.push(`Changes how ${names(labels)} ${new Set(labels.map((c) => c.path)).size === 1 ? 'is' : 'are'} titled, described or ordered${labels.some((c) => c.path.includes('.')) ? ` in ${q(t.title)}` : ''}. Stored content stays as it is.`)
  for (const c of other) out.push(`${c.text}: ${c.path.includes('.') ? `${field(c.label)} in ` : ''}${q(t.title)}.`)
  const failing = t.impact?.wouldFail ?? 0
  if (failing) out.push(`${docs(failing)} of ${q(t.title)} would not pass the check any more and ${failing === 1 ? 'needs' : 'need'} a fix before the next publish.`)
  return out
}

/** The sentences of a card, new types first. */
export function schemaWords(card: Card): string[] {
  const made = card.types.filter((t) => t.created), changed = card.types.filter((t) => !t.created)
  const out = [...made.flatMap(madeWords), ...changed.flatMap((t) => changedWords(t, card.impactHidden))]
  for (const a of card.alsoAffects ?? []) out.push(`${q(a.title)} uses a changed group of fields: ${docs(a.documents)}${a.wouldFail ? `, ${a.wouldFail} would not pass the check any more` : ''}.`)
  if (!changed.length && made.length) out.push('Stored content is not touched.')
  return out
}
