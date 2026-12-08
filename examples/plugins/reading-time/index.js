// Reading time: word count and reading time for every document. A small, complete plugin that the plugin guide
// (docs/extending/plugins.md) walks through: options, a hook, a validator, a route, an MCP tool, a Studio badge, a skill,
// and a dashboard widget, "Longest reads", with settings and a data provider agents read with get_widget_data.
import { readFileSync } from 'node:fs'
import { definePlugin, PluginError } from 'separe/schema'
import { countWords, readingTime, textOf } from './studio/count.js'

const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))

const settings = (ctx, typeDef) => ({ typeDef, fields: ctx.options.fields, wordsPerMinute: ctx.options.wordsPerMinute, locale: ctx.project.defaultLocale })

/** Counts for a document as the caller sees it (the draft when there is one). */
function countDocument(ctx, id) {
  const base = String(id ?? '').replace(/^drafts\./, '')
  const doc = ctx.content.getDocument(`drafts.${base}`) ?? ctx.content.getDocument(base)
  if (!doc) throw new PluginError(404, 'reading_time_not_found', `No document ${base}`, { hint: 'Check the id. The draft is read when there is one' })
  return { id: base, type: doc._type, ...readingTime(doc, settings(ctx, ctx.schema.type(doc._type))), wordsPerMinute: ctx.options.wordsPerMinute }
}

/** The longest documents of the chosen types (all readable document types by default), as the widget shows them. */
function longestReads(ctx, s) {
  const wanted = Array.isArray(s.types) && s.types.length ? s.types : null
  const types = ctx.schema.types().filter((t) => t.type === 'document' && (!wanted || wanted.includes(t.name)))
  if (!types.length) return { documents: [] }
  // The newest 200 documents (drafts over their published versions), counted as the editor badge counts them.
  const docs = ctx.content.query('*[_type in $types] | order(_updatedAt desc)[0...200]', { types: types.map((t) => t.name) }, 'drafts') ?? []
  const rows = docs.map((d) => {
    const typeDef = types.find((t) => t.name === d._type)
    const r = readingTime(d, settings(ctx, typeDef))
    const title = typeof d.title === 'string' ? d.title : typeof d.name === 'string' ? d.name : d._id
    return { id: String(d._id).replace(/^drafts\./, ''), type: d._type, title, words: r.words, minutes: r.minutes }
  })
  return { wordsPerMinute: ctx.options.wordsPerMinute, documents: rows.filter((r) => r.words > 0).sort((a, b) => b.words - a.words).slice(0, s.limit ?? 5) }
}

export default definePlugin({
  name: manifest.name,
  version: manifest.version,
  manifest: new URL('./manifest.json', import.meta.url),
  title: manifest.title,
  description: manifest.description,
  icon: new URL('./icon.svg', import.meta.url),
  options: manifest.options,
  skills: new URL('./skills/', import.meta.url),
  studio: { entry: new URL('./studio/index.js', import.meta.url) },

  hooks: {
    // Inside the write pipeline: a type with a `readingMinutes` number field gets it filled on every save, so websites
    // can sort by it and show it with GROQ (`*[_type == "post"] | order(readingMinutes desc)`).
    beforeWrite({ ctx, doc }) {
      const typeDef = doc && ctx.schema.type(doc._type)
      if (!typeDef?.fields?.some((f) => f.name === 'readingMinutes' && f.type === 'number')) return
      doc.readingMinutes = readingTime(doc, settings(ctx, typeDef)).minutes
    },
  },

  validators: {
    // { plugin: 'reading-time.length', options: { min: 300, max: 2000 }, level: 'warning' } on a text or rich text
    // field. A localized field is checked per language. Empty values pass: use `required` for those.
    length(value, { ruleOptions, project }) {
      const { min = 0, max = Infinity } = ruleOptions
      const localized = value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every((k) => project.locales.includes(k))
      const issues = []
      for (const [lang, v] of localized ? Object.entries(value) : [[null, value]]) {
        const words = countWords(textOf(v))
        const where = lang ? ` (${lang.toUpperCase()})` : ''
        const path = lang ? { path: lang } : {}
        if (words && words < min) issues.push({ message: `${words} words${where}; aim for at least ${min}`, ...path })
        if (words > max) issues.push({ message: `${words} words${where}; aim for at most ${max}`, ...path })
      }
      return issues.length ? issues : true
    },
  },

  routes(router, api) {
    // Editors and tokens with content:read, the default permission of api.context.
    router.get('/:pid/documents/:id', (c) => c.json(countDocument(api.context(c), c.req.param('id'))))
  },

  // A widget for the project dashboard. The Studio draws it (studio/index.js, the same name); agents read the
  // same data with get_widget_data { widget: "reading-time.longest-reads" }.
  dashboardWidgets: [{
    name: 'longest-reads',
    scope: 'project',
    title: 'Longest reads',
    description: 'The documents that take the longest to read, with their word count and reading time.',
    category: 'editorial',
    width: 6,
    settings: {
      type: 'object', additionalProperties: false,
      properties: {
        types: { type: 'array', items: { type: 'string' }, title: 'Document types', description: 'Only these types. Leave it empty for every document type', 'x-options': 'types' },
        limit: { type: 'integer', minimum: 3, maximum: 10, default: 5, title: 'Rows' },
      },
    },
    visible: (access) => access.can('content:read'),
    data: longestReads,
  }],

  mcpTools: () => [{
    name: 'reading_time_count',
    title: 'Count words and reading time',
    description: 'Word count and reading time of a document (its draft when there is one), in total and per counted field. Use it to check a text against a length brief.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Document id' } }, required: ['id'], additionalProperties: false },
    permission: 'content:read',
    run: ({ id }, ctx) => countDocument(ctx, id),
  }],
})
