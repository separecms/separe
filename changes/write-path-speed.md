Summary:
- Changed: on SQLite, the search index merges its text segments after a run of 32 small writes or a pause of half a second, instead of after every write (about 15 % less CPU per created draft).
- Changed: a publish builds the dataset's public view for webhooks only when a hook reads through a reference (about 20 % less CPU per publish at 50,000 documents).
- Changed: image sizes made ahead start after a pause in writes (two seconds, at most 30), so a run of publishes is not slowed by them.

### Changed

- **Search index upkeep (SQLite):** the background merges of the FTS5 text index run after 32 small writes, or when writes pause for 500 ms, instead of after every write. A merge of many small segments rewrites each row fewer times, and a level never gathers the 64 segments that FTS5 would merge inside a write. The upkeep after a delete for good (every segment merged, so no erased word stays in the pages) runs in the same background loop. A search still finds a document right after its write: the rows are written in the commit, and merges only reorganize the pages.
- **Webhooks:** the webhooks' commit listener builds the public view of the dataset on first use, when a hook's filter or projection follows a reference. Building it scans every document of the dataset, and it ran on every publish.
- **Image sizes made ahead:** after an upload or a publish, the sizes are planned once no write was committed for two seconds, and at the latest 30 seconds after the first image came in. Images that still wait at a shutdown go to the restart journal ([Sizes before the first visitor](docs/guides/images-and-media/delivery.md#sizes-before-the-first-visitor)).
