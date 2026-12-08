// TES-684: type locks for agents (module type_locks; hidden while it is off). The HTTP routes are
// src/server/routes/type-locks.ts; the state and the check are src/content/type-lock.ts. Reading the state needs no
// tool (CONTRIBUTING § Agent tools): get_schema marks locked types, and call_api GET /type-locks has who and until when.
import { registerToolProvider, type Tool } from '../registry.ts'
import { apiTool, bool, str } from './_api.ts'

registerToolProvider((tc): Tool[] => {
  const p = (rest: string) => `/v1/projects/${tc.project.id}${rest}`
  return [
    apiTool(tc, { name: 'set_type_locked', toolset: 'schema', title: 'Lock or unlock a document type', group: 'admin.schema', perm: 'admin', ann: 'destructive', module: 'type_locks',
      // Unlocking (locked: false, or reset of the Studio's lock) makes locked content writable again: it needs confirm:
      // true (a dry run does not). A call without locked or reset is a 400 with the shapes, not a confirmation request.
      confirmFor: (a: { locked?: unknown; reset?: unknown; dryRun?: boolean }) => (a.locked === false || a.reset === true) && a.dryRun !== true,
      description: 'Lock a document type (locked: true, optional note): every write to its documents is refused for everyone, agents and admins included (409 document_type_locked); reads keep working. '
        + 'locked: false unlocks it; add until (ISO time, at most 30 days ahead) to unlock it for a while: it is locked again then by itself. reset: true removes the Studio\'s lock or unlock (the schema\'s options.locked decides again). '
        + 'Unlocking needs confirm: true: tell the user which type becomes writable and until when, dryRun first. The state: call_api GET /v1/projects/<project>/type-locks. Admins only; not form types.',
      props: {
        type: str('The document type, e.g. "policy"'),
        locked: bool('true: lock; false: unlock (leave it out with reset)'),
        reset: bool('true: remove the Studio\'s lock or unlock, so the schema\'s options.locked decides again'),
        until: str('With locked: false: unlocked until this ISO time, e.g. "2026-12-01T15:00:00Z" (at most 30 days ahead)'),
        note: str('Why (at most 200 characters), e.g. "Published policy versions; changes go through Legal"', { maxLength: 200 }),
        dryRun: bool('Only report the change'),
      }, required: ['type'],
      call: (a) => a.reset === true
        ? { method: 'DELETE', path: p(`/type-locks/${encodeURIComponent(String(a.type))}`), ...(a.dryRun ? { query: { dryRun: 'true' } } : {}) }
        : { method: 'PUT', path: p(`/type-locks/${encodeURIComponent(String(a.type))}`), body: { locked: a.locked, ...(a.until ? { until: a.until } : {}), ...(a.note !== undefined ? { note: a.note } : {}), dryRun: a.dryRun === true } } }),
  ]
})
