# Import scripts

Patterns for the transform-and-import step with the `separe` SDK. Everything goes through the HTTP API, so validation, history, references and webhooks behave as for any write. SDK reference: [SDK](../../../docs/reference/sdk.md); write API: [Mutations and actions](../../../docs/reference/mutations-and-actions.md).

## The client

```ts
// migration/client.ts
import { createClient } from 'separe'

export const client = createClient({
  apiHost: process.env.SEPARE_URL!,          // https://cms.example.com
  projectId: process.env.SEPARE_PROJECT_ID!,
  dataset: process.env.SEPARE_DATASET ?? 'migration', // a scratch dataset first
  token: process.env.SEPARE_MIGRATION_TOKEN!, // Editor role: writes, publishes, uploads
})
```

- Never hard-code the token. The user creates it in the Studio (**Settings › API › Tokens**) and puts it in `.env.local`.
- A scratch dataset (`migration`) keeps the first runs away from production; an admin creates it in the Studio (**Settings › Data**), and an admin moves the result later with a promote (`npx separe-server dataset promote`) or simply reruns the scripts against `production`.

## Batched transactions

```ts
import { readFileSync } from 'node:fs'
import { client } from './client.ts'

const docs = readFileSync('migration/out/posts.ndjson', 'utf8').trim().split('\n').map((l) => JSON.parse(l))
const BATCH = 200 // at most 1000 mutations per request

for (let i = 0; i < docs.length; i += BATCH) {
  const batch = docs.slice(i, i + BATCH)
  const tx = client.transaction()
  for (const doc of batch) tx.createOrReplace(doc)
  const res = await tx.commit({ transactionId: `import-posts-${i / BATCH}`, dryRun: process.env.DRY_RUN === '1' })
  const invalid = res.validation.filter((v) => !v.valid)
  console.log(`batch ${i / BATCH}: ${res.results.length} written, ${invalid.length} invalid`)
  for (const v of invalid) console.log(v.id, JSON.stringify(v.errors))
}
```

- One transaction is all or nothing; a failed batch writes nothing. Keep batches small enough to fix by hand (100-500).
- `transactionId` makes a retried batch idempotent (`409 transaction_exists` when it already ran); drop it when you deliberately rerun after changing the transform.
- `dryRun: true` validates everything and saves nothing.
- `validation` lists each written document; draft errors do not fail the write, but an invalid published document does.

| Need | Method |
|---|---|
| Migration owns the document | `tx.createOrReplace(doc)` |
| Create once, never overwrite editor changes | `tx.createIfNotExists(doc)` |
| Fill a field on existing documents | `tx.patch(id, (p) => p.setIfMissing({ legacyId: '…' }))` |
| Remove documents of a failed run | `client.delete({ query: '*[_type == "post" && defined(legacyId)]' })` (dry run first) |

## Documents as plain values

Writes accept loose input and normalize it by the schema ([Input normalization](../../../docs/reference/mutations-and-actions.md#input-normalization)):

```ts
const doc = {
  _id: `post-${src.id}`,
  _type: 'post',
  title: src.title,                       // localized field: a plain string goes to the default locale
  slug: src.slug,                         // becomes { _type: 'slug', current }
  publishedAt: src.date,                  // any ISO datetime, stored in UTC
  author: `person-${src.authorId}`,       // becomes a reference
  categories: src.categorySlugs,          // taxonomy references accept term ids, codes or slugs
  mainImage: assetIds.get(src.imageUrl),  // an image asset id becomes an image value
  body: src.markdown,                     // Markdown becomes Portable Text
  legacyUrl: src.url,                     // keep the old URL for redirects and QA (declare the field)
}
```

Array items get `_key`s generated when missing. Fields the schema does not declare are kept but reported as `unknown_field`: declare migration fields such as `legacyUrl` (hidden if editors should not see them) or drop them.

## Assets

```ts
import { readFileSync } from 'node:fs'
const asset = await client.assets.upload('image', readFileSync('migration/raw/media/team.jpg'), { filename: 'team.jpg', altText: 'The team in the office' })
assetIds.set(oldUrl, asset._id) // image-<sha1>-<w>x<h>-<ext>
```

Or let the server fetch a public URL (`assets:write`):

```bash
curl -X POST "$SEPARE_URL/p/$SEPARE_PROJECT_ID/v1/assets/import/production" \
  -H "Authorization: Bearer $SEPARE_MIGRATION_TOKEN" -H 'Content-Type: application/json' \
  -d '{ "url": "https://old.example.com/wp-content/uploads/team.jpg", "altText": "The team in the office" }'
```

Persist the URL-to-asset-id map (`migration/out/assets.json`) so reruns skip uploads.

## Bulk fixes after import: `defineMigration`

For changes to documents already in Separe (split a field, convert a shape, fill a default), write a migration module with `separe/migrate`. It runs as a server command (`@separecms/server`), locally or against a running server with an admin token:

```js
// migration/2026-11-fill-excerpt.js
import { defineMigration, at, setIfMissing } from 'separe/migrate'

export default defineMigration({
  title: 'Fill post.excerpt from the first paragraph',
  documentTypes: ['post'],
  filter: '!defined(excerpt)',
  migrate: {
    document(doc) {
      const first = (doc.body ?? []).find((b) => b._type === 'block')
      const text = first?.children?.map((c) => c.text).join('') ?? ''
      return text ? at('excerpt', setIfMissing(text.slice(0, 280))) : undefined
    },
  },
})
```

```bash
npx separe-server migration run migration/2026-11-fill-excerpt.js --url https://cms.example.com --project a1b2c3d4 --dataset production --token "$SEPARE_ADMIN_TOKEN" --dry-run
```

The runner reads drafts too, guards each patch with `ifRevisionID`, takes a snapshot, and sends up to 1000 mutations per transaction ([Migrations as code](../../../docs/self-hosting/backups-and-migration.md#9-migrations-as-code)).

## Checklist for a script

- [ ] Reads from the on-disk snapshot, not the live source.
- [ ] Deterministic ids; reruns converge.
- [ ] Dry-run mode; scratch dataset first.
- [ ] Logs skipped items with reasons and prints a summary.
- [ ] No token or secret in the repository.
