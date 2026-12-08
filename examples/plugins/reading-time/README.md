# Reading time

Word count and reading time for every document. Editors see "4 min read · 820 words" after the document title as they type. Schemas can warn when a text is too short or too long. Websites can sort and show the reading time with GROQ. Agents get the counts over MCP.

It is also the plugin the [plugin guide](../../../docs/extending/plugins/write-a-plugin.md#tutorial-write-a-plugin) walks through, file by file. Every extension point it uses is in the [plugin API reference](../../../docs/reference/plugin-api.md).

## Turn it on

It is an example in the repository (`examples/plugins/reading-time/`), not a plugin that ships with the server. On your own server:

1. Copy the folder next to your `separe.config.*` and list it: `plugins: ['./plugins/reading-time/index.js']` ([Install a plugin](../../../docs/extending/plugins.md#1-install-it-instance)).
2. Turn it on for the project in **Settings › Modules & plugins**. Its settings (words per minute, counted fields) are then in **Settings › Modules & plugins › Reading time › Configure**, and their defaults in **Server admin › Modules & plugins › Reading time › Configure**.

## Settings

- **Words per minute**: the reading speed. Default 200.
- **Fields to count**: top-level field names, such as `body`. Empty counts every string, text and rich text field.

## What it adds

- **A badge** after the document title in the editor. The tooltip lists the words per field.
- **The validator `reading-time.length`** for a text or rich text field. A localized field is checked per language:

  ```js
  defineField({ name: 'body', type: 'array', of: [{ type: 'block' }],
    validation: [{ plugin: 'reading-time.length', options: { min: 300, max: 2000 }, level: 'warning' }] })
  ```

- **A `readingMinutes` value for GROQ.** Add a number field named `readingMinutes` to a type. The plugin fills it on every save:

  ```js
  defineField({ name: 'readingMinutes', type: 'number', readOnly: true })
  ```

  ```groq
  *[_type == "post"] | order(readingMinutes desc) { title, readingMinutes }
  ```

- **The route** `GET /plugins/reading-time/:pid/documents/:id`, with `content:read`:

  ```text
  → { id, type, words, minutes, fields: { title: 6, body: 814 }, wordsPerMinute }
  ```

- **The MCP tool** `reading_time_count` (read-only) with the same answer, and the skill `reading-time`.

## Files

```
plugins/reading-time/
  manifest.json      identity, version, compatibility, permissions and the settings
  index.js           the server part: hook, validator, route, MCP tool
  studio/index.js    the Studio part: the badge
  studio/count.js    the counting, shared by the server and the Studio
  skills/            the agent skill
  test/              unit tests (node --test)
  CHANGELOG.md       the plugin's changelog; changes/ holds the entries of the next release
```

## License

AGPL-3.0-only, like the Separe server ([LICENSING.md](../../LICENSING.md)).
