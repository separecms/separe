// 0.54 (N, TES-448): saved views for agents: list_views, upsert_view (dry run), delete_view (destructive), with `kind`
// (TES-517: database views of a document type, saved filters of the activity log and analytics; TES-779: pins),
// query_view and, TES-489, export_csv. The database header of a type (cover, description) is its route, through call_api. They call the management routes in-process as the agent
// (src/server/routes/saved-views.ts and views.ts), so the dataset scope, type scopes and private-type rules apply exactly as over HTTP.
import { registerToolProvider, type Tool } from '../registry.ts'
import { apiTool, bool, enc, int, objectArg, str, strs } from './_api.ts'
import { parseCsv } from '../../lib/csv.ts'

registerToolProvider((tc): Tool[] => {
  const dsOf = (a: { dataset?: string }) => a.dataset || tc.project.settings.defaultDataset
  /** The rows and the export of a documents view. */
  const rowsPath = (a: { dataset?: string }, rest = '') => `/v1/projects/${tc.project.id}/datasets/${enc(dsOf(a))}/views${rest}`
  // TES-517 (B8): one tool trio for every kind of saved view (/v1/views/:kind, src/server/routes/saved-views.ts).
  const KINDS = ['documents', 'activity', 'analytics', 'pin'] // TES-779: pin, your pins of the Studio's sidebar
  const kindOf = (a: { kind?: unknown }) => (a.kind === undefined || a.kind === null || a.kind === '' ? 'documents' : String(a.kind))
  const path = (a: { kind?: unknown }, rest = '') => `/v1/views/${enc(kindOf(a))}${rest}`
  const place = (a: { kind?: unknown; dataset?: string }) => ({ scope: `project:${tc.project.id}`, dataset: kindOf(a) === 'documents' ? dsOf(a) : undefined })
  const viewKind = str('documents (default): table, board, list, gallery, calendar, timeline, map, chart and record views of a document type; activity or analytics: your saved filters of that log; pin: your pins of the Studio sidebar in this project (at most 7)', { enum: KINDS })
  // TES-779: a pin's target (src/views/pins.ts).
  const PIN = 'pin: what to pin, one of doc:<type>/<id>, view:<type>/<view id>, place:<structure path> (the part after content/ in a Studio URL) or tool:<tool id> (dashboard, content, media, releases, tasks, …; a plugin tool: tool:<plugin>/<tool>)'
  // TES-522: every layout of a documents view (src/views/types.ts VIEW_LAYOUTS).
  const LAYOUTS = ['table', 'board', 'list', 'gallery', 'calendar', 'timeline', 'map', 'chart', 'record']
  const dataset = str('Dataset name (default: the project default dataset)')
  // 0.121 (SIZE-2): the manual of fields, filters and layouts is in the docs; descriptions point there.
  const MANUAL = 'Manual (layouts, filter ops, "@me", "@today-7d", "@page", periods): read_docs { "path": "guides/notion-style-pages/database-views.md" }.'
  // TES-522: a linked view's own filters and sort (the databaseView block's), for query_view and export_csv.
  const linkedArg = { type: 'object', description: 'A linked view\'s own { filter? (added to the view\'s), sort? (replaces it), filterMode?: "and" | "replace" }',
    properties: { filter: { type: 'array', items: { type: 'object' } }, sort: { type: 'array', items: { type: 'object', properties: { field: { type: 'string' }, dir: { type: 'string', enum: ['asc', 'desc'] } }, required: ['field'] } }, filterMode: { type: 'string', enum: ['and', 'replace'] } } }
  const pageArg = str('The page a linked view sits in ("@page" in its filters)')
  const blockArg = str('With pageId: the _key of its databaseView block (its own filters and sort apply)')
  // 0.121 (SIZE-2): not in the core list, callable by name; TES-713: in the toolset "pages".
  return ([
    apiTool(tc, {
      name: 'list_views', toolset: 'pages', title: 'List saved views', group: 'content.read', perm: 'content:read', ann: 'read',
      description: 'Saved views of this project, by kind. documents (default): the views of a document type in tab order (shared first, then yours with personal: true): { id, type, name, kind (the layout), columns, sort, filter, groupBy?, cover?, cardSize?, date?, endDate?, geo?, chart?, template?, position }. ' +
        'A type without shared views returns its default views ("default.<type>.table", and "default.<type>.board" when it has a groupable property). With type the answer has header { cover?, description? } (change it with call_api PATCH /v1/projects/<project>/datasets/<dataset>/types/<type>/header). ' +
        'activity and analytics: your saved filters of that log: { id, name, query } (list_activity savedFilter applies one). ' +
        'pin: your pins of the Studio sidebar in this project, in their order: { id, target, kind, label, position, available } (available: false when the target is gone or you can no longer read it), and limit (7). ' + MANUAL,
      props: { kind: viewKind, dataset, type: str('documents: the document type, e.g. "note"') },
      call: (a) => ({ method: 'GET', path: path(a), query: { ...place(a), type: a.type } }),
    }),
    apiTool(tc, {
      name: 'upsert_view', toolset: 'pages', title: 'Create or replace a saved view', group: 'content.write', perm: 'content:read', ann: 'update',
      description: 'Create or replace a saved view, by kind. documents (default): a view of a document type under id, shared (needs content:write on the type) or personal: true (only you; content:read). ' +
        'layout: table (default), board (groupBy), list, gallery (cover, cardSize), calendar (date), timeline (date, endDate), map (geo), chart (chart { by, sum?, type? }) or record (a form of its columns). ' +
        'columns, sort [{ field, dir }] and filter [{ field, op, value } | { any: [...] }] (all must hold) name schema field paths or built-ins (_updatedAt, _createdAt, _id, status). ' +
        'activity and analytics: your saved filter of that log (query: the list route\'s parameters). ' +
        'pin: pin a target to your Studio sidebar in this project (target, label?, position?; dataset for a document in another dataset); pinning it again returns the same pin; an id changes its label or position. At most 7: pin_limit (409) says to unpin one first; pin_target_invalid (422) names the target forms. ' +
        'Errors: view_invalid with details.path. dryRun: true first. ' + MANUAL,
      props: {
        kind: viewKind, dataset, id: str('View id (documents: required), e.g. "by-status"; pin: the pin\'s id or target, to change it'), name: str('The label (documents, activity, analytics: required)'),
        target: str(PIN), label: str('pin: the name shown in the sidebar (default: the document\'s title or the target)'),
        type: str('documents: the document type'), layout: str('documents: the layout (default table)', { enum: LAYOUTS }), columns: strs('documents: fields shown'),
        date: str('calendar, timeline: the date field'), endDate: str('timeline: the end date field'), geo: str('map: the geopoint field'),
        chart: { type: 'object', description: 'chart layout', properties: { by: { type: 'string' }, sum: { type: 'string' }, type: { type: 'string', enum: ['bar', 'line'] } }, required: ['by'] },
        sort: { type: 'array', items: { type: 'object', properties: { field: { type: 'string' }, dir: { type: 'string', enum: ['asc', 'desc'] } }, required: ['field'] } },
        filter: { description: "e.g. [{ field: 'status', op: '!=', value: 'done' }]" },
        personal: bool('documents: only you see it'), groupBy: str('board: the column field'), groupOrder: { type: 'array', description: 'board: column order, by group value (null: "No value")', items: { type: ['string', 'boolean', 'null'] } }, cover: str('gallery: an image field or "none"'),
        template: str('documents: the template of its New'), cardSize: str('gallery: card size', { enum: ['small', 'medium', 'large'] }), nested: bool('table of a tree type: rows as the page tree'), position: int('documents: tab position; pin: the place in the sidebar (0 first)', { minimum: 0 }),
        query: { type: 'object', description: 'activity and analytics: e.g. { "via": "mcp", "range": "7d" }' },
        dryRun: bool('Check without saving'),
      },
      call: (a) => {
        const kind = kindOf(a)
        if (kind === 'pin') {
          const query = { ...place(a), dryRun: a.dryRun === true ? 'true' : undefined }
          const body = { target: a.target, label: a.label ?? a.name, position: a.position, dataset: a.dataset }
          return a.id ? { method: 'PUT', path: path(a, `/${enc(String(a.id))}`), query, body } : { method: 'POST', path: path(a), query, body }
        }
        const body = kind === 'documents' ? { type: a.type, name: a.name, kind: a.layout, columns: a.columns, sort: a.sort, filter: a.filter, groupBy: a.groupBy, groupOrder: a.groupOrder, nested: a.nested, cover: a.cover, cardSize: a.cardSize,
          date: a.date, endDate: a.endDate, geo: a.geo, chart: a.chart, template: a.template, position: a.position, personal: a.personal }
          : { name: a.name, query: a.query }
        const query = { ...place(a), dryRun: a.dryRun === true ? 'true' : undefined }
        return a.id ? { method: 'PUT', path: path(a, `/${enc(String(a.id))}`), query, body } : { method: 'POST', path: path(a), query, body }
      },
    }),
    apiTool(tc, {
      name: 'delete_view', toolset: 'pages', title: 'Delete a saved view', group: 'content.write', perm: 'content:read', ann: 'destructive', confirm: true, // TES-453: like every deleting tool
      description: 'Delete a saved view by kind and id. documents (default): documents are not touched; other people lose a shared view. Shared views need content:write; your personal views only content:read. Default views cannot be deleted. ' +
        'activity and analytics: one of your saved filters (list_views with that kind). pin: unpin (id: the pin\'s id or its target; the target itself is not touched). Call with dryRun: true first to see which view it is, then with confirm: true.',
      props: { kind: viewKind, dataset, id: str('View id (pin: the pin\'s id or target)'), dryRun: bool('Return the view without deleting it') },
      required: ['id'],
      call: (a) => ({ method: 'DELETE', path: path(a, `/${enc(String(a.id))}`), query: { ...place(a), dryRun: a.dryRun ? 'true' : undefined } }),
    }),
    apiTool(tc, {
      name: 'query_view', toolset: 'pages', title: 'Read the rows of a view', group: 'content.read', perm: 'content:read', ann: 'read',
      description: 'The rows of a saved or default view, as you may read them: { rows: [{ _id, title, subtitle?, media?, values: { <column>: value }, group?, status }], next, total, people?, groq }. Values are as stored; people labels user ids by name (never an email). ' +
        'cursor pages (pass next). where adds a GROQ-lite filter (params for its parameters); view runs an unsaved definition (upsert_view\'s keys). Boards: group picks one column. ' +
        'Nested views: rows in tree order; expand ("all" or page ids) and collapse. Calendar and timeline: range { from, to, tz? }; maps and timelines answer missing; charts answer chart { buckets, total }. ' +
        'A linked view: pageId (for "@page") and block, or linked. Edit rows with edit_document. ' + MANUAL,
      props: {
        dataset, id: str('View id (list_views), e.g. "default.note.table"'), pageId: pageArg, block: blockArg, linked: linkedArg, cursor: str('next of the previous page'), limit: int('Rows per page (default 50, max 200; calendar, timeline, map up to 1000)', { minimum: 1, maximum: 1000 }),
        range: { type: 'object', description: 'Calendar and timeline: { from, to, tz? } (days)', properties: { from: { type: 'string' }, to: { type: 'string' }, tz: { type: 'string' } }, required: ['from', 'to'] },
        perspective: str('drafts (default) or published', { enum: ['drafts', 'published'] }), group: { description: 'Board: one column value (null = no value)' },
        lang: str('Locale of localized fields (default: the project default)'), view: objectArg('An unsaved view definition'),
        where: str('Extra GROQ-lite filter, e.g. "title match $q"'), params: objectArg('Parameters of where'),
        expand: { description: 'Nested views: page ids, or "all"', anyOf: [{ type: 'string', enum: ['all'] }, { type: 'array', items: { type: 'string' } }] },
        collapse: strs('Nested views: page ids kept closed'),
      },
      required: ['id'],
      call: (a) => ({ method: 'POST', path: rowsPath(a, `/${enc(String(a.id))}/rows`), body: { cursor: a.cursor, limit: a.limit, perspective: a.perspective, lang: a.lang, view: a.view, expand: a.expand, collapse: a.collapse, where: a.where, params: a.params, range: a.range, page: a.pageId, block: a.block, linked: a.linked, ...('group' in a ? { group: a.group } : {}) } }),
    }),
    // TES-489: CSV export of a view or a whole type.
    apiTool(tc, {
      name: 'export_csv', toolset: 'pages', title: 'Export a view or a type as CSV', group: 'content.read', perm: 'content:read', ann: 'read',
      description: 'The rows of a view as CSV text, exactly as the view shows them (its filters, sort and columns; up to 50,000 rows), with the access you have: types, private types and private documents you cannot read are never in it. ' +
        'Columns: _id, the title, then the view\'s columns (header = field names, so upsert_documents { csv } reads it back). Values: references and people as ids, lists joined with "; ", localized fields in lang, objects as JSON. ' +
        'A whole type: id "default.<type>.table" with allFields: true (every top-level field). view runs an unsaved definition (as query_view); pageId, block and linked export a linked view as its page shows it (as query_view). Returns { csv, rows, truncated }; for files larger than about 1 MB, page query_view instead.',
      props: {
        dataset, id: str('View id (list_views), or "default.<type>.table" for a type'), allFields: bool('Export every top-level field of the type instead of the view\'s columns'),
        perspective: str('drafts (default) or published', { enum: ['drafts', 'published'] }), lang: str('Locale of localized fields (default: the project default)'),
        view: objectArg('An unsaved view definition { name, kind, columns, sort, filter } to export instead'),
        pageId: pageArg, block: blockArg, linked: linkedArg,
      },
      required: ['id'],
      call: (a) => ({ method: 'POST', path: rowsPath(a, `/${enc(String(a.id))}/export`), body: { view: a.view, lang: a.lang, perspective: a.perspective, allFields: a.allFields === true, page: a.pageId, block: a.block, linked: a.linked } }),
      out: (r: string) => {
        const text = String(r).replace(/^﻿/, '')
        const rows = Math.max(0, parseCsv(text).length - 1)
        return text.length > 1_000_000 ? { rows, truncated: true, csv: text.slice(0, 1_000_000), note: 'Cut at 1 MB: page query_view for the rest' } : { rows, truncated: false, csv: text }
      },
    }),
  ] as Tool[])
})
