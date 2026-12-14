Summary:
- Changed: more of what the server keeps in memory follows a write instead of being built again on the next read: views of custom roles, release views, page trees, term hierarchies and translation groups, and a new sorted index for lists of one type sorted by its own fields (the latest posts, the Studio's lists) (TES-757).
- Changed: the SEO plugin's keyphrase check reads only the documents that changed since the last analysis, through the new plugin API `ctx.content.memo`.

### Changed

- **Sorted lists of a type after a write** (TES-757). `*[_type == "post"] | order(publishedAt desc)[0...20]` evaluated the sort keys of every post on each query, and every write sent the next read through all of them again. A list of one type sorted by the document's own fields now uses a sorted index of the view from its second use: it reads the posts in sorted order and stops when the page is full, and a write moves only the changed documents. Sort terms with `->`, parameters, `^`, sub-queries or `now()` sort as before ([GROQ-lite performance notes](docs/reference/groq-lite.md#performance-notes)).
- **More caches follow a write** (TES-757). Built again after every write until now, carried over it now (as the dataset's views and their value, reference and word indexes already were):
  - the views of readers with a type scope (custom roles, scoped tokens) and their counts per type;
  - the views that hide the files of notes;
  - release views, unless the write changed a document the release holds or a document with its own visibility setting;
  - page trees and term hierarchies of types the write did not touch, and translation groups ([How a read is served](docs/self-hosting/performance-and-caching.md#how-a-read-is-served)).
- Measured in process on a copy of the 50,000-document benchmark dataset (`bench/write-views.ts`), back to back on a busy machine, so compare the ratios, not the figures:
  - the latest 20 posts with their references, as the first read after a publish: 5.3 ms → 0.14 ms;
  - a page of the Studio's post list (every post by `_updatedAt`): 6.6 ms → 1.2 ms;
  - with one publish per nine reads, the reads served a second doubled (855 → 1,720 with the delivery queries, 530 → 1,120 with the index reads), and what each write costs the reads after it fell from 3.7 ms to 0.25 ms and from 11.6 ms to 2.3 ms.

### Added

- **`ctx.content.memo(key, compute, { perspective? })`** in the plugin API: a value computed from content, kept with the caller's view of the dataset (readers who see different documents never share one). After writes, `compute` gets the previous value and the ids of the documents that changed, to update it ([Plugin context](docs/reference/plugin-api/context.md#ctxcontentmemo)).
- `bench/write-views.ts --reads indexes`: what a write costs the reads that use the carried indexes (a reference, a word, a sorted list, a slug), with the same reads on views built from scratch for comparison; `--reads seo` measures the SEO plugin's keyphrase list.
