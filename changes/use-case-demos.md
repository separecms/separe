Summary:
- The demo organization has eight use-case projects next to the Demo site: a company website, a news magazine, product docs, a team wiki, an agent knowledge base, a careers site, shop content and real estate, each with its own schema, content, desk, views and team.

### Added

- **Use-case projects in the demo.** `separe demo` (and `npm run demo`) creates, next to the Demo site, one project per use case on separe.dev: Company website, News magazine, Product docs, Team wiki, Agent knowledge base, Careers site, Shop content and Real estate. Each has the schema of its use-case page (the same type and field names), realistic content for an invented customer, drafts, scheduled releases or dates, a desk structure, saved views, demo people as members, comments and an inbox item, and only the modules it needs. The team wiki and the agent knowledge base are private. What each holds: [What the demo shows](docs/getting-started/demo/what-the-demo-shows.md#the-use-case-projects).
- **`demo --organization` and `--refresh` cover them.** The use-case projects are created in the new organization too, and `--refresh` (with `--dry-run`) brings each to the current demo content the way it does the Demo site, keeping form submissions and documents made by hand. A use-case project the organization lacks is created. `--json` lists them under `useCases`.
