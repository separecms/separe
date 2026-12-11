// TES-779: the calm sidebar's role defaults and the Studio paths of pins (admin/src/lib/calm-nav.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CALM_SETTINGS_GROUPS, pinPath, pinTarget, pinnedTool, roleDefaults, searchSettings } from '../admin/src/lib/calm-nav.ts'

const role = (perms: string[], admin = false) => ({ admin, can: (x: string) => admin || perms.includes(x) })

test('role defaults: editor, developer and admin, fixed by permissions', () => {
  assert.deepEqual(roleDefaults(role(['content:read', 'content:write'])), ['content', 'media', 'tasks'], 'editor')
  assert.deepEqual(roleDefaults(role(['content:read'])), ['content', 'media', 'tasks'], 'viewer and contributor')
  assert.deepEqual(roleDefaults(role(['content:read', 'content:write', 'schema:write'])), ['content', 'media', 'tasks', 'schema', 'query'], 'developer')
  assert.deepEqual(roleDefaults(role([], true)), ['content', 'media', 'releases', 'tasks', 'activity'], 'admin')
  // Activity is no default without admin, even with activity:read; it stays in More.
  assert.ok(!roleDefaults(role(['content:read', 'activity:read'])).includes('activity'))
})

test('pin targets: the keys the server takes and where they open', () => {
  assert.equal(pinTarget.doc('post', 'drafts.hello'), 'doc:post/hello')
  assert.equal(pinTarget.view('post', 'default.post.table'), 'view:post/default.post.table')
  assert.equal(pinTarget.place(['blog', 'posts']), 'place:blog/posts')
  assert.equal(pinTarget.tool('media'), 'tool:media')
  assert.deepEqual(pinPath('doc:post/hello'), { segs: ['content', 'post', 'hello'], search: '' })
  assert.deepEqual(pinPath('view:post/by status'), { segs: ['content', 'post'], search: '?view=by%20status' })
  assert.deepEqual(pinPath('place:blog/posts'), { segs: ['content', 'blog', 'posts'], search: '' })
  assert.deepEqual(pinPath('tool:media'), { segs: ['media'], search: '' })
  assert.deepEqual(pinPath('tool:seo/seo'), { segs: ['plugins', 'seo', 'seo'], search: '' })
  for (const bad of ['media', 'doc:post', 'file:x', 'tool:', 'view:a/b/c']) assert.equal(pinPath(bad), null, bad)
  assert.equal(pinnedTool('tool:media'), 'media')
  assert.equal(pinnedTool('doc:post/x'), null)
})

test('calm settings groups: every settings section in exactly one group', () => {
  const nav = readFileSync(new URL('../admin/src/lib/nav.ts', import.meta.url), 'utf8')
  const block = nav.slice(nav.indexOf('export const SETTINGS_SECTIONS'), nav.indexOf('export const SETTINGS_GROUPS'))
  const ids = [...block.matchAll(/^ {2}\{ id: '([a-z-]+)'/gm)].map((m) => m[1])
  assert.ok(ids.length >= 15, `found ${ids.length} sections`)
  const grouped = CALM_SETTINGS_GROUPS.flatMap((g) => g.ids)
  assert.deepEqual([...grouped].sort(), [...ids].sort())
  assert.equal(new Set(grouped).size, grouped.length)
})

test('settings search: sections by label, hint and id; tabs by their label', () => {
  const sections = [
    { id: 'general', label: 'General', hint: 'Name, project ID, default dataset, archive and delete' },
    { id: 'api', label: 'API', hint: 'Tokens, connections of MCP clients, CORS origins and webhooks', tabs: [{ id: 'tokens', label: 'Tokens' }, { id: 'webhooks', label: 'Webhooks' }] },
    { id: 'languages', label: 'Languages & URLs', hint: 'Languages, fallbacks, URL structure and redirects', tabs: [{ id: 'languages', label: 'Languages & URLs' }, { id: 'redirects', label: 'Redirects' }] },
  ]
  const ids = (q: string) => searchSettings(sections, q).map((h) => (h.tab ? `${h.id}/${h.tab.id}` : h.id))
  assert.deepEqual(ids(''), [])
  assert.deepEqual(ids('archive'), ['general'])
  assert.deepEqual(ids('webhook'), ['api', 'api/webhooks'])
  assert.deepEqual(ids('api'), ['api'], 'the section, not each of its tabs')
  assert.deepEqual(ids('api tokens'), ['api', 'api/tokens'])
  assert.deepEqual(ids('REDIRECTS'), ['languages', 'languages/redirects'])
  assert.deepEqual(ids('nothing like this'), [])
})
