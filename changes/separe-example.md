## The demo's website in one command

Summary:
- Added: **`npx separe example`** sets up the demo's website (the Next.js example) next to any server with the demo project: it downloads the example of the server's release, creates its tokens, writes `.env.local` and starts it on `localhost:3000`, where Preview shows it.
- Changed: the seed output and Preview's "the website is not running" message in the demo project show the command.

### Added

- `separe example [dir]`, a client command (`npx separe example`, also `separe-server example`). It reads the server's version, downloads the source archive of that release tag from GitHub and extracts only `examples/next-site` and the Blocks kit files it imports (`--ref <tag>` for another tag, `--from <folder>` for a local checkout). It pins `separe` in the copy's `package.json` to the server's exact version, creates the read, browser and forms tokens with the seed's permissions (or takes them with `--read-token`, `--browser-token` and `--forms-token`), adds `http://localhost:3000` to the project's CORS origins when it is missing, writes `.env.local` with mode 600 without printing a token, and runs `npm install` and `npm run dev` (`--no-install`, `--no-start`). `--dry-run` prints the plan, `--json` the plan or the result.
- It finds a credential that may create tokens: an admin token, this machine's data where the server is installed, or the same server's data with `--url`. Errors: `example_not_demo`, `example_needs_admin`, `example_dir_not_empty`, `example_download_failed`, `example_not_found`, `example_install_failed`, and `archive_invalid`, `archive_unsafe`, `archive_too_large` from the archive reader (no paths outside the folder, no links, size caps).
- The Preview check (`POST /v1/projects/:projectId/preview/check`, the MCP tool `check_preview`) returns `demoWebsite: { command, docs }` for a project with the demo's content model, and its "not running" hint names the command.

### Changed

- The Next.js example depends on the published `separe` package. In a checkout, `npm run dev:local` installs the packed `dist/separe` over it first; `scripts/check-next-example.mjs` still typechecks against the checkout's sources. `.env.example` has the demo's webhook secret.
- The seed prints a **Website** line with the command, and creates the website's tokens from the same definition as the command.
- Preview in the demo project shows the command in a copyable block when the website on this computer is not running.
