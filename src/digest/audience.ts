// TES-819 (workstream 5): the shape of a digest's channel targets and its audience role, without the services, so the
// agent boundaries (src/auth/agent-boundaries.ts) can compare a write with the stored digest cheaply.
//
//   "targets": [{ "channel": "nch_…" }]
//   "audienceRole": "viewer"
//
// A target is a notification channel of the digest's place (src/channels/). Its copy has no person: it is rendered as
// the audience role (./targets.ts), never with private types, private datasets or form submissions. Adding, changing or removing targets and the audience role is Studio only.

/** A notification channel of the digest's place. */
export interface DigestTarget { channel: string }
/** The roles a channel's copy can be rendered as: the built-in roles below admin (admin data never goes to a channel). */
export const AUDIENCE_ROLES = ['viewer', 'contributor', 'editor', 'developer'] as const
export type AudienceRole = (typeof AUDIENCE_ROLES)[number]
/** The audience role when targets name none. */
export const DEFAULT_AUDIENCE: AudienceRole = 'viewer'
/** The most targets a digest has. */
export const MAX_TARGETS = 10

/** A target's stable key: `channel:<id>` (a delivery row's recipient, its period). */
export const targetKey = (t: DigestTarget): string => `channel:${t.channel}`
export const isTargetKey = (s: string) => s.startsWith('channel:')
/** The target a key names (null: not a target's key). */
export function targetFromKey(key: string): DigestTarget | null {
  const id = isTargetKey(key) ? key.slice('channel:'.length) : ''
  return id ? { channel: id } : null
}

/** The targets of a stored definition (older definitions have none). */
export const targetsOf = (d: { targets?: DigestTarget[] | null } | null | undefined): DigestTarget[] => (Array.isArray(d?.targets) ? d!.targets! : [])
/** The audience role of a stored definition. */
export const audienceOf = (d: { audienceRole?: string | null } | null | undefined): AudienceRole => ((AUDIENCE_ROLES as readonly unknown[]).includes(d?.audienceRole) ? d!.audienceRole as AudienceRole : DEFAULT_AUDIENCE)

/** The keys a body's `targets` names, as far as it can be read (anything unreadable counts as a change). */
function keysOf(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null
  const out: string[] = []
  for (const t of v) {
    if (!t || typeof t !== 'object' || Array.isArray(t)) return null
    const o = t as Record<string, unknown>
    if (typeof o.channel !== 'string') return null
    out.push(`channel:${o.channel}`)
  }
  return out
}

/**
 * Does this write change the digest's targets or audience role? `prev` is the stored definition (null for a new
 * digest), `body` the request: a field that is absent keeps its value; a new digest changes them when it names any.
 * Order does not matter; a role named while there are no targets is a change only when it differs from the stored one.
 */
export function changesTargets(prev: { targets?: DigestTarget[] | null; audienceRole?: string | null } | null, body: unknown): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false
  const b = body as Record<string, unknown>
  const before = targetsOf(prev).map(targetKey).sort()
  if (b.targets !== undefined && b.targets !== null) {
    const after = keysOf(b.targets)
    if (!after || after.sort().join('\n') !== before.join('\n')) return true
  } else if (b.targets === null && before.length) return true
  if (b.audienceRole !== undefined && (b.audienceRole ?? DEFAULT_AUDIENCE) !== audienceOf(prev)) return true
  return false
}
