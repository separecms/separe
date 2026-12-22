### Added
- **AI visibility and Share images are parts of this plugin** (`seo.ai`, `seo.images`), next to Search (`seo.search`). Each has its own switch. Share images stays off until a project turns it on.
- The Next.js helper has `llmsTxt`, `llmsFullTxt`, `markdown`, `reportHit` and `markdownRewrite`.
- `?only=ai` on the robots routes returns the rules for AI crawlers alone.

### Changed
- One builder writes robots.txt, with the rules of Search and of the AI crawlers.
- The options of AI visibility and Share images have names of their own where they clashed: `llmsSiteName`, `aiTraining`, `aiSearch`, `cardSiteName`, `cardTypes`.
