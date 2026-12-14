// A stored activity filter: which activity entries a rule means, in the activity log's own filter grammar
// (src/activity/filters.ts over src/lib/filters.ts). The notifications module's rules use it, and a later digest's
// activity section can use the same shape, so a rule can become a digest section and back.
//
//   { "action": ["document.published", "forms.*"], "docType": ["post"], "not.actorKind": ["system"] }
//
// Keys are the dimensions of the grammar (an `not.` prefix excludes), values a list or a comma-separated string. Only
// the dimensions of MATCH_DIMS: who, what and where, never addresses, clients or free text. `action: ["*"]` means every
// action. What is stored is the normalized form (lists, checked values); `activityMatches` tests an event against it,
// exactly as the activity log's live stream does (eventMatches), so the log's filter bar and a rule always agree.
import { SepareError } from '../lib/errors.ts'
import { filtersOut, type Filters } from '../lib/filters.ts'
import { eventMatches, parseActivityDims, type ActivityDim, type ActivityDims } from './filters.ts'
import type { ActivityEvent } from './types.ts'

/** The dimensions a stored filter may use. */
export const MATCH_DIMS = ['action', 'category', 'outcome', 'actorKind', 'actor', 'via', 'project', 'organization', 'dataset', 'docType', 'targetType'] as const satisfies readonly ActivityDim[]
export type MatchDim = typeof MATCH_DIMS[number]
/** The normalized form: `<dim>` and `not.<dim>` with their values. */
export type ActivityMatch = Record<string, string[]>
/** Every action (`action: ["*"]`). */
export const ALL_ACTIONS = '*'

const invalid = (message: string, hint: string, details?: Record<string, unknown>) => new SepareError(422, 'invalid_activity_filter', message, { ...(details ? { details } : {}), hint })

/**
 * Check and normalize a stored filter. `level` is where it applies: a project's filter cannot name projects, and only
 * the instance's can name organizations (as on the activity log's routes). `requireAction`: the filter must say which
 * actions it means (a rule never sends everything by accident; `*` says so on purpose).
 */
export function parseActivityMatch(raw: unknown, level: 'project' | 'organization' | 'instance', o: { requireAction?: boolean } = {}): ActivityMatch {
  const example = { action: ['document.published', 'forms.*'], docType: ['post'], 'not.actorKind': ['system'] }
  if (raw === undefined || raw === null) raw = {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw invalid('filters must be an object of activity dimensions', `For example ${JSON.stringify(example)}`, { example })
  const q: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === undefined || v === null) continue
    const dim = k.startsWith('not.') ? k.slice(4) : k
    if (!(MATCH_DIMS as readonly string[]).includes(dim)) throw invalid(`Unknown filter "${k}"`, `Filter on ${MATCH_DIMS.join(', ')}; prefix one with "not." to leave values out`, { allowed: MATCH_DIMS })
    const list = Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(',') : null
    if (!list) throw invalid(`${k} must be a list of values or a comma-separated string`, `For example ${JSON.stringify(example)}`)
    q[k] = list.map((s) => s.trim()).filter(Boolean).join(',')
  }
  const star = q.action?.split(',').includes(ALL_ACTIONS)
  if (star) q.action = q.action.split(',').filter((x) => x !== ALL_ACTIONS).join(',')
  let dims: ActivityDims
  try { dims = parseActivityDims(q, { level }) } catch (e) {
    if (e instanceof SepareError) throw invalid(e.message, e.hint ?? 'Check the filter values', e.details as Record<string, unknown> | undefined)
    throw e
  }
  const out = filtersOut(dims as Filters<ActivityDim>, MATCH_DIMS)
  if (star) out.action = [ALL_ACTIONS]
  if (o.requireAction && !out.action?.length) throw invalid('Name the activity: filters.action is a list of action names', 'An action such as document.published, a prefix such as forms.* or auth.2fa.*, or "*" for every action. GET …/notification-rules/actions lists them', { example })
  return out
}

/** The parsed dimensions of a stored filter (`*` drops the action dimension). Stored filters were checked when saved. */
export function matchDims(m: ActivityMatch): ActivityDims {
  const q: Record<string, string> = {}
  for (const [k, v] of Object.entries(m)) {
    const values = k === 'action' ? v.filter((x) => x !== ALL_ACTIONS) : v
    if (values.length) q[k] = values.join(',')
  }
  return parseActivityDims(q, { level: 'instance' })
}

/** Does an event match a stored filter? Pass `dims` (matchDims) when testing many events against one filter. */
export function activityMatches(e: ActivityEvent, m: ActivityMatch | ActivityDims, parsed = false): boolean {
  return eventMatches(e, parsed ? m as ActivityDims : matchDims(m as ActivityMatch))
}

/** The action patterns of a stored filter ("*" for every action), for lists and sentences. */
export const matchActions = (m: ActivityMatch): string[] => m.action ?? []
