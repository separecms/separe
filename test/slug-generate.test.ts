// TES-750: a slug generated from a title in any script keeps its letters; Latin titles give the slugs they gave before.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openDatabase } from '../src/store/sqlite/db.ts'
import { AdminStore } from '../src/store/sqlite/admin-store.ts'
import { SqliteContentStore } from '../src/store/sqlite/content-store.ts'
import { SchemaService } from '../src/schema/service.ts'
import { ContentService, type Ctx } from '../src/content/service.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { contentSlug, contentSlugBase, slugify, SLUG_RE } from '../src/lib/text.ts'
import { contentSlug as studioContentSlug, slugify as studioSlugify } from '../admin/src/lib/slug.ts'
import { slugKey } from '../src/taxonomy/resolve.ts'

/** The ASCII generator of 0.141.0 (src/lib/text.ts slugify), written out so a change to either side is caught. */
const ascii = (s: string, max = 96) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '')

const LATIN = [
  'Hello World', 'Hello Wörld', 'Café au lait', 'Crème brûlée & co.', 'Žluťoučký kůň úpěl ďábelské ódy', 'Čerešňa, ľalia a ťava',
  'Zażółć gęślą jaźń', 'Straße und Ørsted', 'Æsir og Œuvre', 'Đặng Tiếng Việt', 'İstanbul ve Iğdır', 'São João', 'Ångström',
  'ﬁnal ＡＢＣ １２３', '½ price — today!', "Don't stop: 2026/12/08", '  --Already-a-slug--  ', 'snake_case and path/like', 'x́y', 'ŁÓDŹ', 'Þórr',
  'Hello 😀 world', 'Ⅻ chapter', 'a⃝ b', '#1 – the “best” of ‘all’',
]

test('Latin titles give the same slug as before (server and Studio)', () => {
  for (const t of LATIN) {
    assert.equal(contentSlug(t), ascii(t), t)
    assert.equal(slugify(t), ascii(t), `${t}: slugify stays ASCII`)
    assert.equal(studioContentSlug(t), ascii(t), `${t} (Studio)`)
  }
  // Every letter of Latin-1 Supplement and Latin Extended-A/B and Additional, in a word, upper and lower case.
  const ranges: [number, number][] = [[0xc0, 0x24f], [0x1e00, 0x1eff]]
  for (const [a, b] of ranges) for (let c = a; c <= b; c++) {
    const ch = String.fromCodePoint(c)
    if (!/\p{L}/u.test(ch)) continue
    for (const t of [`ab${ch}cd`, `Ab ${ch.toUpperCase()} 9`]) assert.equal(contentSlug(t), ascii(t), `U+${c.toString(16)} in ${JSON.stringify(t)}`)
  }
})

test('titles in other scripts keep their letters, NFC and lower-cased; the result is a valid slug', () => {
  const cases: [string, string][] = [
    ['Привет, мир!', 'привет-мир'], ['Йога и ёж', 'йога-и-ёж'], ['Ελληνικά νέα', 'ελληνικά-νέα'], ['ΟΔΟΣ', 'οδος'],
    ['हिन्दी समाचार', 'हिन्दी-समाचार'], ['日本語のタイトル', '日本語のタイトル'], ['مرحبا بالعالم', 'مرحبا-بالعالم'], ['שלום עולם', 'שלום-עולם'],
    ['Café Ελλάς', 'cafe-ελλάς'], ['Новости 2026', 'новости-2026'], ['Київ — Львів', 'київ-львів'], ['한국어 제목', '한국어-제목'],
  ]
  for (const [title, slug] of cases) {
    assert.equal(contentSlug(title), slug.normalize('NFC'), title)
    assert.equal(studioContentSlug(title), slug.normalize('NFC'), `${title} (Studio)`)
    assert.ok(SLUG_RE.test(contentSlug(title)), `${title} → ${contentSlug(title)} is a valid slug`)
    assert.equal(contentSlug(title.normalize('NFD')), contentSlug(title), `${title}: NFD input gives the same slug`)
  }
  // The cut never splits a character in two (UTF-16 units, as maxLength counts) and leaves no dash.
  assert.equal(contentSlug('𠀀𠀁 𠀂', 3), '𠀀')
  assert.equal(contentSlug('абв где', 4), 'абв')
  // Server and Studio agree on anything; the generated slug is valid or empty.
  for (const t of [...LATIN, ...cases.map((c) => c[0]), '', '—', '́abc', 'a‍b', 'x_y/z']) {
    assert.equal(studioContentSlug(t), contentSlug(t), JSON.stringify(t))
    assert.equal(studioSlugify(t), slugify(t), JSON.stringify(t))
    const s = contentSlug(t)
    assert.ok(s === '' || SLUG_RE.test(s), `${JSON.stringify(t)} → ${s}`)
  }
  assert.equal(contentSlugBase('Привет мир'), slugKey('Привет мир'), 'term titles match by the same slug')
})

test('a document created from a Cyrillic or Greek title gets a slug of its letters; a Latin one the same as before', () => {
  const db = openDatabase(':memory:')
  const admin = new AdminStore(db)
  const user = admin.createUser({ email: 'a@b.c', passwordHash: 'x', isInstanceAdmin: true })
  const project = admin.createProject({ name: 'T', ownerId: user.id, settings: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'ru', title: 'Russian' }], defaultLanguage: 'en' } as never } })
  const schemas = new SchemaService(admin)
  const content = new ContentService(new SqliteContentStore(db), admin, schemas)
  schemas.save(project.id, { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug', options: { source: 'title' } }] },
    { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string', localized: true }, { name: 'slug', type: 'slug', localized: true, options: { source: 'title' } }] },
  ] } as never, { via: 'code', author: user.id })
  const ctx: Ctx = { project: admin.project(project.id)!, ds: admin.dataset(project.id, 'production')!, access: resolveAccess({ kind: 'user', user }, project.id, () => 'owner') }
  content.actions(ctx, [
    { actionType: 'create', type: 'post', id: 'ru', attributes: { title: 'Привет, мир!' } },
    { actionType: 'create', type: 'post', id: 'el', attributes: { title: 'Καλημέρα κόσμε' } },
    { actionType: 'create', type: 'post', id: 'sk', attributes: { title: 'Žltá čerešňa' } },
    { actionType: 'create', type: 'page', id: 'pg', attributes: { title: { en: 'About us', ru: 'О нас' } } },
  ])
  const slug = (id: string) => (content.getDocuments(ctx.ds, [`drafts.${id}`])[0] as any).slug
  assert.equal(slug('ru').current, 'привет-мир')
  assert.equal(slug('el').current, 'καλημέρα-κόσμε')
  assert.equal(slug('sk').current, 'zlta-ceresna')
  assert.deepEqual(slug('pg'), { en: { _type: 'slug', current: 'about-us' }, ru: { _type: 'slug', current: 'о-нас' } })
})
