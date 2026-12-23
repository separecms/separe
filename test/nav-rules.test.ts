// TES-779, TES-822: the sidebar's role defaults (admin/src/lib/tools.ts), the Studio paths of pins and the settings search (admin/src/lib/nav-rules.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pinPath, pinTarget, pinnedTool, searchSettings } from '../admin/src/lib/nav-rules.ts'
import { studioModule } from './studio-modules.ts'

const { sidebarTools } = await studioModule('lib/tools')

const role = (perms: string[], admin = false) => ({ perms: new Set(admin ? ['admin'] : perms), can: (x: string) => admin || perms.includes(x) })

test('role defaults: editor, developer and admin, fixed by permissions', () => {
  assert.deepEqual(sidebarTools(role(['content:read', 'content:write'])), ['content', 'media', 'inbox'], 'editor')
  assert.deepEqual(sidebarTools(role(['content:read'])), ['content', 'media', 'inbox'], 'viewer and contributor')
  assert.deepEqual(sidebarTools(role(['content:read', 'content:write', 'schema:write'])), ['content', 'media', 'inbox', 'schema', 'query'], 'developer')
  assert.deepEqual(sidebarTools(role([], true)), ['content', 'media', 'releases', 'inbox', 'activity'], 'admin')
  // Activity is no default without admin, even with activity:read; it stays in More.
  assert.ok(!sidebarTools(role(['content:read', 'activity:read'])).includes('activity'))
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

test('settings search: sections by label, hint and id; tabs by their label and hint', () => {
  const sections = [
    { id: 'general', label: 'General', hint: 'Name, project ID, default dataset, archive and delete' },
    { id: 'api', label: 'API', hint: 'Tokens, connections of MCP clients, CORS origins and webhooks', pages: [{ id: 'tokens', label: 'Tokens' }, { id: 'webhooks', label: 'Webhooks' }] },
    { id: 'languages', label: 'Languages & URLs', hint: 'Languages, fallbacks, URL structure and redirects', pages: [{ id: 'languages', label: 'Languages & URLs' }, { id: 'redirects', label: 'Redirects' }] },
  ]
  const ids = (q: string) => searchSettings(sections, q).map((h) => (h.tab ? `${h.id}/${h.tab.id}` : h.id))
  assert.deepEqual(ids(''), [])
  assert.deepEqual(ids('archive'), ['general'])
  assert.deepEqual(ids('webhook'), ['api', 'api/webhooks'])
  assert.deepEqual(ids('api'), ['api'], 'the section, not each of its tabs')
  assert.deepEqual(ids('api tokens'), ['api', 'api/tokens'])
  assert.deepEqual(ids('REDIRECTS'), ['languages', 'languages/redirects'])
  assert.deepEqual(ids('nothing like this'), [])
  const media = [{ id: 'media', label: 'Media', hint: 'Alt text and social embeds', pages: [{ id: 'media', label: 'Media' }, { id: 'embeds', label: 'Embeds and maps', hint: 'Social embeds and the map style' }] }]
  assert.deepEqual(searchSettings(media, 'social embed').map((h) => h.tab?.id ?? h.id), ['media', 'embeds'], 'a tab by its hint')
})
