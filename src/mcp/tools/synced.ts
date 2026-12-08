// TES-482 (N4): synced blocks for agents. An original is an ordinary document (create_document of a type a synced
// block member names in `to`; list_synced_block_usages names those types and their body field), add_synced_block puts
// a synced block into a page's rich text, list_synced_block_usages lists the originals with how many pages show them,
// or the pages that show one; (0.93) unsync_block turns a synced
// block into a copy of the original's blocks, the page's own from then on. Writes go through ContentService
// (drafts, validation with the cycle check, history); reads use the caller's view, so private originals and pages the
// caller may not read never show.
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import type { Ctx } from '../../content/service.ts'
import type { FieldDef, TypeDef } from '../../schema/types.ts'
import type { SchemaIndex } from '../../schema/builtins.ts'
import { syncedBodyField } from '../../schema/fields/types/synced-block.ts'
import { unsyncedBlocks } from '../../schema/fields/shared/synced.ts'
import { documentTitle } from '../../schema/title.ts'
import { SepareError, documentNotFound } from '../../lib/errors.ts'
import { newKey } from '../../lib/ids.ts'
import { can } from '../../auth/permissions.ts'

const { obj, dataset, dryRun } = toolHelpers
const baseOf = (id: string) => id.replace(/^drafts\./, '')
const SYNCED_HINT = 'Add a synced block member to a rich-text field: of: [{ "type": "block" }, { "type": "syncedBlock", "to": [{ "type": "<type with a body>" }] }] (upsert_type)'

/** The types originals may have: every `to` of a syncedBlock member anywhere in the schema's document types. */
function syncedSourceTypes(schema: SchemaIndex): string[] {
  const out = new Set<string>()
  const walk = (fields: unknown, depth: number) => {
    if (!Array.isArray(fields) || depth > 8) return
    for (const f of fields as FieldDef[]) {
      for (const m of f.of ?? []) {
        if (m.type === 'syncedBlock') for (const t of m.to ?? []) out.add(t.type)
        walk((m as { fields?: unknown }).fields, depth + 1)
      }
      walk(f.fields, depth + 1)
    }
  }
  for (const t of schema.documentTypes()) walk(t.fields, 0)
  return [...out]
}

/** The rich-text field of a page type that takes synced blocks of this original's type (or any, without one). */
function syncedField(type: TypeDef, originalType?: string): string | undefined {
  const f = type.fields.find((x) => (x.of ?? []).some((m) => m.type === 'syncedBlock' && (!originalType || (m.to ?? []).some((t) => t.type === originalType))))
  return f?.name
}

registerToolProvider(({ app, project }): Tool[] => {
  const schema = () => app.schemas.get(project.id)
  const readable = (ctx: Ctx, id: string) => {
    const view = app.content.viewFor(ctx, 'drafts')
    return view.byId(baseOf(id)) ?? view.byId(`drafts.${baseOf(id)}`)
  }
  return [
    {
      name: 'add_synced_block', toolset: 'pages', perm: 'content:write', group: 'content.write', title: 'Add a synced block to a page',
      annotations: { title: 'Add a synced block to a page', ...ANN.write },
      description: 'Put a synced block into a page\'s rich text: { _type: "syncedBlock", _ref: <original> } at the end of the field, or after / before a block (its _key, from get_document). ' +
        'The page shows the original\'s current body; nothing of it is copied. Writes the page\'s draft. field defaults to the page type\'s rich-text field that takes synced blocks of the original\'s type. ' +
        'A synced block may not show the page it is in, directly or through other synced blocks (synced_block_cycle). dryRun checks.',
      inputSchema: obj({
        pageId: { type: 'string', description: 'The page (document) id' }, original: { type: 'string', description: 'The original\'s id (list_synced_block_usages)' },
        field: { type: 'string', description: 'The rich-text field (default: the one that takes synced blocks)' },
        after: { type: 'string', description: '_key of the block to insert after' }, before: { type: 'string', description: '_key of the block to insert before' }, dryRun, dataset,
      }, ['pageId', 'original']),
      run: (a, ctx) => {
        const page = readable(ctx, a.pageId)
        if (!page) throw documentNotFound(baseOf(a.pageId))
        const original = readable(ctx, a.original)
        if (!original) throw documentNotFound(baseOf(a.original))
        const type = schema().get(page._type) as TypeDef
        const field = a.field ?? syncedField(type, original._type)
        if (!field || !type.fields.find((f) => f.name === field)?.of?.some((m) => m.type === 'syncedBlock')) {
          throw new SepareError(400, 'bad_request', `${a.field ? `Field "${a.field}"` : `No rich-text field of "${type.name}"`} takes synced blocks${a.field ? '' : ` of a "${original._type}"`}`, { hint: SYNCED_HINT })
        }
        if (a.after && a.before) throw new SepareError(400, 'bad_request', 'Pass after or before, not both')
        const key = newKey()
        const item = { _type: 'syncedBlock', _key: key, _ref: baseOf(a.original), _weak: true }
        const at = a.after ? { after: `${field}[_key=="${a.after}"]` } : a.before ? { before: `${field}[_key=="${a.before}"]` } : { after: `${field}[-1]` }
        const current = Array.isArray(page[field]) ? page[field] as unknown[] : []
        const patch = current.length || a.after || a.before ? { insert: { ...at, items: [item] } } : { set: { [field]: [item] } }
        const r = app.content.actions(ctx, [{ actionType: 'edit', id: baseOf(a.pageId), patch } as any], { dryRun: a.dryRun === true, strict: true }) // strict: a cycle is refused
        return { page: baseOf(a.pageId), field, key, original: baseOf(a.original), dryRun: a.dryRun === true, transactionId: r.transactionId, results: r.results }
      },
    },
    {
      name: 'unsync_block', toolset: 'pages', perm: 'content:write', group: 'content.write', title: 'Unsync a synced block',
      annotations: { title: 'Unsync a synced block', ...ANN.write },
      description: 'Unsync a synced block in a page, like Notion\'s Unsync: the block is replaced by a copy of the original\'s blocks as you read them now (its draft if it has one). ' +
        'The copy is the page\'s own from then on: later edits of the original no longer show in this page, and the original and the other pages that show it do not change. ' +
        'key is the synced block\'s _key (get_document; its text form lists them under `synced`); field defaults to the rich-text field that holds it. Writes the page\'s draft (history keeps the step). ' +
        'People the copied text mentions are notified as for any edit that adds a mention. dryRun shows the blocks without writing.',
      inputSchema: obj({
        pageId: { type: 'string', description: 'The page (document) id' }, key: { type: 'string', description: 'The synced block\'s _key' },
        field: { type: 'string', description: 'The rich-text field that holds it (default: found by key)' }, dryRun, dataset,
      }, ['pageId', 'key']),
      run: (a, ctx) => {
        const page = readable(ctx, a.pageId)
        if (!page) throw documentNotFound(baseOf(a.pageId))
        const type = schema().get(page._type) as TypeDef
        const fields = a.field ? [a.field] : type.fields.filter((f) => (f.of ?? []).some((m) => m.type === 'syncedBlock')).map((f) => f.name)
        const field = fields.find((name) => Array.isArray(page[name]) && (page[name] as { _type?: unknown; _key?: unknown }[]).some((b) => b?._type === 'syncedBlock' && b._key === a.key))
        if (!field) {
          const keys = fields.flatMap((name) => (Array.isArray(page[name]) ? (page[name] as { _type?: unknown; _key?: unknown }[]) : []).filter((b) => b?._type === 'syncedBlock').map((b) => `${name}: ${String(b._key)}`))
          throw new SepareError(404, 'not_found', `No synced block with _key "${String(a.key).slice(0, 64)}" in ${baseOf(a.pageId)}${a.field ? `.${a.field}` : ''}`, { hint: keys.length ? `Synced blocks of this page: ${keys.slice(0, 20).join(', ')}` : 'This page has no synced block; get_document { format: "text" } lists them under synced' })
        }
        const item = (page[field] as { _type?: unknown; _key?: unknown; _ref?: unknown }[]).find((b) => b?._type === 'syncedBlock' && b._key === a.key)!
        const ref = typeof item._ref === 'string' ? baseOf(item._ref) : ''
        const original = ref ? readable(ctx, ref) : undefined
        if (!original) {
          throw new SepareError(404, 'not_found', ref ? `The original ${ref} of this synced block was deleted, or you may not read it` : 'This synced block has no original yet', {
            details: { page: baseOf(a.pageId), key: a.key, original: ref || null }, hint: 'There is nothing to copy. Remove the block with edit_document { "unset": ["<field>[_key==\\"<key>\\"]"] }, or point it at another original' })
        }
        const body = syncedBodyField(schema().get(original._type) as never)
        const items = unsyncedBlocks(body ? original[body] : [], newKey)
        const r = app.content.actions(ctx, [{ actionType: 'edit', id: baseOf(a.pageId), patch: { insert: { replace: `${field}[_key=="${a.key}"]`, items } } } as any], { dryRun: a.dryRun === true, strict: true })
        return { page: baseOf(a.pageId), field, key: a.key, original: ref, copied: items.length, keys: items.map((b) => b._key), dryRun: a.dryRun === true, transactionId: r.transactionId, results: r.results,
          ...(a.dryRun ? { blocks: items } : {}) }
      },
    },
    {
      name: 'list_synced_block_usages', toolset: 'pages', perm: 'content:read', group: 'content.read', title: 'List synced blocks and where they are used',
      annotations: { title: 'List synced blocks and where they are used', ...ANN.read },
      description: 'With id: the pages that show that original as a synced block (id, title, type, the block\'s _key, status), newest change first; total counts them all. ' +
        'Without id: the originals of this dataset with usedIn, how many pages show each, and types: [{ type, field }], the types an original may have and their rich-text body (a new original is create_document of one of them, the body as Markdown). Only documents you may read are listed and counted. ' +
        'Check the usages before you change or delete an original: the change shows in every page.',
      inputSchema: obj({ id: { type: 'string', description: 'An original\'s id (leave out to list the originals)' }, limit: { type: 'integer', minimum: 1, maximum: 200, description: 'At most this many (default 50)' }, cursor: { type: 'string', description: 'The next value of the previous answer (with id)' }, dataset }),
      run: (a, ctx) => {
        if (a.id) {
          const r = app.content.backlinks(ctx, a.id, { kind: 'synced', limit: a.limit, cursor: a.cursor })
          return { id: r.id, total: r.total, next: r.next, pages: r.backlinks.map((b) => ({ id: b.id, title: b.title, type: b.type, status: b.status, blocks: b.via.map((v) => v.block).filter(Boolean) })) }
        }
        const sources = new Set(syncedSourceTypes(schema()))
        const view = app.content.viewFor(ctx, 'drafts')
        const locale = project.settings.i18n.defaultLanguage
        const limit = Math.min(Number(a.limit ?? 50) || 50, 200)
        const seen = new Set<string>()
        const originals: { id: string; type: string; title: string; usedIn: number }[] = []
        for (const t of sources) {
          for (const d of view.byType(t)) {
            const id = baseOf(d._id)
            if (seen.has(id) || originals.length >= limit) continue
            seen.add(id)
            originals.push({ id, type: t, title: documentTitle(schema().get(t), d, locale) || id, usedIn: app.content.backlinks(ctx, id, { kind: 'synced', limit: 1 }).total })
          }
        }
        const types = [...sources].map((t) => ({ type: t, field: syncedBodyField(schema().get(t) as never) ?? null }))
        return { types, originals, ...(can(ctx.access, 'content:write', ctx.ds.name) ? { hint: types.length
          ? `A new original is a document: create_document { "type": "${types[0].type}", "attributes": { "title": "…", "${types[0].field ?? 'body'}": "<Markdown>" } }; add_synced_block puts one into a page`
          : SYNCED_HINT } : {}) }
      },
    },
  ]
})
