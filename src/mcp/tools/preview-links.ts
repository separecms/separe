// TES-561: preview links for agents (core since TES-888): create_preview_link, list_preview_links,
// update_preview_link and revoke_preview_links. They call the management routes in-process as the agent
// (src/server/routes/preview-links.ts), so preview:share, dataset and type scopes and private types apply exactly as
// over HTTP; the project's Who can share (settings share) is checked there too. The settings are get_settings /
// update_settings { section: "previewLinks" }.
import { registerToolProvider, type Tool } from '../registry.ts'
import { apiTool, bool, enc, int, str, strs } from './_api.ts'
import { opens, opensGroups, type MediaChange } from '../../media/opens.ts' // TES-979
import type { ToolExplain } from '../registry.ts'
import type { Obj } from '../../lib/json.ts'

registerToolProvider((tc): Tool[] => {
  const base = `/v1/projects/${tc.project.id}/preview-links`
  const dataset = str('Dataset name (default: the project default dataset)')
  const label = str('For whom, shown in lists only (one line, up to 120 characters)')
  const expiresInDays = int('Valid for this many days from now (default and maximum: the project\'s)', { minimum: 1, maximum: 365 })
  const expiresAt = str('Or the exact end (ISO 8601)')
  const allowDownload = bool('Files: offer the download (default true). false does not stop a copy')
  // TES-979: private files given to anyone with a link count as "Make media public": a person decides, unless the policy lets the agent.
  const at = (a: Obj) => () => ({ project: tc.project, ds: tc.app.dataset(tc.project, typeof a.dataset === 'string' ? a.dataset : undefined), access: tc.access })
  const shares = (a: Obj): MediaChange | null => (a.files === undefined ? null : { kind: 'share', files: a.files })
  const widens = (a: Obj): MediaChange => ({ kind: 'reshare', link: String(a.id), patch: { expiresInDays: a.expiresInDays, expiresAt: a.expiresAt, allowDownload: a.allowDownload } })
  const policy = (change: (a: Obj) => MediaChange | null) => (a: Obj) => { const c = change(a); return { group: 'content.publish', readOnly: false, also: c ? opensGroups(tc.app, at(a), c) : [] } }
  const explain = (change: (a: Obj) => MediaChange | null) => (a: Obj): ToolExplain | undefined => {
    const c = change(a), n = c ? opens(tc.app, at(a), c) : 0
    return n ? { headline: `Share ${n === 1 ? '1 private file' : `${n} private files`} by link`, consequence: 'Anyone with the link can open them until it expires or is revoked. A copy somebody saved cannot be taken back.' } : undefined
  }
  const LINK = 'A link: { id, dataset, target { kind, id, type, title }, label, status (active | expiring: within 24 hours | expired | revoked | suspended: its creator lost access), createdBy, expiresAt, lastOpenedAt, openCount, files { shared, count (shown now), private }, allowDownload, downloadCount, url, urlState }. '
  return [
    apiTool(tc, {
      name: 'create_preview_link', toolset: 'content', title: 'Share a preview link', group: 'content.publish', perm: 'preview:share', ann: 'write',
      description: 'Make a link that shows someone without an account a document\'s draft, a content release or files of the media library, on a read-only page of this server. ' +
        'Whoever has it reads that until it expires or is revoked: hand it only to the person it is for, named in label. ' +
        'document: the draft, else the published version. release: its documents as they will be published. Of a referenced document only the title shows, if you read it yourself. files: this fixed list; private ones wait for a person; a deleted file leaves the page. ' +
        'Returns { link, url, shownOnce }; shownOnce: true means url cannot be shown again. An expiry past the maximum is 400 invalid_preview_link (details.maxExpiryDays).',
      props: { dataset, document: str('Document id'), release: str('Or a release id (list_releases)'), files: strs('Or 1 to 100 asset ids (list_assets)'), allowDownload, label, expiresInDays, expiresAt },
      policyFor: policy(shares), explain: explain(shares),
      call: (a) => ({ method: 'POST', path: base, body: { dataset: a.dataset, document: a.document, release: a.release, files: a.files, allowDownload: a.allowDownload, label: a.label, expiresInDays: a.expiresInDays, expiresAt: a.expiresAt } }),
    }),
    apiTool(tc, {
      name: 'list_preview_links', toolset: 'content', title: 'List preview links', group: 'content.read', perm: 'preview:share', ann: 'read',
      description: 'The preview links you may manage (you read what they show), newest first: { links, page, pageSize, total, pages, canCopy }. ' + LINK +
        'url is set when urlState is "available"; "not_stored": shown once, when made; "not_yours": only its creator copies it. id alone returns { link } with files.ids.',
      props: {
        id: str('One link by id ("plk_…"), without the filters'), dataset, document: str('Only links of this document'), release: str('Only links of this release'), file: str('Only links with this file'),
        status: strs('Only these statuses', { enum: ['active', 'expiring', 'expired', 'revoked', 'suspended'] }), q: str('Text in the label, title or creator\'s name'),
        sort: str('Sort key (default createdAt)', { enum: ['createdAt', 'expiresAt', 'lastOpenedAt', 'openCount', 'label', 'target', 'status'] }), order: str('asc or desc (default desc)', { enum: ['asc', 'desc'] }),
        page: int('Page, from 1', { minimum: 1 }), pageSize: int('Links per page (default 50)', { minimum: 1, maximum: 200 }),
      },
      call: (a) => (a.id ? { method: 'GET', path: `${base}/${enc(a.id)}` }
        : { method: 'GET', path: base, query: { dataset: a.dataset, document: a.document, release: a.release, file: a.file, status: Array.isArray(a.status) && a.status.length ? a.status.join(',') : undefined, q: a.q, sort: a.sort, order: a.order, page: a.page, pageSize: a.pageSize } }),
    }),
    apiTool(tc, {
      name: 'update_preview_link', toolset: 'content', title: 'Change a preview link', group: 'content.publish', perm: 'preview:share', ann: 'update',
      description: 'Change a link\'s label, expiry (also of an expired one, within the maximum from now) or allowDownload. The URL stays. A revoked link cannot be changed (409 preview_link_revoked). Returns { link }.',
      props: { id: str('Link id (list_preview_links)'), label, expiresInDays, expiresAt, allowDownload },
      policyFor: policy(widens), explain: explain(widens),
      required: ['id'],
      call: (a) => ({ method: 'PATCH', path: `${base}/${enc(a.id)}`, body: { label: a.label, expiresInDays: a.expiresInDays, expiresAt: a.expiresAt, allowDownload: a.allowDownload } }),
    }),
    apiTool(tc, {
      name: 'revoke_preview_links', toolset: 'content', title: 'Revoke preview links', group: 'content.write', perm: 'preview:share', ann: 'destructive',
      covers: ['DELETE /v1/projects/:pid/preview-links/:id'],
      description: 'Turn preview links off at once and for good. Up to 200 ids you may manage, else nothing changes (404 preview_link_not_found). Returns { revoked, links }. Deleting a document, a release or every file of a link revokes it.',
      props: { ids: strs('Link ids (list_preview_links)') },
      required: ['ids'],
      call: (a) => ({ method: 'POST', path: `${base}/revoke`, body: { ids: a.ids } }),
    }),
  ]
})
