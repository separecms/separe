// MCP tools for the Structure (WS-J; the Studio's content navigation): read it, resolve a path, replace or reset it
// (TES-517: update_structure { reset, repair } is the one reset; reset_structure is gone).
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { structureService } from '../../structure/service.ts'
import { badRequest } from '../../lib/errors.ts'

registerToolProvider(({ app, project }): Tool[] => {
  const svc = structureService(app)
  const { obj, dataset, dryRun } = toolHelpers
  return [
    {
      name: 'get_structure', toolset: 'schema', group: 'structure', title: 'Get Structure', annotations: ANN.read,
      description: 'The Studio Structure (the editor navigation, like Sanity\'s Structure Builder): a JSON tree of items ' +
        '(group, type, list, document, dynamic, divider, link, tool, documentTypes). source "default" means it is generated from the schema. ' +
        'Pass `path` (e.g. "leads/contact", or "" for the root pane) to resolve it into panes with dynamic items and badge counts as an editor sees them; ' +
        'each row then carries `source`, the JSON path of the item that produced it (e.g. items[2].children[0]). ' +
        '`coverage` lists the document types the Structure reaches ({ type, paths }) and the ones editors cannot open from Content ({ type, singleton, form }; form submissions are read in Submissions). ' +
        '`problems` (when present) lists stored items that point at document types the schema lacks ({ path, message, code: "unknown_type", type, hint }); the Studio skips them.',
      inputSchema: obj({ path: { type: 'string', description: 'Optional desk path to resolve, segments separated by "/"' }, dataset }),
      run: (a, ctx) => {
        const st = svc.state(project.id, ctx.access)
        // TES-343: `problems` lists stored items that point at missing document types (the Studio skips them).
        if (typeof a.path !== 'string') {
          const problems = svc.problems(project.id)
          return { source: st.source, version: st.version, updatedAt: st.updatedAt, updatedBy: st.updatedByLabel, updatedVia: st.updatedVia,
            structure: st.structure, coverage: svc.coverage(project.id, st.structure), ...(problems.length ? { problems } : {}) }
        }
        return svc.resolve(ctx, a.path.split('/').filter(Boolean), { inspect: true })
      },
    },
    {
      name: 'update_structure', toolset: 'schema', group: 'structure', title: 'Update Structure', perm: 'admin', annotations: ANN.destructive,
      covers: ['PUT /v1/projects/:pid/structure', 'DELETE /v1/projects/:pid/structure'],
      description: 'Replace the Structure on a project whose schema is edited live (get_schema shows the owner). While the schema is managed in code this answers 409 schema_managed_in_code: ' +
        'write defineStructure(...) as `structure` in separe.config.ts and run `separe schema deploy`. Items: { kind: "group", id, title, icon?, children[] } · { kind: "type", type, filter?, params?, ordering?, initialValues? } · ' +
        '{ kind: "list", id, title, types?, filter, params? } · { kind: "document", type, documentId? } · ' +
        '{ kind: "dynamic", id, title?, source: { distinct: { type, field, titleField? } } | { query } | { taxonomy } | { sites: true }, child: <template using $value/$title> } · ' +
        '{ kind: "divider" } · { kind: "link", title, url } · { kind: "tool", plugin, tool }. Optional on items: badge ("count" or { query, tone }), roles, hiddenFor, sites. ' +
        'Filters are GROQ-lite conditions (e.g. status == "new"). Errors come back with exact paths such as items[3].children[0].filter. reset: true goes back to the default generated from the schema (earlier versions stay in the history; needs confirm: true, dryRun first); ' +
        'with repair: true it also resets a code-owned Structure that points at missing document types (get_structure shows `problems`): the next `separe schema deploy` sets it from code again.',
      confirmFor: (a) => a.reset === true,
      inputSchema: obj({
        structure: { type: 'object', description: '{ title?, items: [...] }' },
        reset: { type: 'boolean', description: 'Discard the custom structure and use the default generated from the schema' },
        repair: { type: 'boolean', description: 'With reset: also reset a code-owned Structure that has problems (stale document types)' },
        ifVersion: { type: 'number', description: 'Fail with structure_conflict if the stored version differs' },
        dryRun,
      }),
      run: (a, ctx) => {
        const opts = { author: ctx.access.author, actor: ctx.access, dryRun: !!a.dryRun, ifVersion: a.ifVersion }
        if (a.reset) return svc.reset(project.id, { ...opts, repair: a.repair === true })
        if (!a.structure) throw badRequest('Pass structure: { items: [...] } or reset: true', undefined, 'get_structure returns the current structure to edit; { "structure": { "items": [{ "kind": "type", "type": "post" }] }, "dryRun": true }')
        return svc.save(project.id, a.structure, opts)
      },
    },
  ]
})
