// TES-521: comments for agents (the `workspace.comments` part; src/comments/service.ts, docs/guides/comments.md). The tools
// call the comment routes in-process as the agent (src/server/routes/comments.ts), so the rules are exactly those of
// the HTTP API: comments are private, a person's agent credential acts as that person (edits and trashes only their
// comments), a project token needs content:write, and every document is checked with the caller's read access.
// Agents review by commenting instead of rewriting. Hidden while the module is off. A person's mentions and replies are
// in their Inbox (TES-879: list_inbox and update_inbox, src/mcp/tools/inbox.ts).
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { callApi } from '../dispatch.ts'
import { apiTool, bool, enc, objectArg, str, pagingProps, pagingQuery } from './_api.ts'

export const registerCommentTools = () => registerToolProvider((tc): Tool[] => {
  const base = (dataset?: string) => `/p/${tc.project.id}/v1/comments/${enc(dataset || tc.project.settings.defaultDataset)}`
  const dataset = str('Dataset name (default: the project default dataset)')
  const commentId = str('Comment id (cmt_…); for a thread, the id of any of its comments')
  const BODY = 'The text (up to 10000 characters; Markdown: **bold**, *italic*, `code`, code blocks, [links](https://…), lists, > quotes, [Title](doc:<type>/<id>)). Mention a person with @[Name](user:<id>) or <@user id> (stored and shown as <@user id>): only people who may read the document (list_comments with people: true lists them); anyone else is refused (422 mention_not_allowed).'
  // feat/comment-attachments: files by a pending upload id, an asset you may read, or a URL (fetched; egress).
  const ATTACH = { type: 'array', maxItems: 10, description: 'Files (at most 10, 25 MB each: images, PDF, office documents, text, CSV, ZIP): "catt_…" (an upload: POST …/comments/<dataset>/attachments), { assetId } (a media asset you may read, copied) or { url, name? } (fetched once). edit_comment: the full list after the edit (ids of the comment\'s own files to keep).',
    items: { anyOf: [{ type: 'string' }, { type: 'object', properties: { assetId: { type: 'string' } }, required: ['assetId'] }, { type: 'object', properties: { url: { type: 'string' }, name: { type: 'string' } }, required: ['url'] }] } }
  return [
    {
      name: 'list_comments', toolset: 'collaboration', untrustedOutput: true, title: 'List comments', group: 'content.read', perm: 'content:read', module: 'workspace.comments',
      annotations: { title: 'List comments', ...ANN.read },
      description: 'Comment threads, as you may see them. Comments are private notes on documents of every type except forms and types with options.comments: false (get_schema marks those [no comments]); they are never part of the content or GROQ. ' +
        'With documentId: that document\'s threads, oldest first; without: threads of every document you may read in the dataset, newest activity first (each with documentTitle). ' +
        '{ threads: [{ id, documentId, documentType, anchor: { field?, block?, text? } | null, status: open | resolved, resolved: { at, by } | null, comments: [{ id, body, mentions: [{ id, name }], author: { kind, id, name, agent }, createdAt, editedAt, can: { edit, trash, restore } }], lastActivityAt }], page, pageSize, total, pages, sort, order }. ' +
        'Mentions in body are <@user id>; body is Markdown. Each comment has attachments [{ id, name, mimeType, size, kind: image | pdf | file, url, downloadUrl, expiresAt }] (private signed URLs, valid up to an hour) and reactions [{ emoji, count, mine }]. A thread whose first comment is in the Trash keeps it as an empty placeholder (trashed set) while replies remain. ' +
        'awaiting: "me" lists only the open threads waiting for your answer (you are mentioned and have not written since, or you started the thread and someone else wrote last), oldest first, each with waiting { reason, commentId, author, excerpt, at, ageSeconds }, plus documents [{ id, type, title, studioUrl, threads }]. ' +
        'status: open (default), resolved or all. Comments in the Trash: list_deleted_documents { kind: "comments" }. page and pageSize page through them (default 20, max 200); order reverses the natural order above. ' +
        'people: true (with documentId) adds people: the project members you may mention on that document.',
      inputSchema: toolHelpers.obj({
        dataset, documentId: str('Document id (drafts. prefix optional); omit to list across the dataset'), status: str('Which threads', { enum: ['open', 'resolved', 'all'] }),
        awaiting: str('"me": only the threads waiting for your answer', { enum: ['me'] }), people: bool('Also return the people you may mention (needs documentId)'),
        ...pagingProps(['time'], 20, 200),
      }, []),
      run: async (a) => {
        const raw = await callApi(tc.app, tc.access.principal, { method: 'GET', path: base(a.dataset), query: { documentId: a.documentId, status: a.status, awaiting: a.awaiting, ...pagingQuery(a), pageSize: a.pageSize ?? 20 } }) as Record<string, unknown>
        // SIZE-5 (0.121): a comment does not repeat what its thread says (document, type, dataset, thread id).
        const slim = (c: Record<string, unknown>) => { const { threadId: _t, documentId: _d, documentType: _y, dataset: _s, ...rest } = c; return rest }
        const list = { ...raw, ...(Array.isArray(raw.threads) ? { threads: (raw.threads as { comments?: Record<string, unknown>[] }[]).map((t) => ({ ...t, ...(t.comments ? { comments: t.comments.map(slim) } : {}) })) } : {}) }
        if (!a.people || !a.documentId) return list
        const people = await callApi(tc.app, tc.access.principal, { method: 'GET', path: `${base(a.dataset)}/people`, query: { documentId: a.documentId } }) as { people: unknown[] }
        return { ...list, people: people.people }
      },
    },
    apiTool(tc, {
      name: 'add_comment', toolset: 'collaboration', title: 'Add a comment', group: 'content.write', perm: 'content:read', ann: 'write', module: 'workspace.comments',
      policyFor: (a) => ({ group: 'content.write', readOnly: a?.dryRun === true }),
      description: 'Start a comment thread on a document, or reply to one (threadId). Use comments to review: point at what to change instead of rewriting it. Text, attachments, or both. ' +
        `${BODY} anchor (new threads only) points at a part of the document: { field: "body" (a field path), block: "<_key of a Portable Text block in that field>", text: "the quoted words" }; leave it out for the whole document. ` +
        'A reply to a resolved thread reopens it. Mentioned people, and people who wrote in the thread, get a notification (and an email unless they turned it off). ' +
        'Returns { comment, thread }. dryRun: true runs every check and writes nothing. Needs a person\'s credential with content:read or a project token with content:write, and read access to the document.',
      props: { dataset, documentId: str('Document id (drafts. prefix optional)'), body: str(BODY), anchor: objectArg('{ field?, block?, text? } (new threads only)'), threadId: str('Reply to this thread: the id of any of its comments'), attachments: ATTACH, dryRun: bool('Check without writing') },
      required: [],
      call: (a) => ({ method: 'POST', path: base(a.dataset), body: { documentId: a.documentId, body: a.body, anchor: a.anchor, threadId: a.threadId, attachments: a.attachments, dryRun: a.dryRun === true } }),
    }),
    apiTool(tc, {
      name: 'edit_comment', toolset: 'collaboration', title: 'Edit a comment', group: 'content.write', perm: 'content:read', ann: 'update', module: 'workspace.comments',
      policyFor: (a) => ({ group: 'content.write', readOnly: a?.dryRun === true }),
      description: `Change the text of your own comment (403 comment_not_yours for anyone else's: nobody edits another person's comment, admins included). ${BODY} Newly mentioned people are notified. dryRun: true checks without writing.`,
      props: { dataset, id: commentId, body: str(BODY), attachments: ATTACH, dryRun: bool('Check without writing') },
      required: ['id'],
      call: (a) => ({ method: 'PATCH', path: `${base(a.dataset)}/${enc(a.id)}`, body: { body: a.body, attachments: a.attachments, dryRun: a.dryRun === true } }),
    }),
    apiTool(tc, {
      name: 'react_to_comment', toolset: 'collaboration', untrustedOutput: true, title: 'React to a comment', group: 'content.write', perm: 'content:read', ann: 'update', module: 'workspace.comments',
      description: 'Add (action add, the default) or remove (remove) your emoji reaction on a comment, e.g. "👍". People only (a person\'s agent credential; project tokens cannot react: 403 comments_people_only); each emoji once per person, at most 20 different emoji per comment; nobody is notified. Returns the comment with its reactions.',
      props: { dataset, id: commentId, emoji: str('One emoji, e.g. "👍" or "🎉"'), action: str('add (default) or remove', { enum: ['add', 'remove'] }) },
      required: ['id', 'emoji'],
      call: (a) => (a.action === 'remove'
        ? { method: 'DELETE', path: `${base(a.dataset)}/${enc(a.id)}/reactions`, query: { emoji: a.emoji } }
        : { method: 'POST', path: `${base(a.dataset)}/${enc(a.id)}/reactions`, body: { emoji: a.emoji } }),
    }),
    apiTool(tc, {
      name: 'resolve_comment', toolset: 'collaboration', untrustedOutput: true, title: 'Resolve or reopen a comment thread', group: 'content.write', perm: 'content:read', ann: 'update', module: 'workspace.comments',
      description: 'Resolve the thread of a comment when what it asks for is done (resolved: true, the default), or reopen it (resolved: false). Returns the thread. Recorded in the activity log (comment.resolved, comment.reopened).',
      props: { dataset, id: commentId, resolved: bool('true resolves (default), false reopens') },
      required: ['id'],
      call: (a) => ({ method: 'POST', path: `${base(a.dataset)}/${enc(a.id)}/resolve`, body: { resolved: a.resolved !== false } }),
    }),
    apiTool(tc, {
      name: 'delete_comment', toolset: 'collaboration', title: 'Move a comment to the Trash', group: 'content.write', perm: 'content:read', ann: 'update', module: 'workspace.comments',
      description: 'Move a comment to the Trash: your own, or anyone\'s as a project admin. It disappears from lists, counts and notifications, can be restored (list_deleted_documents and restore_deleted_document with kind "comments") and is deleted for good when the Trash empties (the revision history days).',
      props: { dataset, id: commentId },
      required: ['id'],
      call: (a) => ({ method: 'DELETE', path: `${base(a.dataset)}/${enc(a.id)}` }),
    }),
  ]
})
