Summary:
- CLI: every command's `--help` has the same page in both CLIs: a title, then Usage, Options, Examples and Target (what the command talks to).
- CLI: `seed` prints its summary in sections (Sign in, Demo content, Website, Tokens), and `init` shows each step of the setup with its status.

### Added

- **One help page for every command** (TES-814). `separe <command> --help` and `separe-server <command> --help` print the same layout for each command:
  - the title and a short description;
  - **Usage**: each form of the command with what it does;
  - **Options**: the flags in two columns;
  - **Examples**: commands to copy;
  - **Target**: the server it talks to and where `--url`, `--project` and `--token` come from, or this machine's data directory.

  The pages are data in one place per CLI (`sdk/cli/help-pages.ts` for the client commands, `src/cli/help-pages.ts` for the server-only ones), drawn by one renderer. The client CLI shows only what `separe` runs. A test checks that every command has a page, the order of its sections, that it fits 60 to 110 columns, and that every flag it names exists ([CLI reference § Help pages](../docs/reference/cli.md#help-pages)).
- **Progress lines for `init`**: on a terminal, writing the files, creating the admin and the project, writing `.env`, the connection tests and the coding agents' setup each show a spinner, then one line with the result.

### Changed

- **The `seed` summary** is in four sections: **Sign in** (Studio, logins, organizations), **Demo content** (analytics, activity, security, media, schema, images), **Website** (sites, the public query, the Next.js example) and **Tokens** (each secret with what it may do on the line below). One value column for the whole summary; `--organization` prints the same layout.
- **`init`'s summary**: the admin, the password, the project, the schema and the Studio address are label rows under **Instance**; warnings are plain text after the `!`.
- **Headings and indentation**: every heading of a report stands alone on its line, every line under it is indented two columns.
- **URLs in colour** are whole when they contain quotes or brackets (the public query of the seed summary) and are coloured once when text is printed twice through the colour layer.
