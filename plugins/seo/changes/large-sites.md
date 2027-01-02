### Changed
- **The sitemap of a large site is built in steps and reads only what changed.** After a publish on a site with 50,000 pages the next sitemap took 2.1 s and every other request waited for it; it takes 0.6 s and the longest wait is 0.2 s. The first one after a start takes half the time.
- **The analysis asks the server which documents share a focus keyphrase.** The Studio loaded every keyphrase of the project with each document it opened (about 800 KB at 10,000 keyphrases). `GET /context` answers `keyphrase` and only the documents that have the same one; `GET /keyphrases` takes `?keyphrase=&id=`.
- The Google News sitemap looks at the date of an article first and reads only those of the last two days in full.
