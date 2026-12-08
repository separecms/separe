// WS-I ↔ WS-J: desk items for form types (opt-in for custom structures since 0.15; the Submissions screen is the default place).
// Replaces WS-J's built-in "submissions" contributor (same name) with one that knows the configured statuses and forms:
//   Submissions → <type> → New (first status) / All → documents
// Everything filters on plain system fields: _submission.status, _submission.receivedAt.
import { registerDefaultStructureContributor } from '../structure/defaults.ts'
import type { StructureItem } from '../structure/types.ts'
import type { TypeDef } from '../schema/types.ts'
import { formStatuses } from '../content/visibility.ts'

const NEWEST = [{ field: '_submission.receivedAt', direction: 'desc' as const }]
const text = (t: unknown, locale: string, fallback: string): string =>
  typeof t === 'string' ? t : t && typeof t === 'object' ? String((t as Record<string, string>)[locale] ?? Object.values(t as Record<string, string>)[0] ?? fallback) : fallback

// Every count below is derived from a list (badge `filter` / `from`), never a hand-written query: hand-written counts
// skipped the site filter and the read scope that the lists apply, so a folder could disagree with its own "New" list.
const newFilter = (t: TypeDef) => `_submission.status == ${JSON.stringify(formStatuses(t)[0].value)}`

/** Structure items for one form type (also usable in custom structures, see the seed). */
function submissionsItemsFor(t: TypeDef, locale: string): StructureItem[] {
  // Literal filters (status values are validated to [a-z0-9_-]), so they read well in the Structure view.
  const first = formStatuses(t)[0]
  const items: StructureItem[] = [
    { kind: 'list', id: 'new', title: text(first.title, locale, first.value), icon: 'sparkles', types: [t.name], filter: newFilter(t),
      ordering: NEWEST, badge: { tone: 'accent' } },
    { kind: 'type', id: 'all', type: t.name, title: 'All', icon: 'list', ordering: NEWEST, badge: 'count' },
  ]
  return items
}

/** The desk group's description: the same submissions as the Submissions screen (shown as the group's tooltip). */
export const SUBMISSIONS_DESCRIPTION = 'Submissions from your website\'s forms, private to your team. Work through them in Submissions (sidebar): bulk status changes, export and form settings.'

/** A folder for one form type: its badge is the "New" list's count, so the two always agree. */
export function submissionsGroupFor(t: TypeDef, locale: string, group: { id: string; title: string; icon?: string; description?: string }): StructureItem {
  return { kind: 'group', icon: 'lock', ...group, badge: { from: 'new', tone: 'accent' }, children: submissionsItemsFor(t, locale) } as StructureItem
}

// WS-G (0.15): leads are read in Submissions (sidebar), so the generated desk no longer has an "Submissions" group: form types are
// only claimed (kept out of the desk). A custom structure opts in with submissionsGroupFor() / submissionsItemsFor().
// 0.54: while the forms module is off there is no Submissions screen, so the desk gets a "Form submissions" group to read them in.
registerDefaultStructureContributor('submissions', ({ schema, formsOff }) => {
  const forms = schema.documentTypes().filter((t) => t.visibility === 'private' && t.form?.enabled)
  if (!forms.length) return null
  if (formsOff) {
    return { claimTypes: forms.map((t) => t.name), items: [{ kind: 'group', id: 'form-submissions', title: 'Form submissions', icon: 'inbox',
      description: 'Submissions of your website\'s forms, private to your team. The Forms and submissions module is off: they are read-only here and the forms accept no new ones.',
      children: forms.map((t) => ({ kind: 'type', type: t.name, ...(t.title ? { title: t.title } : {}) })) } as StructureItem] }
  }
  return { claimTypes: forms.map((t) => t.name), items: [] }
}, { order: 200 })
