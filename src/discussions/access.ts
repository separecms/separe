// TES-585: who may read discussions, the one rule the discussion API (src/discussions/service.ts) and the Other files
// source (src/files/sources/discussions.ts) share: a person with discussions:read, or a project token without a person
// with discussions:write (a website's read token never reads discussions). Its own module, with no import of the
// services, so the file source can use it without an import cycle.
import type { Access } from '../auth/permissions.ts'
import { can, personOf } from '../auth/permissions.ts'

export function readsDiscussions(a: Access): boolean {
  if (a.principal.kind === 'anonymous' || !can(a, 'discussions:read')) return false
  return !!personOf(a) || can(a, 'discussions:write')
}
