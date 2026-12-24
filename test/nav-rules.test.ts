// TES-779, TES-822: the sidebar's role defaults (admin/src/lib/tools.ts), the Studio paths of pins and the ranking of the searches (admin/src/lib/nav-rules.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pinPath, pinTarget, pinnedTool, rank } from '../admin/src/lib/nav-rules.ts'
import { studioModule } from './studio-modules.ts'

const { sidebarTools } = await studioModule('lib/tools')

const role = (perms: string[], admin = false) => ({ perms: new Set(admin ? ['admin'] : perms), can: (x: string) => admin || perms.includes(x) })

test('role defaults: editor, developer and admin, fixed by permissions', () => {
  assert.deepEqual(sidebarTools(role(['content:read', 'content:write'])), ['content', 'media', 'craft', 'inbox'], 'editor')
  assert.deepEqual(sidebarTools(role(['content:read'])), ['content', 'media', 'craft', 'inbox'], 'viewer and contributor')
  assert.deepEqual(sidebarTools(role(['content:read', 'content:write', 'schema:write'])), ['content', 'media', 'craft', 'inbox', 'schema', 'query'], 'developer')
  assert.deepEqual(sidebarTools(role([], true)), ['content', 'media', 'releases', 'craft', 'inbox', 'activity'], 'admin')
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

test('search ranking: the label first, then the label with its trail, then the hint and the keywords', () => {
  const rows = [
    { label: 'General', hint: 'Name, project ID, default dataset, archive and delete' },
    { label: 'API', hint: 'Tokens, connections, CORS origins and webhooks' },
    { label: 'Tokens', trail: 'Settings › API', keywords: 'secret bearer' }, { label: 'Webhooks', trail: 'Settings › API' },
    { label: 'Two-factor', trail: 'Settings › Members', keywords: '2fa mfa' }, { label: 'Écran', keywords: 'display' },
  ]
  const labels = (q: string, n?: number) => rank(rows, q, n).map((r: { label: string }) => r.label)
  assert.deepEqual(labels(''), [])
  assert.deepEqual(labels('archive'), ['General'], 'a word of the hint')
  assert.deepEqual(labels('webhook'), ['Webhooks', 'API'], 'the page itself before the page that mentions it')
  assert.deepEqual(labels('api'), ['API'], 'the trail alone is no match')
  assert.deepEqual(labels('api tokens'), ['Tokens', 'API'], 'a page by its place and its name')
  assert.deepEqual(labels('2FA'), ['Two-factor'])
  assert.deepEqual(rank([{ label: 'Warn below this score' }, { label: 'New API token' }], 'cors'), [], 'a plural is a word, not a piece of one')
  assert.equal(rank([{ label: 'New API token' }], 'tokens').length, 1)
  assert.deepEqual(labels('ecran'), ['Écran'], 'accents and case do not matter')
  assert.deepEqual(labels('o', 2).length, 2)
  assert.deepEqual(labels('nothing like this'), [])
})
