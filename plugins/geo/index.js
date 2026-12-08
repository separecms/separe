// AI visibility (GEO, generative engine optimization): a built-in Separe plugin (src/plugins/builtin.ts) and the reference plugin for the marketplace.
// Plain-object definition: no `separe` import, so it loads from any folder. Identity, options and the listing data
// live in manifest.json (the marketplace reads it without running code); this file adds the code.
// Docs: README.md (listing and agent skill) and docs/guides/geo.md.
import { readFileSync } from 'node:fs'
import { routes } from './server/routes.js'
import { tools } from './server/tools.js'
import { dashboardWidgets } from './server/widgets.js'
import { readinessIssues } from './studio/lib/readiness.js'
import { isObj } from './studio/lib/text.js'

export const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))

const LOCALE_KEY = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/

/** Locale ids of a field-level localized document, guessed from its title (fallback for servers before plugin API 2). */
function guessLocales(doc) {
  for (const k of ['title', 'name', 'summary']) {
    const v = doc?.[k]
    if (isObj(v) && v._type === undefined && Object.keys(v).length && Object.keys(v).every((x) => LOCALE_KEY.test(x))) return Object.keys(v)
  }
  return []
}

/** Answer-engine object types. Add them to your own types, the Sanity way: `{ name: 'faq', type: 'geoFaq' }`. */
export const schemaTypes = [
  {
    name: 'geoFaq', type: 'object', title: 'FAQ',
    description: 'Questions and answers shown on the page and emitted as FAQPage JSON-LD for answer engines.',
    fields: [
      { name: 'title', type: 'string', title: 'Heading', description: 'Default: "Frequently asked questions"' },
      { name: 'items', type: 'array', title: 'Questions', of: [{ type: 'object', name: 'geoFaqItem', title: 'Question', fields: [
        { name: 'question', type: 'string', title: 'Question', description: 'Phrase it the way people ask it', validation: { required: true } },
        { name: 'answer', type: 'array', title: 'Answer', description: 'Answer first, in one or two sentences, then details', of: [{ type: 'block' }] },
      ] }] },
    ],
  },
  {
    name: 'geoHowTo', type: 'object', title: 'How-to',
    description: 'Step-by-step instructions shown on the page and emitted as HowTo JSON-LD.',
    fields: [
      { name: 'name', type: 'string', title: 'Title', description: 'e.g. "How to repot a cactus"' },
      { name: 'description', type: 'text', title: 'Description' },
      { name: 'totalTime', type: 'string', title: 'Total time', description: 'ISO 8601 duration, e.g. PT30M' },
      { name: 'steps', type: 'array', title: 'Steps', of: [{ type: 'object', name: 'geoHowToStep', title: 'Step', fields: [
        { name: 'name', type: 'string', title: 'Step' },
        { name: 'text', type: 'text', title: 'Instructions' },
        { name: 'image', type: 'image', title: 'Image' },
      ] }] },
    ],
  },
  {
    name: 'geoEntity', type: 'object', title: 'Entity (person or organization)',
    description: 'Who an author or publisher is, for Person / Organization JSON-LD. Add it to your author type as `entity`.',
    fields: [
      { name: 'kind', type: 'string', title: 'Kind', options: { list: [{ title: 'Person', value: 'person' }, { title: 'Organization', value: 'organization' }], layout: 'radio' }, initialValue: 'person' },
      { name: 'name', type: 'string', title: 'Name' },
      { name: 'jobTitle', type: 'string', title: 'Job title' },
      { name: 'url', type: 'url', title: 'Website' },
      { name: 'sameAs', type: 'array', title: 'Profiles', description: 'LinkedIn, ORCID, Wikipedia, GitHub… (the strongest identity signal)', of: [{ type: 'url' }] },
      { name: 'knowsAbout', type: 'array', title: 'Expertise', of: [{ type: 'string' }], options: { layout: 'tags' } },
      { name: 'image', type: 'image', title: 'Photo or logo' },
    ],
  },
  {
    name: 'geoSettings', type: 'object', title: 'AI visibility',
    description: 'Per-page GEO settings. Add it to a page type as `{ name: \'geo\', type: \'geoSettings\' }` to see the switch in the editor; AI visibility › llms.txt sets the same value without it.',
    fields: [
      { name: 'exclude', type: 'boolean', title: 'Leave out of llms.txt', description: 'The page stays out of llms.txt and llms-full.txt. It keeps its Markdown version and stays in search engines (use SEO noindex for that).' },
    ],
  },
]

export default {
  name: manifest.name,
  version: manifest.version,
  title: manifest.title,
  description: manifest.description,
  options: manifest.options,
  schemaTypes,
  validators: {
    /**
     * `{ plugin: 'geo.citationReady', level: 'warning' }` on any field (usually the summary): warns about what keeps the
     * document from being cited (summary, dates, author, sources, statistics, questions, lists). Never blocks a write.
     */
    citationReady(_value, { document, options, ruleOptions, project, type }) {
      if (!isObj(document)) return true
      // Plugin API 2 passes the project's locales; older servers did not, so guess them from the title there.
      const locales = Array.isArray(project?.locales) && project.locales.length ? project.locales : guessLocales(document)
      // TES-569: the type's byline (options.byline, else its first byline field) holds the people, as the core reads it.
      const byline = typeof type?.options?.byline === 'string' ? type.options.byline : (type?.fields ?? []).find((f) => f?.type === 'byline')?.name
      const issues = readinessIssues(document, { lang: ruleOptions?.lang ?? locales[0], locales, summaryField: options.summaryField, publishedField: options.publishedField, authorField: byline ?? options.authorField, freshnessMonths: options.freshnessMonths })
      return issues.length ? issues : true
    },
  },
  routes,
  mcpTools: (tc) => tools(tc),
  /** TES-518: the AI visibility widget of the project dashboard (server/widgets.js; agents read it with get_widget_data). */
  dashboardWidgets,
  studio: { entry: new URL('./studio/index.js', import.meta.url) },
  /** Agent skills (plugin API 2): served at /v1/skills and as MCP resources where the plugin is on. */
  skills: new URL('./skills/', import.meta.url),
  /** Plugin-to-plugin calls (TES-354): the Article publisher is the SEO plugin's site identity (GET /plugins/seo/:pid/site). */
  calls: manifest.calls,
}
