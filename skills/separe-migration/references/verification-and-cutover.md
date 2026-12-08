# Verification and cutover

A migration is done when the numbers match, samples look right, references resolve, old URLs redirect and the site runs on Separe. Do these checks against the scratch dataset first, then against production.

## Validation

- Every write returns `validation` per document; collect the invalid ones in the script's summary.
- After the import, the server re-validates the dataset in the background. List what fails (a token with `content:read`):

  ```bash
  curl -s "$SEPARE_URL/p/$SEPARE_PROJECT_ID/v1/data/issues/production" -H "Authorization: Bearer $SEPARE_READ_TOKEN"
  ```

  The Studio dashboard shows the same. Fix by correcting the transform and rerunning, not by hand-editing hundreds of documents.
- A dataset import also reports references to documents missing from the dataset.
- A dry run checks references against what is already written: a dry run of posts reports their terms and authors missing until those are imported for real. Dry-run and run each step in order (terms, people, assets, posts, pages).
- Writes with Markdown bodies return `markdown_flattened` warnings for what stayed text (images, HTML, footnotes, shortcodes; code and tables without a `code`/`table` member). Count them per construct in the report.

## Counts

Compare source counts with Separe per type and status:

```bash
npx separe documents query 'count(*[_type == "post"])'
npx separe documents query 'count(*[_type == "post" && string::startsWith(_id, "drafts.")])' --perspective raw
npx separe documents query 'count(*[_type == "separe.imageAsset"])' --perspective raw
```

The CLI reads `SEPARE_URL`, `SEPARE_PROJECT_ID` and `SEPARE_TOKEN` from `.env.local` or `.env` (or `--url`, `--project`, `--token`); drafts and private datasets need a token with `content:read`.

## References and links

```groq
// documents whose author reference points nowhere
*[_type == "post" && defined(author) && !defined(author->_id)]{ _id, "ref": author._ref }

// links in the body that still point at the old domain (links live in markDefs, not in the text)
*[_type == "post" && count(body[].markDefs[href match "*old.example.com*"]) > 0]{ _id, title }
```

```bash
npx separe documents query '*[_type == "post" && count(body[].markDefs[href match "*old.example.com*"]) > 0]{ _id, title }' --perspective raw
```

## Images

An image is described when the field has its own `alt` or its asset has `altText` (the field inherits it). Count the ones with neither:

```groq
count(*[_type == "post" && defined(mainImage) && !defined(mainImage.alt) && !defined(mainImage.asset->altText)])
```

The asset list filters the library directly (`content:read`): images without alt text, and files no document uses. MCP `list_assets { "alt": "missing" }` and `{ "usage": "unused" }` do the same.

```bash
npx separe api GET '/p/{project}/v1/assets/production?alt=missing'
npx separe api GET '/p/{project}/v1/assets/production?usage=unused'
```

## Samples

Open ten documents of every type in the Studio (or `npx separe documents get <id>`), including the longest, the oldest, one per language and one with every optional field. Compare with the source page side by side: headings, lists, links, images, embeds, special characters.

## Redirects

Old URLs must keep working. Build a CSV (`from,to,status`) from each document's `legacyUrl` and its new path, and import it (`content:publish`), dry run first:

```bash
curl -X POST "$SEPARE_URL/v1/projects/$SEPARE_PROJECT_ID/redirects/production/import" \
  -H "Authorization: Bearer $SEPARE_MIGRATION_TOKEN" -H 'Content-Type: application/json' \
  -d "{ \"csv\": $(jq -Rs . < migration/out/redirects.csv), \"mode\": \"merge\", \"dryRun\": true }"
```

- Redirects are all or nothing; the response lists `created`, `updated`, `unchanged`, `errors` and `warnings`. Loops fail with `redirect_loop`; point chains at the final URL.
- `mode: "replace"` deletes manual redirects that are not in the input: only with the user's agreement.
- The website must apply the redirects (Next.js: the routing proxy; other stacks: read them from the routes API). See [URLs and routing: redirect manager](../../../docs/guides/urls-and-routing.md#redirect-manager).
- A `from` with a query (`/?p=123`) matches only that query, never the bare path.
- After a promote, the staging dataset's redirects are in production too (merged; conflicts are listed in the promote result).

## Every old URL

Resolve every URL of the inventory against the new routes, before the switch. Each must answer `200` or a redirect (`301`, `302`, `307`, `308`); a `404` is a lost page. The resolver answers HTTP 200 with the outcome in `status`:

```bash
while read -r url; do
  path=$(printf '/%s' "${url#*://*/}" | jq -sRr @uri)
  status=$(npx separe api GET "/p/{project}/v1/routes/production/resolve?path=$path" | jq -r .status)
  echo "$status $url"
done < migration/raw/legacy-urls.txt | grep -Ev '^(200|30[1278]) '
```

Over MCP: `resolve_route { "path": "/?p=123" }`. Once the new site is live, check a sample with `curl -I` too.

## The dataset freeze

A frozen dataset is read-only for everyone: every write answers `409 dataset_frozen`, imports included (archive imports, the document import, the CSV and upsert routes, mutations, uploads and redirects). Reads and the website keep working. An admin freezes and unfreezes it in the Studio (**Settings › Data › Datasets ›** the dataset **› Freeze…**) or over HTTP:

```bash
npx separe api PATCH datasets/migration --data '{ "frozen": true, "note": "Checking the import" }'
npx separe api PATCH datasets/migration --data '{ "frozen": false }'
```

- An import does not freeze anything itself: an archive import writes each dataset in one transaction. Before an import or a delta run, check that the dataset is writable: `dataset.frozen` is `null` in `npx separe api GET datasets/migration`.
- Promote, restore and migrations (`separe-server migration run`, also with `--url`) freeze the datasets they rewrite while they run; other writers get `409 dataset_frozen` with a hint to retry. With `--url` the token needs `admin`, and the freeze ends when the run ends, fails or is interrupted.
- Freeze to check a finished import without edits landing in between, and as the content freeze on the Separe side at cutover. Unfreeze before the next run.
- Over MCP, the server skill `separe-admin` freezes and unfreezes with its dataset tool.

Guide: [Datasets: freeze a dataset](../../../docs/guides/datasets.md#freeze-a-dataset).

## Cutover

1. **Freeze or delta.** Either freeze editing in the old system, or plan a delta run: rerun extraction for items changed since the first run and import with `createOrReplace` (archive imports skip ids that are already there: `--conflict skip`, the default; `--conflict overwrite` replaces them) so new and changed items arrive.
2. **Final run** against production (unfrozen); verify counts again. Then freeze the dataset if nobody may edit during the switch ([The dataset freeze](#the-dataset-freeze)).
3. **Snapshot.** Ask an admin to take a snapshot before the switch (Studio **Settings › Data**, or `npx separe-server backup create` on the server), so the state at cutover can be restored.
4. **Switch the site** to read from Separe, with webhooks for revalidation (client skill `separe-best-practices`).
5. **Check** the live site: home page, a sample of each type, search, forms, sitemap, old URLs.
6. **Hand over:** invite editors, tell them what changed, keep the old system read-only for a while.

## Report to the user

- Counts per type (source, imported, skipped, failed) and the reasons for skips.
- Validation issues left, with the plan to fix them.
- What was not migrated (custom components, shortcodes, comments, user accounts, revision history) and why.
- Redirect count and the spot checks done.
