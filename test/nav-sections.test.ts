// 2026-11-16 (owner): the project sidebar in sections (admin/src/lib/nav-sections.ts): Content, Work, Insights and
// Developer, in that order; plugin tools pick theirs with `section`, unknown or missing ones go to Developer; empty
// sections are left out; the open state per section falls back to each section's default.
// TES-517 (C1): a tool with `parent` is a tab of that tool's page, not a sidebar entry. SEO is one
// entry (Insights) with the tabs Audit, Search insights, AI visibility and Share images; "SEO & AI" is gone.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { groupNav, NAV_SECTIONS, navSectionOf, parentTool, PLUGIN_TOOL_ORDER, sectionsOpen, toolKey, toolTabs, topTools, type NavSectionId } from '../admin/src/lib/nav-sections.ts'

const core = (id: string, section: NavSectionId) => ({ id, section })
const plugin = (p: string, name: string, section?: unknown, parent?: string) => ({ plugin: p, name, section, ...(parent ? { parent } : {}) })
type Item = { id?: string; plugin?: string; name?: string }
const ids = (groups: { section: { id: string }; items: Item[] }[]) => groups.map((g) => [g.section.id, g.items.map((x) => (x.plugin ? `${x.plugin}/${x.name}` : x.id))])

test('the sections, in sidebar order, with quiet labels', () => {
  assert.deepEqual(NAV_SECTIONS.map((s) => s.id), ['content', 'work', 'insights', 'developer'])
  assert.deepEqual(NAV_SECTIONS.map((s) => s.label), ['Content', 'Work', 'Insights', 'Developer'])
})

// The built-in SEO family as the Studio modules declare it (loaded in any order).
const SEO_FAMILY = [plugin('og', 'share-images', 'insights', 'seo/seo'), plugin('geo', 'geo', 'insights', 'seo/seo'), plugin('seo-insights', 'insights', 'insights', 'seo/seo'), plugin('seo', 'seo', 'insights')]

test('groupNav with topTools: the owner\'s layout with every built-in tool and plugin', () => {
  const tools = [core('content', 'content'), core('media', 'content'), core('releases', 'content'), core('translations', 'content'), core('trash', 'content'),
    core('submissions', 'work'), core('tasks', 'work'), core('automations', 'work'), core('analytics', 'insights'), core('activity', 'insights'),
    core('schema', 'developer'), core('query', 'developer')]
  const plugins = SEO_FAMILY
  assert.deepEqual(ids(groupNav(tools, topTools(plugins))), [
    ['content', ['content', 'media', 'releases', 'translations', 'trash']],
    ['work', ['submissions', 'tasks', 'automations']],
    ['insights', ['analytics', 'activity', 'seo/seo']],
    ['developer', ['schema', 'query']],
  ])
})

test('toolTabs: the parent first, then its children in the built-in order, from any tab', () => {
  const tabs = (t: ReturnType<typeof plugin>) => toolTabs(t, SEO_FAMILY).map(toolKey)
  const want = ['seo/seo', 'seo-insights/insights', 'geo/geo', 'og/share-images']
  for (const t of SEO_FAMILY) assert.deepEqual(tabs(t), want, toolKey(t))
  assert.equal(parentTool(SEO_FAMILY[0], SEO_FAMILY), SEO_FAMILY[3])
  assert.equal(parentTool(SEO_FAMILY[3], SEO_FAMILY), null)
  // A third-party tab comes after the built-in ones.
  const more = [...SEO_FAMILY, plugin('acme', 'keywords', undefined, 'seo/seo')]
  assert.deepEqual(toolTabs(more[3], more).map(toolKey), [...want, 'acme/keywords'])
})

test('a child whose parent is not available keeps its own sidebar entry; one level of tabs only', () => {
  // The SEO plugin is off: the three others are top-level tools in their own section.
  const noSeo = SEO_FAMILY.slice(0, 3)
  assert.deepEqual(topTools(noSeo).map(toolKey), ['og/share-images', 'geo/geo', 'seo-insights/insights'])
  assert.deepEqual(toolTabs(noSeo[1], noSeo).map(toolKey), ['geo/geo'], 'no tab bar')
  assert.deepEqual(ids(groupNav([], topTools(noSeo))), [['insights', ['seo-insights/insights', 'geo/geo', 'og/share-images']]])
  // A parent that is itself a tab does not take children; a tool naming itself is no tab.
  const chain = [plugin('a', 'root'), plugin('b', 'mid', undefined, 'a/root'), plugin('c', 'leaf', undefined, 'b/mid'), plugin('d', 'self', undefined, 'd/self')]
  assert.deepEqual(topTools(chain).map(toolKey), ['a/root', 'c/leaf', 'd/self'])
  assert.deepEqual(toolTabs(chain[0], chain).map(toolKey), ['a/root', 'b/mid'])
})

test('groupNav: hidden items leave their section; an empty section disappears', () => {
  // An editor: no schema:write, no automations, no analytics, no activity:read, no SEO plugins.
  const tools = [core('content', 'content'), core('media', 'content'), core('releases', 'content'), core('submissions', 'work'), core('query', 'developer')]
  const g = groupNav(tools, [])
  assert.deepEqual(g.map((x) => x.section.id), ['content', 'work', 'developer'])
  assert.deepEqual(ids(groupNav([core('content', 'content')])), [['content', ['content']]])
  assert.deepEqual(groupNav([], []), [])
})

test('groupNav: plugin sections, the Developer fallback and load order for unknown plugins', () => {
  const plugins = [plugin('acme', 'b', 'insights'), plugin('acme', 'a'), plugin('zeta', 'x', 'marketing'), plugin('zeta', 'y', 42), plugin('ai-assets', 'studio', 'content'), plugin('first', 'z', 'developer'), plugin('old', 'seo', 'seo')]
  assert.deepEqual(ids(groupNav([core('content', 'content'), core('schema', 'developer')], plugins)), [
    ['content', ['content', 'ai-assets/studio']],
    ['insights', ['acme/b']],
    // built-ins first, then plugins in load order (unknown or missing sections, the removed "seo" too, fall back to Developer)
    ['developer', ['schema', 'acme/a', 'zeta/x', 'zeta/y', 'first/z', 'old/seo']],
  ])
})

test('navSectionOf: a known section or Developer', () => {
  for (const s of ['content', 'work', 'insights', 'developer']) assert.equal(navSectionOf(s), s)
  for (const v of [undefined, null, '', 'seo', 'SEO', 'marketing', 3, {}]) assert.equal(navSectionOf(v), 'developer')
})

test('sectionsOpen: stored booleans win, the rest uses the defaults (Developer starts collapsed)', () => {
  assert.deepEqual(sectionsOpen(null), { content: true, work: true, insights: true, developer: false })
  assert.deepEqual(sectionsOpen({ developer: true, seo: false, extra: true, work: 'no' }), { content: true, work: true, insights: true, developer: true })
  assert.deepEqual(sectionsOpen([true]), sectionsOpen(undefined))
  assert.deepEqual(sectionsOpen('broken'), sectionsOpen(undefined))
})

test('the built-in plugins set the section and the parent their tools sit in', () => {
  const want: Record<string, [string, string | null]> = { seo: ['insights', null], 'seo-insights': ['insights', 'seo/seo'], geo: ['insights', 'seo/seo'], og: ['insights', 'seo/seo'], 'ai-assets': ['content', null] }
  for (const [name, [section, parent]] of Object.entries(want)) {
    const src = readFileSync(new URL(`../plugins/${name}/studio/index.js`, import.meta.url), 'utf8')
    const tools = /tools:\s*\[\{([^}]*)\}\]/.exec(src)?.[1] ?? ''
    assert.match(tools, new RegExp(`section: '${section}'`), name)
    if (parent) assert.match(tools, new RegExp(`parent: '${parent}'`), name)
    else assert.doesNotMatch(tools, /parent:/, name)
  }
  assert.match(readFileSync(new URL('../plugins/seo/studio/index.js', import.meta.url), 'utf8'), /tabTitle: 'Audit'/)
  // Every entry of the order names a real plugin tool.
  for (const key of PLUGIN_TOOL_ORDER) assert.ok(Object.keys(want).includes(key.split('/')[0]), key)
})
