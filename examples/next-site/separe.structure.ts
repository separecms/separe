// The Structure of the Separe demo project (`npm run demo`), as code: the navigation editors see in Content.
// `npm run schema:deploy` deploys it with the schema. Without `structure` in separe.config.ts a deploy sets the
// default Structure. Start one from a Structure arranged in the Studio with `separe schema pull --format structure`.
// Guide: docs/guides/structure.md#structure-in-code-definestructure in the Separe repository.
import { defineStructure } from 'separe/structure'

export default defineStructure({
  title: 'Content',
  items: [
    { kind: 'document', type: 'siteSettings', title: 'Site settings', icon: 'settings' },
    { kind: 'type', type: 'page', title: 'Pages', icon: 'file-text' },
    { kind: 'type', type: 'menu', title: 'Menus', icon: 'menu' },
    { kind: 'group', id: 'collections', title: 'Content collections', icon: 'library', children: [
      { kind: 'type', type: 'post', title: 'Blog posts', icon: 'pen-line', ordering: [ { field: 'publishedAt', direction: 'desc' } ] },
      { kind: 'type', type: 'author', title: 'Authors', icon: 'user' },
      { kind: 'type', type: 'category', title: 'Categories', icon: 'tag' },
      { kind: 'divider', title: 'Taxonomies' },
      { kind: 'type', type: 'topic', title: 'Topics', icon: 'tags' },
      { kind: 'type', type: 'country', title: 'Countries', icon: 'globe' },
      { kind: 'divider' },
      { kind: 'type', type: 'fieldShowcase', title: 'Field showcase', icon: 'sliders-horizontal' },
    ] },
    { kind: 'type', type: 'handbook', title: 'Editorial handbook', icon: 'book-open' },
    { kind: 'type', type: 'backlogItem', title: 'Handbook backlog', icon: 'square-check' },
    { kind: 'type', type: 'guide', title: 'User guide', icon: 'circle-help' },
    { kind: 'type', type: 'policy', title: 'Policies', icon: 'scale' },
    { kind: 'type', type: 'pressRelease', title: 'Press releases', icon: 'megaphone' },
    { kind: 'type', type: 'project', title: 'Client projects', icon: 'briefcase' },
    { kind: 'divider' },
    { kind: 'link', title: 'Web', url: 'http://localhost:3000', icon: 'globe' },
  ],
})
