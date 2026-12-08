// WS-C MCP tools: translation status. 0.121: one status tool (FAM-6: get_translation_overview is its answer without
// arguments); list_sites is in get_project_context (DUP-2); a translation draft is the translate action of
// run_document_actions (DUP-5).
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { translationsReport, translationGroupReport, coverageReport } from '../../content/i18n.ts'
import { isDocI18n } from '../../schema/i18n.ts'
import { moduleEnabled } from '../../modules.ts'
import { translation } from '../../i18n/translation/index.ts'
import { pageInfo, readPaging } from '../../lib/paging.ts'

const { obj, dataset } = toolHelpers

/** Translation groups per page of a type's matrix (the demo's posts were 17 KB in one answer). */
const GROUPS_PAGE = 20

registerToolProvider(({ app, project }): Tool[] => {
  const schema = app.schemas.get(project.id)
  const i18nTypes = schema.documentTypes().filter((t) => isDocI18n(t)).map((t) => t.name)
  const i18nTypeProp = i18nTypes.length ? { type: 'string', enum: i18nTypes } : { type: 'string' }

  return [
    {
      name: 'get_translation_status', toolset: 'i18n', group: 'content.read', title: 'Translation status', annotations: ANN.read,
      description: 'Translation status. Without id or type: the overview (translatable types; with the translation module also the providers and whether they are ready, glossary size, recent jobs and items in review). ' +
        `type: the matrix of a document-level i18n type${i18nTypes.length ? ` (${i18nTypes.join(', ')})` : ''}, per source document each locale source, up-to-date, outdated or missing, paged (page, pageSize, default ${GROUPS_PAGE}). ` +
        'id: one document\'s translation group. locales: true adds the field-level coverage per locale. A translation draft: run_document_actions with separe.action.document.translate.',
      inputSchema: obj({ id: { type: 'string' }, type: i18nTypeProp, coverage: { type: 'boolean', description: 'Include the per-locale coverage report (field-level and document-level)' },
        page: { type: 'integer', minimum: 1, description: 'Page of the matrix (with type), from 1' }, pageSize: { type: 'integer', minimum: 1, maximum: 200, description: `Translation groups per page (default ${GROUPS_PAGE})` }, dataset }),
      run: (a, ctx) => {
        const coverage = a.coverage ? { coverage: coverageReport(app.content, ctx) } : {}
        if (a.id) return { ...translationGroupReport(app.content, ctx, a.id), ...coverage }
        if (!a.type) {
          const types = i18nTypes.filter((t) => app.content.canReadType(ctx, t))
          const workflow = moduleEnabled(app, 'translation', project.id) ? translation(app).overview(ctx) : null
          return { dataset: ctx.ds.name, defaultLocale: project.settings.i18n.defaultLanguage, documentI18nTypes: types, ...(workflow ? { workflow } : {}), ...coverage,
            hint: types.length ? 'Pass type for its matrix, or id for one document' : 'No document-level i18n type: localized fields store {"<locale>": value} (locales: true shows their coverage)' }
        }
        const p = readPaging(a, { sorts: ['source'], defaultPageSize: GROUPS_PAGE, maxPageSize: 200 })
        const r = translationsReport(app.content, ctx, a.type)
        const t = r.types[0]
        return { dataset: r.dataset, defaultLocale: r.defaultLocale, type: t.type, locales: t.locales, summary: t.summary,
          groups: t.groups.slice(p.offset, p.offset + p.pageSize), ...pageInfo(p, t.groups.length), ...coverage }
      },
    },
  ]
})
