// TES-585: project discussions for agents (the `workspace.discussions` part, the toolset "collaboration"; src/discussions/service.ts,
// docs/guides/discussions.md). The tools call the discussion routes in-process as the agent
// (src/server/routes/discussions.ts), so the rules are exactly those of the HTTP API: a person's agent credential acts
// as that person (edits and trashes only their posts), a project token needs discussions:write, and moderation (pin,
// lock, categories, other people's posts) needs a project admin; for AI agents it is on the fixed floor (a person approves).
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { callApi } from '../dispatch.ts'
import { SepareError } from '../../lib/errors.ts'
import { apiTool, bool, enc, str, pagingProps, pagingQuery } from './_api.ts'

// Pinning, locking and trashing are moderation, as for call_api (a post DELETE counts as admin.discussions).
const MODERATION = (a: Record<string, unknown> | undefined) => !!a && (a.pinned !== undefined || a.locked !== undefined || a.trash === true)

export const registerDiscussionTools = () => registerToolProvider((tc): Tool[] => {
  const base = `/v1/projects/${tc.project.id}/discussions`
  const id = str('Discussion id (dsc_…)')
  const BODY = 'The text (up to 10000 characters; Markdown: **bold**, *italic*, `code`, code blocks, [links](https://…), lists, > quotes, [Title](doc:<type>/<id>)). Mention a person with @[Name](user:<id>) or <@user id> (stored and shown as <@user id>): only people who may read discussions (get_discussion with people: true lists them); anyone else is refused (422 mention_not_allowed).'
  const ATTACH = { type: 'array', maxItems: 10, description: 'Files (at most 10, 25 MB each: images, PDF, office documents, text, CSV, ZIP): "catt_…" (an upload: POST /v1/projects/<project>/discussions/attachments), { assetId } (a media asset you may read, copied) or { url, name? } (fetched once).',
    items: { anyOf: [{ type: 'string' }, { type: 'object', properties: { assetId: { type: 'string' } }, required: ['assetId'] }, { type: 'object', properties: { url: { type: 'string' }, name: { type: 'string' } }, required: ['url'] }] } }
  return [
    {
      name: 'list_discussions', toolset: 'collaboration', untrustedOutput: true, title: 'List discussions', group: 'content.read', perm: 'discussions:read', module: 'workspace.discussions',
      annotations: { title: 'List discussions', ...ANN.read },
      description: 'The project\'s discussions (a forum for its team, never part of the content or GROQ), pinned first, then newest activity first. ' +
        '{ discussions: [{ id, title, category: { id, name, color } | null, author, createdAt, lastActivityAt, replies, participants: [{ id, name }], pinned, locked, answered: { postId, number } | null, excerpt, following, unread, waiting? }], page, pageSize, total, pages, sort, order, unread, counts }. ' +
        'filter: unread, mine (you started it or wrote in it), following, answered, unanswered (open, no answer marked and no reply from anyone but its author), or waiting (it waits for your answer: you are mentioned and have not written since, or you started it and someone else wrote last; each with waiting { reason, commentId, excerpt, at }). ' +
        'category: a category id, or "none". q searches titles and posts. Discussions in the Trash: list_deleted_documents { kind: "discussions" }. categories: true adds the project\'s categories. Paged with page and pageSize (default 20, max 100); order reverses the time order (pinned stay first).',
      inputSchema: toolHelpers.obj({
        filter: str('Which discussions', { enum: ['unread', 'mine', 'following', 'answered', 'unanswered', 'waiting'] }), category: str('A category id (categories: true lists them), or "none"'), q: str('Search titles and posts'),
        categories: bool('Also return the categories'), ...pagingProps(['time'], 20, 100),
      }, []),
      run: async (a) => {
        const list = await callApi(tc.app, tc.access.principal, { method: 'GET', path: base, query: { filter: a.filter, category: a.category, q: a.q, ...pagingQuery(a), pageSize: a.pageSize ?? 20 } }) as Record<string, unknown>
        if (!a.categories) return list
        const cats = await callApi(tc.app, tc.access.principal, { method: 'GET', path: `${base}/categories` }) as { categories: unknown[] }
        return { ...list, categories: cats.categories }
      },
    },
    {
      name: 'get_discussion', toolset: 'collaboration', untrustedOutput: true, title: 'Read a discussion', group: 'content.read', perm: 'discussions:read', module: 'workspace.discussions',
      annotations: { title: 'Read a discussion', ...ANN.read },
      description: 'One discussion with its posts: the first post (number 0), then the live replies (#1, #2, …), each { id, number, body (Markdown, mentions as <@user id>), mentions, author, createdAt, editedAt, answer, attachments [{ name, kind, url }] (signed URLs, valid up to an hour), reactions, can }, ' +
        'plus followers, pinned, locked, answered, category and can { reply, edit, answer, moderate, trash, follow }. people: true adds the people you may mention; history: true adds its activity (who started, replied, edited and moderated it). Reading does not mark it read for your person.',
      inputSchema: toolHelpers.obj({ id, people: bool('Also return the people you may mention'), history: bool('Also return its activity') }, ['id']),
      run: async (a) => {
        const one = await callApi(tc.app, tc.access.principal, { method: 'GET', path: `${base}/${enc(a.id)}` }) as Record<string, unknown>
        const people = a.people ? (await callApi(tc.app, tc.access.principal, { method: 'GET', path: `${base}/people` }) as { people: unknown[] }).people : undefined
        const history = a.history ? (await callApi(tc.app, tc.access.principal, { method: 'GET', path: `${base}/${enc(a.id)}/history` }) as { events: unknown[] }).events : undefined
        return { ...one, ...(people ? { people } : {}), ...(history ? { history } : {}) }
      },
    },
    apiTool(tc, {
      name: 'start_discussion', toolset: 'collaboration', title: 'Start a discussion', group: 'content.write', perm: 'discussions:write', ann: 'write', module: 'workspace.discussions',
      policyFor: (a) => ({ group: 'content.write', readOnly: a?.dryRun === true }),
      description: 'Start a project discussion: a title and a first post (text, files or both), in a category if the project has them (list_discussions with categories: true). You follow it; mentioned people are notified (and emailed unless they turned it off). ' +
        `${BODY} Returns { discussion }. dryRun: true checks everything and writes nothing. Needs a person's credential with discussions:write or a project token with discussions:write.`,
      props: { title: str('What it is about (at most 200 characters)'), body: str(BODY), categoryId: str('A category id (optional)'), attachments: ATTACH, dryRun: bool('Check without writing') },
      required: ['title'],
      call: (a) => ({ method: 'POST', path: base, body: { title: a.title, body: a.body, categoryId: a.categoryId, attachments: a.attachments, dryRun: a.dryRun === true } }),
    }),
    apiTool(tc, {
      name: 'reply_to_discussion', toolset: 'collaboration', title: 'Reply in a discussion', group: 'content.write', perm: 'discussions:write', ann: 'write', module: 'workspace.discussions',
      policyFor: (a) => ({ group: 'content.write', readOnly: a?.dryRun === true }),
      description: `Reply in a discussion (text, files or both). A locked discussion takes replies from project admins only (409 discussion_locked). You follow it; its followers and the people you mention are notified. ${BODY} Returns { post, discussion }. dryRun: true checks without writing.`,
      props: { id, body: str(BODY), attachments: ATTACH, dryRun: bool('Check without writing') },
      required: ['id'],
      call: (a) => ({ method: 'POST', path: `${base}/${enc(a.id)}/replies`, body: { body: a.body, attachments: a.attachments, dryRun: a.dryRun === true } }),
    }),
    apiTool(tc, {
      // 0.121: one tool changes a discussion and its posts (edit, trash, react: the reach comments have).
      name: 'update_discussion', toolset: 'collaboration', title: 'Change a discussion', group: 'content.write', perm: 'discussions:write', ann: 'update', module: 'workspace.discussions',
      // Moderation (pin, lock) is its own policy group, on the fixed floor for AI agents: a person approves it.
      policyFor: (a) => ({ group: MODERATION(a) ? 'admin.discussions' : 'content.write', readOnly: a?.dryRun === true }),
      description: 'Change a discussion: title and categoryId (null: no category) by its author or a project admin; answerId: the reply that answers it (null takes it back; its author or an admin); pinned and locked (true or false) by project admins only, as moderation (403 discussions_moderation otherwise; AI agents wait for a person\'s approval); trash: true moves it to the Trash (its author or an admin). ' +
        'postId changes one post instead: body and attachments edit your own post (nobody edits another person\'s), trash: true moves a reply to the Trash (yours; admins: any), react or unreact adds or removes your emoji (people only). ' +
        'Returns { discussion, changes } (a post: { post }). Recorded in the activity log. dryRun: true checks a change of the discussion or an edit without writing.',
      props: { id, title: str('A new title'), categoryId: { type: ['string', 'null'], description: 'A category id, or null for none' }, answerId: { type: ['string', 'null'], description: 'The post id of the reply that answers it, or null' },
        pinned: bool('Pin it to the top of the list (admins)'), locked: bool('Lock it: no new replies (admins)'), trash: bool('Move it (with postId: that reply) to the Trash'),
        postId: str('Change this post instead (get_discussion lists them)'), body: str('With postId: the new text (Markdown, mentions as in reply_to_discussion)'), attachments: ATTACH,
        react: str('With postId: add your emoji, e.g. "👍"'), unreact: str('With postId: remove your emoji'), dryRun: bool('Check without writing') },
      required: ['id'],
      call: (a) => {
        const own = ['title', 'categoryId', 'answerId', 'pinned', 'locked'].filter((k) => a[k] !== undefined)
        const post = ['body', 'attachments', 'react', 'unreact'].filter((k) => a[k] !== undefined)
        if (!a.postId) {
          if (post.length) throw new SepareError(400, 'bad_request', `${post.join(', ')} go with postId`, { hint: 'Pass postId (get_discussion lists the posts); reply_to_discussion adds a reply' })
          if (a.trash === true) {
            if (own.length) throw new SepareError(400, 'bad_request', 'trash goes alone', { hint: 'Trash the discussion in one call, change it in another' })
            return { method: 'DELETE', path: `${base}/${enc(a.id)}` }
          }
          return { method: 'PATCH', path: `${base}/${enc(a.id)}`, body: { title: a.title, categoryId: a.categoryId, answerId: a.answerId, pinned: a.pinned, locked: a.locked, dryRun: a.dryRun === true } }
        }
        const doing = [a.trash === true && 'trash', (a.body !== undefined || a.attachments !== undefined) && 'edit', a.react && 'react', a.unreact && 'unreact'].filter(Boolean)
        if (own.length || doing.length !== 1) throw new SepareError(400, 'bad_request', own.length ? `${own.join(', ')} change the discussion, not a post` : 'With postId, do one thing: body or attachments, trash, react or unreact', { hint: 'One call changes the discussion (without postId) or one post (with postId)' })
        const P = `${base}/posts/${enc(a.postId)}`
        if (a.trash === true) return { method: 'DELETE', path: P }
        if (a.react) return { method: 'POST', path: `${P}/reactions`, body: { emoji: a.react } }
        if (a.unreact) return { method: 'DELETE', path: `${P}/reactions`, query: { emoji: a.unreact } }
        return { method: 'PATCH', path: P, body: { body: a.body, attachments: a.attachments, dryRun: a.dryRun === true } }
      },
    }),
  ]
})
