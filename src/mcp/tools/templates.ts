// TES-482 (N1, 0.84): page and database templates for agents: list_templates and create_template (a page saved as a
// template, dry run). A type's default template is call_api PUT …/types/<type>/default-template (TES-645). A new
// document from a template is create_document { template } (src/mcp/tools/core.ts). They call the template routes in-process as the agent (src/server/routes/templates.ts), so the
// dataset scope, type scopes and the "templates are for writers" rule apply exactly as over HTTP.
import { registerToolProvider, type Tool } from '../registry.ts'
import { apiTool, bool, enc, str } from './_api.ts'

/** What agents are told about placeholders (shared with create_document). */
const PLACEHOLDERS_HINT = 'Placeholders in a template resolve when a document is created from it: "@me" (user fields and person properties: whoever creates it; an automation or a token for nobody leaves them empty), ' +
  '"@today", "@today+7d", "@today-1d" (date and datetime fields and date properties, in the project\'s time zone), "@now" (the moment), "$parent" (a reference, a list of references or a relation property: the page it is created under, given as parent).'

registerToolProvider((tc): Tool[] => {
  const dsOf = (a: { dataset?: string }) => a.dataset || tc.project.settings.defaultDataset
  const base = (a: { dataset?: string }, rest = '') => `/v1/projects/${tc.project.id}/datasets/${enc(dsOf(a))}${rest}`
  const dataset = str('Dataset name (default: the project default dataset)')
  return [
    apiTool(tc, {
      name: 'list_templates', toolset: 'pages', title: 'List page templates', group: 'content.read', perm: 'content:write', ann: 'read',
      description: 'The templates of a document type (or of every type you can write): documents marked as templates, which are always private and never in queries, views, search or the website. ' +
        'Each: { id, type, title, icon, description, pages (the template with its child pages, for page trees), placeholders, default, status, preview: { text, properties, children } }; defaults names each type\'s default template (the Studio\'s New starts from it). ' +
        'Create a document from one with create_document { type, template: "<id>" } (or template: "default"). Edit a template like any document (edit_document; get_document reads it), delete it with delete_document. ' + PLACEHOLDERS_HINT +
        ' Needs content:write (a read-only token gets 403).',
      props: { type: str('The document type, e.g. "handbook" (left out: every type you can write)'), dataset },
      call: (a) => ({ method: 'GET', path: base(a, '/templates'), query: { type: a.type } }),
    }),
    apiTool(tc, {
      name: 'create_template', toolset: 'pages', title: 'Save a page as a template', group: 'content.write', perm: 'content:write', ann: 'write',
      description: 'Save a copy of a page as a new template of its type (a draft marked as a template; the page itself is unchanged). A page tree\'s template takes the page\'s child pages along unless children: false. ' +
        'Before saving, replace values that should be filled in on use by placeholders (edit_document on the template afterwards): ' + PLACEHOLDERS_HINT + ' ' +
        'title renames the template; description is one sentence shown in the New menu. Returns { id, … write result }. Call with dryRun: true first.',
      props: { pageId: str('The id of the page to copy'), title: str('The template\'s name (default: the page\'s title)'), description: str('One sentence on what the template is for (at most 280 characters)'),
        children: bool('Page trees: take the child pages along (default true)'), id: str('The template\'s id (default: generated)'), dataset, dryRun: bool('Check and return the result without saving') },
      required: ['pageId'],
      call: (a) => ({ method: 'POST', path: base(a, '/templates'), body: { from: a.pageId, title: a.title, description: a.description, children: a.children, id: a.id, dryRun: a.dryRun === true } }),
    }),
  ]
})
