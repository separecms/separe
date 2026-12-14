// Type tree: the document types of the SEO, sitemap and share image settings grouped by the
// Content structure. Pure grouping: admin/src/components/structure/typeTree.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_CONTAINER_DEPTH, OTHER_TYPES_KEY, isCollapsed, startsCollapsed, treeRows, typeTree, type TypeTreeGroupNode, type TypeTreeNode, type TypeTreeTypeInfo } from '../admin/src/components/structure/typeTree.ts'
import { DEMO_SCHEMA, DEMO_STRUCTURE } from '../src/cli/seed.ts'
import type { Structure } from '../src/structure/types.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { defaultStructure } from '../src/structure/defaults.ts'
import '../src/forms/structure.ts' // the forms module's contributor claims the form types, as in the server (src/forms/wire.ts)
import type { Project } from '../src/store/types.ts'

const T = (name: string, title?: string, extra: Partial<TypeTreeTypeInfo> = {}): TypeTreeTypeInfo => ({ name, ...(title ? { title } : {}), ...extra })
const priv = { visibility: 'private' as const }
const forms = ['contactMessage', 'jobApplication', 'newsletterSignup'].map((n) => T(n, n.replace(/^./, (c) => c.toUpperCase()), { ...priv, form: { enabled: true } }))
const SCHEMA: TypeTreeTypeInfo[] = [
  T('siteSettings', 'Site settings', { singleton: true }), T('author', 'Author'), T('topic', 'Topic'), T('country', 'Country'), T('category', 'Category'),
  T('post', 'Blog post'), T('page', 'Page'), ...forms, T('fieldShowcase', 'Field showcase'), T('handbook', 'Handbook page', priv), T('guide', 'Guide page'),
]

/** A compact outline: groups as "Title[…]", sections as "§Title[…]", rows as "title(type)". */
const outline = (nodes: TypeTreeNode[]): string[] => nodes.map((n) =>
  n.kind === 'type' ? `${n.title}(${n.type})` : `${n.kind === 'section' ? '§' : ''}${n.title}[${outline(n.children).join(', ')}]`)
const group = (nodes: TypeTreeNode[], title: string) => nodes.find((n) => n.kind === 'group' && n.title === title) as TypeTreeGroupNode

test('the demo structure: groups and order from the structure, dividers as sub-headings, structure titles', () => {
  const s: Structure = {
    items: [
      { kind: 'document', type: 'siteSettings', title: 'Site settings', icon: 'settings' },
      { kind: 'type', type: 'page', title: 'Pages', icon: 'file-text' },
      { kind: 'group', id: 'collections', title: 'Content collections', icon: 'library', children: [
        { kind: 'type', type: 'post', title: 'Blog posts', icon: 'pen-line' },
        { kind: 'type', type: 'author', title: 'Authors' },
        { kind: 'type', type: 'category', title: 'Categories' },
        { kind: 'divider', title: 'Taxonomies' },
        { kind: 'type', type: 'topic', title: 'Topics' },
        { kind: 'type', type: 'country', title: 'Countries' },
        { kind: 'divider' },
        { kind: 'type', type: 'fieldShowcase', title: 'Field showcase' },
      ] },
      { kind: 'type', type: 'handbook', title: 'Editorial handbook' },
      { kind: 'type', type: 'guide', title: 'User guide' },
      { kind: 'group', id: 'forms', title: 'Form submissions', icon: 'inbox', children: forms.map((f) => ({ kind: 'type' as const, type: f.name, title: f.title })) },
      { kind: 'divider' },
      { kind: 'link', title: 'Web', url: 'http://localhost:3000' },
    ],
  }
  const tree = typeTree(s, SCHEMA)
  assert.deepEqual(outline(tree), [
    'Site settings(siteSettings)', 'Pages(page)',
    'Content collections[Blog posts(post), Authors(author), Categories(category), §Taxonomies[Topics(topic), Countries(country)], Field showcase(fieldShowcase)]',
    'Editorial handbook(handbook)', 'User guide(guide)',
    'Form submissions[ContactMessage(contactMessage), JobApplication(jobApplication), NewsletterSignup(newsletterSignup)]',
  ])
  const cc = group(tree, 'Content collections')
  assert.equal(cc.icon, 'library')
  assert.deepEqual(cc.types, ['post', 'author', 'category', 'topic', 'country', 'fieldShowcase'])
  assert.equal(cc.private, false)
  const post = treeRows(tree).find((r) => r.type === 'post')!
  assert.deepEqual([post.title, post.typeTitle, post.icon, post.depth], ['Blog posts', 'Blog post', 'pen-line', 1])
  const topic = treeRows(tree).find((r) => r.type === 'topic')!
  assert.equal(topic.depth, 2) // indented under the "Taxonomies" sub-heading
  assert.equal(treeRows(tree).find((r) => r.type === 'fieldShowcase')!.depth, 1) // the untitled divider ends the section
  // Every type shows exactly once.
  assert.deepEqual(treeRows(tree).map((r) => r.type).sort(), SCHEMA.map((t) => t.name).sort())
})

test('all-private groups start collapsed and carry the lock; mixed groups stay open; saved choices win', () => {
  // A structure of code may list the forms in a group of their own (the demo's leaves them to Submissions, TES-826).
  const withForms: Structure = { ...(DEMO_STRUCTURE as Structure), items: [...(DEMO_STRUCTURE as Structure).items,
    { kind: 'group', id: 'forms', title: 'Form submissions', icon: 'inbox', children: forms.map((f) => ({ kind: 'type' as const, type: f.name, title: f.title })) }] }
  const tree = typeTree(withForms, SCHEMA)
  const formsGroup = group(tree, 'Form submissions')
  assert.equal(formsGroup.private, true)
  assert.equal(startsCollapsed(formsGroup), true)
  const cc = group(tree, 'Content collections')
  assert.equal(startsCollapsed(cc), false)
  assert.equal(isCollapsed(formsGroup, { [formsGroup.key]: false }), false)
  assert.equal(isCollapsed(cc, { [cc.key]: true }), true)
  assert.equal(isCollapsed(cc, null), false)
  // A private type alone at the top level is a row, not a group.
  assert.equal(tree.find((n) => n.kind === 'type' && n.type === 'handbook')?.kind, 'type')
})

test('types in several places show once, in the first place the desk reaches them', () => {
  const s: Structure = { items: [
    { kind: 'group', id: 'a', title: 'Writing', children: [{ kind: 'type', type: 'post', title: 'Posts' }] },
    { kind: 'list', id: 'drafts', title: 'All drafts', types: ['post', 'page'], filter: '_id in path("drafts.**")' },
    { kind: 'type', type: 'post', title: 'Posts again' },
    { kind: 'documentTypes' },
  ] }
  const tree = typeTree(s, [T('post', 'Blog post'), T('page', 'Page'), T('author', 'Author')])
  assert.deepEqual(outline(tree), ['Writing[Posts(post)]', 'Page(page)', 'Author(author)'])
})

test('a fixed document stands for its type only when nothing else lists the type', () => {
  const types = [T('page', 'Page'), T('settings', 'Settings', { singleton: true }), T('landing', 'Landing page')]
  const tree = typeTree({ items: [
    { kind: 'document', type: 'page', documentId: 'home', title: 'Home' },
    { kind: 'document', type: 'settings', title: 'Site settings' },
    { kind: 'document', type: 'landing', documentId: 'promo', title: 'Promo' },
    { kind: 'group', id: 'g', title: 'Pages', children: [{ kind: 'type', type: 'page', title: 'All pages' }] },
  ] }, types)
  // "Home" is one page: the type shows under Pages. "Promo" is the only place of landing: listed under the type title.
  assert.deepEqual(outline(tree), ['Site settings(settings)', 'Landing page(landing)', 'Pages[All pages(page)]'])
})

test('types the structure does not reach go into a last "Other types" group, sorted by title', () => {
  const tree = typeTree({ items: [{ kind: 'type', type: 'post', title: 'Posts' }, { kind: 'type', type: 'ghost' }] },
    [T('post'), T('zebra', 'Zebra'), T('author', 'Author'), T('memo', 'Memo', priv)])
  assert.deepEqual(outline(tree), ['Posts(post)', 'Other types[Author(author), Memo(memo), Zebra(zebra)]'])
  const other = tree.at(-1) as TypeTreeGroupNode
  assert.equal(other.key, OTHER_TYPES_KEY)
  assert.equal(other.other, true)
  assert.equal(other.private, false)
  // Only private types left over: the group is private and starts collapsed.
  const onlyForms = typeTree({ items: [{ kind: 'type', type: 'post' }] }, [T('post'), T('contact', 'Contact', priv)])
  assert.equal(startsCollapsed(onlyForms.at(-1)!), true)
})

test('no custom structure: the generated default groups like the desk; without any structure the list is flat by title', () => {
  // The default structure (src/structure/defaults.ts): singletons, a divider, the other types, then the Taxonomies group;
  // form types are claimed for the Submissions screen and not listed, so they end up under Other types.
  const def: Structure = { title: 'Content', items: [
    { kind: 'document', type: 'siteSettings', title: 'Site settings' }, { kind: 'divider' },
    { kind: 'type', type: 'post', title: 'Blog post' }, { kind: 'type', type: 'page', title: 'Page' }, { kind: 'divider' },
    { kind: 'group', id: 'taxonomies', title: 'Taxonomies', icon: 'tags', children: [{ kind: 'type', type: 'topic', title: 'Topic', icon: 'tag' }] },
  ] }
  const types = [T('siteSettings', 'Site settings', { singleton: true }), T('post', 'Blog post'), T('page', 'Page'), T('topic', 'Topic'), T('contact', 'Contact', { ...priv, form: { enabled: true } })]
  assert.deepEqual(outline(typeTree(def, types)), ['Site settings(siteSettings)', 'Blog post(post)', 'Page(page)', 'Taxonomies[Topic(topic)]', 'Other types[Contact(contact)]'])
  assert.deepEqual(outline(typeTree(null, types)), ['Blog post(post)', 'Contact(contact)', 'Page(page)', 'Site settings(siteSettings)', 'Topic(topic)'])
  // A structure that reaches none of the listed types: the flat list, no lone "Other types" header.
  assert.deepEqual(outline(typeTree({ items: [{ kind: 'link', title: 'Web', url: 'https://x' }] } as Structure, [T('b', 'B'), T('a', 'A')])), ['A(a)', 'B(b)'])
})

test('only the listed types: groups without one of them disappear', () => {
  const tree = typeTree(DEMO_STRUCTURE as Structure, [T('post', 'Blog post'), T('page', 'Page')])
  assert.deepEqual(outline(tree), ['Pages(page)', 'Content collections[Blog posts(post)]'])
})

test('nesting stays shallow: folders deeper than three levels are flattened into their ancestor', () => {
  const s: Structure = { items: [
    { kind: 'group', id: 'l0', title: 'L0', children: [
      { kind: 'group', id: 'l1', title: 'L1', children: [
        { kind: 'group', id: 'l2', title: 'L2', children: [
          { kind: 'type', type: 'a', title: 'A' },
          { kind: 'group', id: 'l3', title: 'L3', children: [{ kind: 'group', id: 'l4', title: 'L4', children: [{ kind: 'type', type: 'b', title: 'B' }] }] },
        ] },
      ] },
    ] },
  ] }
  const tree = typeTree(s, [T('a'), T('b')])
  assert.deepEqual(outline(tree), ['L0[L1[L2[A(a), B(b)]]]'])
  const depth = (nodes: TypeTreeNode[]): number => Math.max(0, ...nodes.map((n) => (n.kind === 'type' ? n.depth : depth(n.children))))
  assert.equal(depth(tree), MAX_CONTAINER_DEPTH)
  const keys = (nodes: TypeTreeNode[]): string[] => nodes.flatMap((n) => [n.key, ...(n.kind === 'type' ? [] : keys(n.children))])
  assert.equal(new Set(keys(tree)).size, keys(tree).length, 'keys are unique')
})

test('dynamic items place their template type under its own title; folders keep their title', () => {
  const tree = typeTree({ items: [
    { kind: 'dynamic', id: 'by-cat', title: 'By category', display: 'folder', source: { taxonomy: 'category' }, child: { kind: 'type', type: 'post', title: '$title', filter: 'category._ref == $value' } },
    { kind: 'dynamic', id: 'by-site', source: { sites: true }, child: { kind: 'type', type: 'page', title: '$title' } },
  ] } as Structure, [T('post', 'Blog post'), T('page', 'Page')])
  assert.deepEqual(outline(tree), ['By category[Blog post(post)]', 'Page(page)'])
})

test('no custom structure: the demo schema grouped by the real generated default, form types under Other types (collapsed)', () => {
  const index = new SchemaIndex(DEMO_SCHEMA)
  const def = defaultStructure(index, { id: 'x', name: 'X', settings: {} } as unknown as Project) as unknown as Structure
  const types = index.documentTypes() as unknown as TypeTreeTypeInfo[]
  const tree = typeTree(def, types)
  assert.deepEqual(treeRows(tree).map((r) => r.type).sort(), types.map((t) => t.name).sort(), 'every type once')
  const other = tree.find((n) => n.kind === 'group' && n.other) as TypeTreeGroupNode
  const formNames = types.filter((t) => t.form?.enabled).map((t) => t.name)
  assert.ok(formNames.length > 0)
  assert.deepEqual([...other.types].sort(), [...formNames].sort(), 'Submissions claims the form types, so they are the other types')
  assert.equal(startsCollapsed(other), true)
})
