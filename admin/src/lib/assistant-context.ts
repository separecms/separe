// TES-770: the context of a message, as chips above the message box: the open document, the selected rows and the
// screen (with the list's type, filters and sort, or the schema type). Each chip is removable, and only what the chips
// show is sent: a removed document goes without its id (also out of the path), a removed selection without the rows, a
// removed screen without its path, label and parameters. Pure (no React): test/studio-assistant-context.test.ts runs it.
// No imports: the server's tests load it too, so the location's shape (lib/assistant-location.ts) is repeated here.
type LocationValue = string | number | boolean | null | string[]
export interface AssistantLocation { path: string; screen: { id: string; label: string }; params?: Record<string, LocationValue>; selection?: { ids: string[]; count: number } }

export type ContextKind = 'document' | 'selection' | 'screen'
/** The location a message sends: every part optional (the server takes any of them, at least one). */
export type SentLocation = Partial<Pick<AssistantLocation, 'path' | 'screen'>> & Pick<AssistantLocation, 'params' | 'selection'>
export interface ContextDoc { id: string; typeTitle: string; title: string }
export interface ContextChip {
  kind: ContextKind
  /** What the chip reads. */
  label: string
  /** Muted words after the label (the dataset, the type). */
  detail?: string
  /** Everything the chip sends, in words (its tooltip). */
  sends: string
}

const valueText = (v: LocationValue) => (Array.isArray(v) ? v.join(', ') : v === null ? 'none' : String(v))
/** Parameters worth naming on the screen chip (the dataset is its detail). */
const shownParams = (loc: AssistantLocation) => Object.entries(loc.params ?? {}).filter(([k, v]) => k !== 'dataset' && v !== '' && v !== null && !(Array.isArray(v) && !v.length))

/** The chips of this moment: the document (when one is open), the selection (when rows are selected) and the screen. */
export function contextChips(here: AssistantLocation | null, doc: ContextDoc | null): ContextChip[] {
  const out: ContextChip[] = []
  if (doc) out.push({ kind: 'document', label: doc.title || 'Untitled', detail: doc.typeTitle, sends: `The open document (${doc.typeTitle}: ${doc.title || 'Untitled'}) with its fields` })
  const sel = here?.selection
  if (sel?.count) out.push({ kind: 'selection', label: `${sel.count} selected`, sends: `The ids of the selected rows${sel.count > sel.ids.length ? ` (the first ${sel.ids.length})` : ''}` })
  if (here?.screen) {
    const ds = typeof here.params?.dataset === 'string' ? here.params.dataset : undefined
    const params = shownParams(here)
    out.push({ kind: 'screen', label: here.screen.label, ...(ds ? { detail: ds } : {}),
      sends: [`This screen (${here.screen.label})${ds ? ` in ${ds}` : ''}`, params.length ? `with ${params.map(([k, v]) => `${k}: ${valueText(v)}`).join('; ')}` : ''].filter(Boolean).join(' ') })
  }
  return out
}

/** A document id, its draft id or the id in a path segment or a parameter. */
const isDocId = (v: string, id: string) => v === id || v === `drafts.${id}` || decodeURIComponent(v) === id

/** What a message sends: only the chips that are left. */
export function contextPayload(here: AssistantLocation | null, doc: ContextDoc | null, removed: ReadonlySet<ContextKind>): { documentId: string | null; location?: SentLocation } {
  const documentId = doc && !removed.has('document') ? doc.id : null
  if (!here) return { documentId }
  const loc: SentLocation = {}
  if (!removed.has('screen')) {
    let path = here.path
    let params = here.params
    if (doc && removed.has('document')) {
      // The document goes nowhere: not as the open document, not in the route or its parameters.
      if (path) {
        const [p, q = ''] = path.split('?')
        const kept = new URLSearchParams(q)
        for (const [k, v] of [...kept.entries()]) if (isDocId(v, doc.id)) kept.delete(k)
        const query = kept.toString()
        path = `${p.split('/').filter((seg) => !isDocId(seg, doc.id)).join('/') || '/'}${query ? `?${query}` : ''}`
      }
      if (params) params = Object.fromEntries(Object.entries(params).filter(([, v]) => !(typeof v === 'string' && isDocId(v, doc.id)) && !(Array.isArray(v) && v.some((x) => isDocId(x, doc.id)))))
    }
    if (path) loc.path = path
    if (here.screen) loc.screen = here.screen
    if (params && Object.keys(params).length) loc.params = params
  }
  if (!removed.has('selection') && here.selection?.count) loc.selection = here.selection
  return Object.keys(loc).length ? { documentId, location: loc } : { documentId }
}
