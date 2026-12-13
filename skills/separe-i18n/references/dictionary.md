# UI strings (the dictionary)

Menu labels, buttons and "{count} items" live in the project dictionary, not in documents. Websites read them with `getDictionary` and `t()` (website code is the client skill `separe-best-practices`, reference `localization`). Guide: [Localization](../../../docs/guides/localization.md#auto-register-strings-from-your-frontend).

## Read and edit

1. `get_dictionary` lists every key with its texts and issues (`missing_translation`, `placeholder_mismatch`); with `lang` it returns the resolved texts for one language.
2. `set_dictionary_entries` with `{ "<key>": { "messages": { "<lang>": "text" } } }` (merges per language; `dryRun: true` first). Keep the default language's `{placeholders}` in every language. Plural texts are objects with the language's forms: `{ "one": "{count} článok", "few": "{count} články", "other": "{count} článkov" }` (`other` is required).
3. Changes are live at once and need `content:publish`; an entry of `null` in `set_dictionary_entries` removes a key (that call needs `confirm: true`).

Strings a website uses but the dictionary lacks can register themselves ([guide](../../../docs/guides/localization.md#auto-register-strings-from-your-frontend)):

- When you can read the website's code, call `register_dictionary_keys` with `files: [{ path, content }]` (JS/TS/JSX/TSX/Astro/Svelte/Vue; the tool finds `t('key', params, 'Fallback')` calls) or with the `keys` you found, `dryRun: true` first. Report the `dynamic` calls it could not read. It creates new keys only and never changes existing ones. In a repository, `i18n: { extract: { paths: ['src'] } }` in `separe.config.ts` makes `npx separe deploy` do the same: `npx separe deploy --only dictionary --dry-run` shows the new keys and the keys the code does not use (never delete them without asking).
- New keys are marked `status: "new"`. `get_dictionary` with `status: "new"` lists them; translate them with `set_dictionary_entries` and send `status: "reviewed"` with the texts once every language is filled.
- A website in development sends missing keys itself with `createMissingKeyReporter` and a token that holds only `dictionary:register`. Never put that token in production settings.

