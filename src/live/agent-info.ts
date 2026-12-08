// TES-434: what an agent learns about a document's real-time state with get_document: `fieldHashes` (top-level fields,
// for `ifMatch` on edit_document) and `presence` (who else has the document open, and at which field; the caller's own
// entries left out). Presence is omitted when the caller may not see it (src/live/presence.ts presenceAccess).
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { Obj } from '../lib/json.ts'
import { fieldHashes } from '../content/field-hash.ts'
import { presence, presenceAccess } from './presence.ts'

export function realtimeInfo<T extends { id: string; draft: unknown; published: unknown }>(app: App, ctx: Ctx, info: T): T & { fieldHashes: Record<string, string>; presence?: unknown[] } {
  const out: T & { fieldHashes: Record<string, string>; presence?: unknown[] } = { ...info, fieldHashes: fieldHashes((info.draft ?? info.published) as Obj | null) }
  try {
    presenceAccess(ctx)
    const others = presence(app).list(ctx, info.id, { paths: true }).filter((e) => !e.self).map(({ self: _s, session: _x, ...e }) => e)
    out.presence = others
  } catch { /* no presence for this caller */ }
  return out
}
