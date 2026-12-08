// TES-019: compile-time checks of query typegen (run by `npm run typecheck`, not by node --test). The golden file
// test/fixtures/typegen/queries.generated.ts augments `separe` with SepareQueries; client.fetch() and
// separeFetch() must return those types for defineQuery() literals, and keep `any`/explicit generics otherwise.
import { createClient, defineQuery } from 'separe'
import { defineLive } from 'separe/next/live'
import { ALL_POSTS, POST_BY_SLUG, SECTIONS, STATS } from './fixtures/typegen/queries.ts'
import type { AllPostsResult, PostBySlugResult, SectionsResult, StatsResult, Post } from './fixtures/typegen/queries.generated.ts'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
const expect = <T extends true>(_?: T) => {}

const client = createClient({ apiHost: 'http://cms.test', projectId: 'p', dataset: 'production' })

export async function checks() {
  const posts = await client.fetch(ALL_POSTS)
  expect<Equal<typeof posts, AllPostsResult>>()
  expect<Equal<typeof posts, Post[]>>()
  const one = await client.fetch(POST_BY_SLUG, { slug: 'x' })
  expect<Equal<typeof one, PostBySlugResult>>()
  const raw = await client.fetch(STATS, {}, { filterResponse: false })
  expect<Equal<typeof raw.result, StatsResult>>()

  const { separeFetch } = defineLive({ client, serverToken: 'read' })
  const sections = await separeFetch({ query: SECTIONS, params: { lang: 'en' } })
  expect<Equal<typeof sections, SectionsResult>>()

  // defineQuery keeps the literal; a query typegen has not seen stays `any`, explicit generics keep working.
  const lit = defineQuery('count(*[_type == "unseen"])')
  expect<Equal<typeof lit, 'count(*[_type == "unseen"])'>>()
  const unseen = await client.fetch(lit)
  expect<Equal<typeof unseen, any>>()
  const explicit = await client.fetch<{ n: number }>('{"n": 1}')
  expect<Equal<typeof explicit, { n: number }>>()
  const dynamic: string = ALL_POSTS
  const loose = await client.fetch(dynamic)
  expect<Equal<typeof loose, any>>()
}
