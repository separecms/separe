// TES-884: the documents this tab has just created (+ New in a list, ⌘K, a template, a new page). The editor that opens
// one of them puts the cursor in its title once; a document opened any other way (a list row, J and K) keeps the focus
// where the person has it.
const created = new Set<string>()

/** Remember a document this tab created (its base id). */
export function markNew(id: string): void { created.add(id.replace(/^drafts\./, '')) }

/** True once for a document this tab created: the editor's first open of it. */
export function takeNew(id: string): boolean { return created.delete(id.replace(/^drafts\./, '')) }
