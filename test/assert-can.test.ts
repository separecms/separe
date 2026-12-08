// TES-672: one permission check for routes and services (assertCan): an anonymous caller gets 401, a credential that
// has admin but is limited to datasets gets the scoped-admin hint, anything else 403 naming the permission.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assertCan, type Access } from '../src/auth/permissions.ts'
import { SepareError } from '../src/lib/errors.ts'

const access = (kind: string, perms: string[], extra: Partial<Access> = {}) => ({ principal: { kind }, perms: new Set(perms), projectId: 'p', ...extra }) as unknown as Access
const thrown = (f: () => void) => { try { f() } catch (e) { return e as SepareError } return null }

test('assertCan: passes, 401 for anonymous, 403 with the permission, the scoped-admin hint', () => {
  assert.equal(thrown(() => assertCan(access('user', ['content:write']), 'content:write')), null)
  const anon = thrown(() => assertCan(access('anonymous', []), 'content:write'))!
  assert.deepEqual([anon.status, anon.code], [401, 'unauthorized'])
  const no = thrown(() => assertCan(access('user', ['content:read']), 'content:write'))!
  assert.deepEqual([no.status, no.code, (no.details as { required: string }).required], [403, 'forbidden', 'content:write'])
  assert.ok(no.hint)
  const scoped = thrown(() => assertCan(access('token', ['admin'], { datasets: ['staging'] } as never), 'admin', 'production'))!
  assert.equal(scoped.status, 403)
  assert.match(String(scoped.hint), /not limited to datasets/)
})
