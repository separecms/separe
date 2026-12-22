// TES-360: the starter schema of a new project, like `sanity init`'s "Clean project with no predefined schema types" and
// "Blog (schema)". `separe init --template clean|blog` (and `npm create separe -- --template …`) writes it as
// separe.config.ts and, when init creates the project, deploys it.
//   clean   a siteSettings singleton with the SEO plugin's site defaults (seo: seoSite), shown first in the Structure
//   blog    post, page, author and category (seo on post and page) and siteSettings, with a small Structure
// Nothing else is predefined: the schema is code the project owns from here. Guide: docs/getting-started/quick-start.md.
//
// One source for the file and the deploy: the type declarations, the schema list and the Structure are code strings
// that go into separe.config.ts verbatim, and templateSchema() evaluates the same strings with the define helpers.
import { defineField, defineSchema, defineType } from '../../sdk/schema.js'
import { defineStructure } from '../../sdk/structure.js'
import type { UseCase } from '../use-cases.ts'
import type { SchemaDefinition } from '../schema/types.ts'
import { invokedName } from '../cli/invoked.ts'

export const SCHEMA_TEMPLATES = ['clean', 'blog'] as const
export type SchemaTemplate = (typeof SCHEMA_TEMPLATES)[number]

export const TEMPLATE_INFO: Record<SchemaTemplate, { label: string; hint: string; types: string[]; /** What a project that starts from it is for (src/use-cases.ts) */ useCase: UseCase }> = {
  clean: { label: 'Clean project', hint: 'site settings with SEO defaults only; model the rest yourself', types: ['siteSettings'], useCase: 'general' },
  blog: { label: 'Blog', hint: 'posts, pages, authors and categories, plus site settings', types: ['siteSettings', 'post', 'page', 'author', 'category'], useCase: 'website' },
}

const SITE_SETTINGS = `// One document for the whole site: its name and the SEO plugin's site defaults (title template, description, share image).
const siteSettings = defineType({
  name: 'siteSettings',
  title: 'Site settings',
  type: 'document',
  icon: 'settings',
  singleton: true,
  fields: [
    defineField({ name: 'siteName', title: 'Site name', type: 'string', validation: { required: true, max: 60 } }),
    defineField({ name: 'seo', title: 'SEO', type: 'seoSite' }),
  ],
})`

const BLOG = `const post = defineType({
  name: 'post',
  title: 'Post',
  type: 'document',
  icon: 'edit',
  featuredImage: 'mainImage', // the post's presentation image: lists, references and the SEO share image
  preview: { select: { title: 'title', subtitle: 'author->name', media: 'mainImage' } },
  orderings: [{ name: 'newest', title: 'Newest', by: [{ field: 'publishedAt', direction: 'desc' }] }],
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true, max: 120 } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } }),
    defineField({ name: 'author', type: 'reference', to: [{ type: 'author' }] }),
    defineField({ name: 'mainImage', title: 'Main image', type: 'image', options: { hotspot: true }, fields: [{ name: 'alt', title: 'Alternative text', type: 'string' }] }),
    defineField({ name: 'categories', type: 'array', of: [{ type: 'reference', to: [{ type: 'category' }] }] }),
    defineField({ name: 'publishedAt', title: 'Published at', type: 'datetime' }),
    defineField({ name: 'excerpt', type: 'text', options: { rows: 3 }, validation: { max: 300 } }),
    defineField({ name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'image', options: { hotspot: true } }] }),
    defineField({ name: 'seo', title: 'SEO', type: 'seo' }),
  ],
})

const page = defineType({
  name: 'page',
  title: 'Page',
  type: 'document',
  icon: 'file-text',
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true, max: 120 } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } }),
    defineField({ name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'image', options: { hotspot: true } }] }),
    defineField({ name: 'seo', title: 'SEO', type: 'seo' }),
  ],
})

const author = defineType({
  name: 'author',
  title: 'Author',
  type: 'document',
  icon: 'user',
  preview: { select: { title: 'name', media: 'image' } },
  fields: [
    defineField({ name: 'name', type: 'string', validation: { required: true } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'name' } }),
    defineField({ name: 'image', type: 'image', options: { hotspot: true } }),
    defineField({ name: 'bio', type: 'text', options: { rows: 3 } }),
  ],
})

const category = defineType({
  name: 'category',
  title: 'Category',
  type: 'document',
  icon: 'tag',
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'title' } }),
    defineField({ name: 'description', type: 'text', options: { rows: 2 } }),
  ],
})`

interface Parts { types: string; list: string; structure: string }

const PARTS: Record<SchemaTemplate, Parts> = {
  clean: {
    types: SITE_SETTINGS,
    list: '[siteSettings]',
    structure: `defineStructure((S) =>
    S.list().title('Content').items([
      S.document().schemaType('siteSettings').title('Site settings').icon('settings'),
      S.divider(),
      ...S.documentTypeListItems({ exclude: ['siteSettings'] }),
    ]),
  )`,
  },
  blog: {
    types: `${SITE_SETTINGS}\n\n${BLOG}`,
    list: '[siteSettings, post, page, author, category]',
    structure: `defineStructure((S) =>
    S.list().title('Content').items([
      S.document().schemaType('siteSettings').title('Site settings').icon('settings'),
      S.divider(),
      S.documentTypeListItem('post').title('Posts'),
      S.documentTypeListItem('page').title('Pages'),
      S.divider(),
      S.documentTypeListItem('author').title('Authors'),
      S.documentTypeListItem('category').title('Categories'),
      ...S.documentTypeListItems({ exclude: ['siteSettings', 'post', 'page', 'author', 'category'] }),
    ]),
  )`,
  },
}

export function isSchemaTemplate(v: unknown): v is SchemaTemplate {
  return typeof v === 'string' && (SCHEMA_TEMPLATES as readonly string[]).includes(v)
}

const quote = (v: string) => `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

/**
 * The separe.config.ts of a template: the project id (or SEPARE_PROJECT_ID until the project exists) and the
 * server URL, so `npx separe schema deploy` finds both.
 */
export function templateConfig(name: SchemaTemplate, o: { projectId?: string | null; apiUrl?: string }): string {
  const p = PARTS[name]
  const target = [
    o.projectId ? `  projectId: ${quote(o.projectId)},` : '  projectId: process.env.SEPARE_PROJECT_ID, // the project id (Studio: Settings › General) once the project exists',
    "  dataset: 'production',",
    `  api: { url: ${quote(o.apiUrl ?? 'http://localhost:4400')} }, // the deploy token: SEPARE_TOKEN, or \`npx separe login\``,
  ]
  const deploy = 'deploy a change with `npx separe schema deploy`'
  return [
    `// The content model of this project, as code (written by \`${invokedName()} init --template ${name}\`). Add types with`,
    `// defineType and defineField, then ${deploy}.`,
    '// Guides: https://separe.dev/docs/getting-started/quick-start, https://separe.dev/docs/guides/content-modeling, https://separe.dev/docs/guides/structure.',
    "import { defineConfig, defineField, defineType } from 'separe/schema'",
    "import { defineStructure } from 'separe/structure'",
    '',
    p.types,
    '',
    'export default defineConfig({',
    ...target,
    `  schema: ${p.list},`,
    '  // The Studio\'s Content navigation: site settings first, then the content types.',
    `  structure: ${p.structure},`,
    '})',
    '',
  ].join('\n')
}

/** The schema and the Structure (JSON) a template deploys: the same code as templateConfig(), evaluated here. */
export function templateSchema(name: SchemaTemplate): { schema: SchemaDefinition; structure: unknown } {
  const p = PARTS[name]
  // Constant code from this module (no input reaches it): the declarations and expressions of the config file.
  const build = new Function('defineField', 'defineType', 'defineStructure', `${p.types}\nreturn { schema: ${p.list}, structure: ${p.structure} }`) as
    (f: typeof defineField, t: typeof defineType, s: typeof defineStructure) => { schema: unknown; structure: unknown }
  const r = build(defineField, defineType, defineStructure)
  return { schema: defineSchema(r.schema as never) as SchemaDefinition, structure: r.structure }
}
