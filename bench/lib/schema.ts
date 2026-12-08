// Content model used by the load tests: a blog + marketing site + small catalogue, close to what the demo seed and
// the Next.js example use (Portable Text, references, localized fields, page-builder sections, images).
import type { SchemaDefinition } from '../../src/schema/types.ts'

export const BENCH_LOCALES = [{ id: 'en', title: 'English' }, { id: 'de', title: 'Deutsch' }]

export const BENCH_SCHEMA: SchemaDefinition = {
  types: [
    {
      name: 'author', type: 'document', title: 'Author',
      fields: [
        { name: 'name', type: 'string', validation: { required: true } },
        { name: 'slug', type: 'slug', options: { source: 'name' } },
        { name: 'role', type: 'string' },
        { name: 'avatar', type: 'image' },
        { name: 'bio', type: 'text', localized: true },
        // TES-482 (N2): computed properties over the author's posts (studio.rollups): nothing stored.
        { name: 'postCount', type: 'rollup', options: { relation: 'posts', calc: 'count' } },
        { name: 'featuredPosts', type: 'rollup', options: { relation: 'posts', calc: 'count', where: 'featured == true' } },
        { name: 'lastPublished', type: 'rollup', options: { relation: 'posts', property: 'publishedAt', calc: 'latest' } },
        { name: 'busy', type: 'formula', options: { expression: 'postCount > 10 && featuredPosts > 0', returns: 'boolean' } },
      ],
    },
    {
      name: 'category', type: 'document', title: 'Category',
      fields: [
        { name: 'title', type: 'string', localized: true, validation: { required: true } },
        { name: 'slug', type: 'slug', options: { source: 'title' } },
        { name: 'description', type: 'text' },
      ],
    },
    {
      name: 'post', type: 'document', title: 'Post',
      fields: [
        { name: 'title', type: 'string', localized: true, validation: { required: true } },
        { name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } },
        { name: 'publishedAt', type: 'datetime' },
        { name: 'featured', type: 'boolean' },
        { name: 'author', type: 'reference', to: [{ type: 'author' }], inverse: { name: 'posts' } },
        { name: 'categories', type: 'array', of: [{ type: 'reference', to: [{ type: 'category' }] }] },
        { name: 'tags', type: 'array', of: [{ type: 'string' }] },
        { name: 'mainImage', type: 'image', fields: [{ name: 'alt', type: 'string' }] },
        { name: 'excerpt', type: 'text' },
        { name: 'readingTime', type: 'number' },
        { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'image', name: 'inlineImage', fields: [{ name: 'caption', type: 'string' }] }] },
      ],
    },
    { name: 'cta', type: 'object', fields: [{ name: 'label', type: 'string', localized: true }, { name: 'href', type: 'string' }] },
    {
      name: 'page', type: 'document', title: 'Page',
      fields: [
        { name: 'title', type: 'string', localized: true, validation: { required: true } },
        { name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } },
        { name: 'sections', type: 'array', of: [
          { type: 'object', name: 'hero', fields: [
            { name: 'heading', type: 'string', localized: true }, { name: 'subheading', type: 'text', localized: true },
            { name: 'image', type: 'image' }, { name: 'cta', type: 'cta' },
          ] },
          { type: 'object', name: 'textBlock', fields: [{ name: 'heading', type: 'string', localized: true }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
          { type: 'object', name: 'featureGrid', fields: [
            { name: 'heading', type: 'string', localized: true },
            { name: 'items', type: 'array', of: [{ type: 'object', name: 'feature', fields: [{ name: 'title', type: 'string', localized: true }, { name: 'text', type: 'text', localized: true }] }] },
          ] },
          { type: 'object', name: 'postList', fields: [{ name: 'heading', type: 'string', localized: true }, { name: 'posts', type: 'array', of: [{ type: 'reference', to: [{ type: 'post' }] }] }] },
          { type: 'object', name: 'ctaBand', fields: [{ name: 'text', type: 'string', localized: true }, { name: 'cta', type: 'cta' }] },
        ] },
      ],
    },
    {
      name: 'product', type: 'document', title: 'Product',
      fields: [
        { name: 'name', type: 'string', localized: true, validation: { required: true } },
        { name: 'sku', type: 'string' },
        { name: 'price', type: 'number' },
        { name: 'stock', type: 'number' },
        { name: 'category', type: 'reference', to: [{ type: 'category' }] },
        { name: 'tags', type: 'array', of: [{ type: 'string' }] },
        { name: 'image', type: 'image' },
      ],
    },
    {
      name: 'siteSettings', type: 'document', title: 'Site settings', singleton: true,
      fields: [
        { name: 'siteName', type: 'string', localized: true },
        { name: 'navigation', type: 'array', of: [{ type: 'object', name: 'navItem', fields: [{ name: 'label', type: 'string', localized: true }, { name: 'page', type: 'reference', to: [{ type: 'page' }] }] }] },
      ],
    },
  ],
} as SchemaDefinition
