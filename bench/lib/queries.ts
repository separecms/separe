// The GROQ queries of the benchmarks (bench/groq.ts, bench/memory.ts): the hot paths of a site and the Studio on a
// generated dataset (bench/generate.ts). Params come from the dataset's samples.
import type { BenchInfo } from '../generate.ts'

export interface GroqCase { name: string; query: string; params?: Record<string, unknown> }

export function groqQueries(info: Pick<BenchInfo, 'samples'>): GroqCase[] {
  return [
    { name: 'type+field eq', query: '*[_type == "post" && slug.current == $slug][0]{_id, title}', params: { slug: info.samples.postSlugs[7] } },
    { name: 'type+range filter', query: '*[_type == "product" && price > 100 && stock > 0][0...20]{_id, price}' },
    { name: 'order+slice', query: '*[_type == "post"] | order(publishedAt desc)[0...20]{_id, title}' },
    { name: 'order+slice deep', query: '*[_type == "post"] | order(publishedAt desc)[5000...5020]{_id, title}' },
    { name: 'order by 2 keys', query: '*[_type == "product"] | order(price desc, _id asc)[0...20]{_id, price}' },
    { name: 'references() type', query: '*[_type == "post" && references($id)]{_id}', params: { id: 'author-3' } },
    { name: 'references() count', query: 'count(*[references($id)])', params: { id: 'category-3' } },
    { name: 'match + order', query: '*[_type == "post" && title.en match $q] | order(publishedAt desc)[0...20]{_id, title}', params: { q: 'alpha*' } },
    { name: 'match count (full scan)', query: 'count(*[_type == "post" && [title.en, excerpt] match $q])', params: { q: 'zephyr' } },
    // TES-289: unsliced `match` through the token index: a rare term (a post number) and two common terms.
    { name: 'match count (rare term)', query: 'count(*[_type == "post" && [title.en, excerpt] match $q])', params: { q: String(info.samples.postIds[5]).replace(/\D/g, '') } },
    { name: 'match count (2 terms)', query: 'count(*[_type == "post" && [title.en, excerpt] match $q])', params: { q: 'zephyr glacier' } },
    { name: 'match 2 fields', query: '*[_type == "post" && [title.en, excerpt] match $q][0...20]{_id}', params: { q: 'zephyr' } },
    { name: 'deref 20 posts', query: '*[_type == "post"] | order(publishedAt desc)[0...20]{_id, "author": author->{name, "avatar": avatar.asset->url}, "categories": categories[]->{title}, "image": mainImage.asset->{url, metadata}}' },
    { name: 'count type+filter', query: 'count(*[_type == "product" && stock > 0])' },
    { name: 'aggregate', query: '{"posts": count(*[_type == "post"]), "inStock": count(*[_type == "product" && stock > 0]), "avgPrice": math::avg(*[_type == "product"].price)}' },
    { name: 'score()', query: '*[_type == "post" && title.en match $q] | score(title.en match $q, boost(featured == true, 2)) | order(_score desc)[0...10]{_id, _score}', params: { q: 'alpha' } },
    { name: 'geo::distance', query: '*[_type == "product" && geo::distance(geo::latLng(stock, price / 10), geo::latLng(10, 10)) < 1500000][0...20]{_id}' },
    { name: 'untyped field eq', query: '*[slug.current == $slug][0]{_id, _type}', params: { slug: info.samples.postSlugs[9] } },
    { name: 'projection all posts', query: '*[_type == "post"]{_id, title, "slug": slug.current}' },
  ]
}
