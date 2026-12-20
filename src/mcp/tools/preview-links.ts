// TES-561: preview links for agents (core since TES-888): create_preview_link, list_preview_links,
// update_preview_link and revoke_preview_links. They call the management routes in-process as the agent
// (src/server/routes/preview-links.ts), so preview:share, dataset and type scopes and private types apply exactly as
// over HTTP; the project's Who can share (settings share) is checked there too. The settings are get_settings /
// update_settings { section: "previewLinks" }.
import { registerToolProvider, type Tool } from '../registry.ts'
import { apiTool, enc, int, str, strs } from './_api.ts'

registerToolProvider((tc): Tool[] => {
  const base = `/v1/projects/${tc.project.id}/preview-links`
  const dataset = str('Dataset name (default: the project default dataset)')
  const label = str('For whom, shown in the lists of links only (one line, up to 120 characters)')
  const expiresInDays = int('Valid for this many days from now (default: the project\'s default; at most its maximum)', { minimum: 1, maximum: 365 })
  const expiresAt = str('Or the exact end, an ISO 8601 time such as 2027-01-31T17:00:00Z')
  const LINK = 'A link: { id, dataset, target { kind, id, type, title }, label, status (active | expiring: ends within 24 hours | expired | revoked | suspended: its creator lost access), createdBy, expiresAt, lastOpenedAt, openCount, url, urlState }. '
  return [
    apiTool(tc, {
      name: 'create_preview_link', toolset: 'content', title: 'Share a preview link', group: 'content.publish', perm: 'preview:share', ann: 'write',
      description: 'Make a link that shows a document\'s draft, or a content release, to someone without an account: a read-only page on this server, no website needed. ' +
        'Whoever has the link reads that one thing until it expires or is revoked: hand it only to the person it is for, and name them in label. ' +
        'document: the current draft, else the published version. release: its documents as they will be once published, each openable. Of a referenced document the page shows only the title, and only what you read yourself. ' +
        'Returns { link, url, shownOnce }. shownOnce: true means the server cannot show url again (keep it now). An expiry past the project\'s maximum is 400 invalid_preview_link (details.maxExpiryDays). ' +
        'The project decides who may share (get_settings { section: "previewLinks" }, share: nobody | editors | admins): 403 preview_sharing_not_allowed when you may not; tell the person, a project admin changes it.',
      props: { dataset, document: str('Id of the document to share (with or without "drafts.")'), release: str('Or the id of the release to share (list_releases)'), label, expiresInDays, expiresAt },
      call: (a) => ({ method: 'POST', path: base, body: { dataset: a.dataset, document: a.document, release: a.release, label: a.label, expiresInDays: a.expiresInDays, expiresAt: a.expiresAt } }),
    }),
    apiTool(tc, {
      name: 'list_preview_links', toolset: 'content', title: 'List preview links', group: 'content.read', perm: 'preview:share', ann: 'read',
      description: 'The preview links you may manage (those whose document you read), newest first: { links, page, pageSize, total, pages, canCopy }. ' + LINK +
        'url is set when urlState is "available" (your own links, or you read every type; the server stores links: canCopy). "not_stored": shown once, when it was made. "not_yours": only its creator copies it. id alone returns { link }.',
      props: {
        id: str('One link by id ("plk_…"); the other filters are ignored'), dataset, document: str('Only links of this document'), release: str('Only links of this release'),
        status: strs('Only these statuses', { enum: ['active', 'expiring', 'expired', 'revoked', 'suspended'] }), q: str('Text in the label, the target\'s title or the creator\'s name'),
        sort: str('Sort key (default createdAt)', { enum: ['createdAt', 'expiresAt', 'lastOpenedAt', 'openCount', 'label', 'target', 'status'] }), order: str('asc or desc (default desc)', { enum: ['asc', 'desc'] }),
        page: int('Page, from 1', { minimum: 1 }), pageSize: int('Links per page (default 50)', { minimum: 1, maximum: 200 }),
      },
      call: (a) => (a.id ? { method: 'GET', path: `${base}/${enc(a.id)}` }
        : { method: 'GET', path: base, query: { dataset: a.dataset, document: a.document, release: a.release, status: Array.isArray(a.status) && a.status.length ? a.status.join(',') : undefined, q: a.q, sort: a.sort, order: a.order, page: a.page, pageSize: a.pageSize } }),
    }),
    apiTool(tc, {
      name: 'update_preview_link', toolset: 'content', title: 'Change a preview link', group: 'content.publish', perm: 'preview:share', ann: 'update',
      description: 'Change a link\'s label or expiry: extend, shorten, or give an expired link a new end (within the project\'s maximum, counted from now). The URL stays the same. A revoked link cannot be changed (409 preview_link_revoked). Returns { link }.',
      props: { id: str('The link\'s id ("plk_…", from list_preview_links)'), label, expiresInDays, expiresAt },
      required: ['id'],
      call: (a) => ({ method: 'PATCH', path: `${base}/${enc(a.id)}`, body: { label: a.label, expiresInDays: a.expiresInDays, expiresAt: a.expiresAt } }),
    }),
    apiTool(tc, {
      name: 'revoke_preview_links', toolset: 'content', title: 'Revoke preview links', group: 'content.write', perm: 'preview:share', ann: 'destructive',
      description: 'Turn preview links off at once and for good (the page then says the preview is no longer available). Up to 200 ids; every id must be a link you may manage, else nothing changes (404 preview_link_not_found). Returns { revoked, links }. Deleting a document or a release revokes its links by itself.',
      props: { ids: strs('Ids of the links to revoke ("plk_…", from list_preview_links)') },
      required: ['ids'],
      call: (a) => ({ method: 'POST', path: `${base}/revoke`, body: { ids: a.ids } }),
    }),
  ]
})
