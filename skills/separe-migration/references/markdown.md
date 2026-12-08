# From Markdown files

Static sites (Astro content collections, Hugo, Jekyll, Eleventy, Docusaurus, Next.js with MDX) keep content as Markdown or MDX files with YAML frontmatter. A short script with the `separe` SDK reads the files and sends each one as a document. The server does the hardest part itself: a Markdown string written to a Portable Text field is converted to blocks on write.

Guide: [Migrating from Markdown and static site generators](../../../docs/guides/migrating/markdown.md). Reference: [Mutations and actions: input normalization](../../../docs/reference/mutations-and-actions.md#input-normalization), [Schema reference: block](../../../docs/reference/schema/media-and-rich-text.md#block-portable-text).

## What the server converts

| Markdown | Portable Text |
|---|---|
| `#` to `######` headings; a line underlined with `===` or `---` | blocks with style `h1` to `h6` |
| `> quote` | style `blockquote` |
| `-`, `*`, `+` and `1.` lists, nested by indentation | `listItem: 'bullet' \| 'number'` with `level` |
| `- [ ] task`, `- [x] done` | `listItem: 'todo'` with `checked` |
| `---` (`* * *`, `___`) on its own line | a `divider` block, where the field holds one |
| fenced code (` ``` ` or `~~~`, with a language) | a `code` block, where the field holds one; else one code-marked paragraph that keeps its line breaks |
| a pipe table (`\| a \| b \|` with a `\|---\|` line) | a `table` block with the header row, where the field holds one; else lines of text |
| `> [!NOTE]` (`INFO`, `TIP`, `WARNING`, `CAUTION` …) and its `>` lines | a `callout` block (`tone`, `text`), where the field holds one |
| `<details><summary>Title</summary>…</details>` | a `toggle` block (`title`, `body`), where the field holds one |
| `<details><summary><h2>Title</h2></summary>…</details>` | a toggle heading: a heading with `toggle: true`, the content after it |
| `$$` lines around TeX | an `equation` block (`latex`), where the field holds one |
| `<div class="columns">` with a `<div class="column">` per column | a `columns` block (2 to 4), where the field holds one |
| `[button: Label](https://…)` on its own line | a `button` block (`label`, `link`, `style`), where the field holds one |
| `**bold**`, `__bold__` | `strong` |
| `*italic*`, `_italic_` | `em` |
| `` `code` `` | `code` |
| `~~strike~~` | `strike-through` |
| `[text](https://…)`, `<https://…>` | a `link` annotation with `href` |
| blank-line separated paragraphs | style `normal` |

Not converted, and arriving as plain paragraph text if you send them: images (`![alt](https://…)` or a relative path), raw HTML, footnotes, link reference definitions, shortcodes, MDX components and imports. The write reports each one, and code, tables and rules the field has no block for, as a `markdown_flattened` warning in `validation[].warnings` (`path` of the block, `received` the construct, a `hint`), dry runs included; collect them in the script's summary. Split those out in the script, into built-in blocks where one exists: an image member, `code` (`{ _type: 'code', language, code }`), `table` (`{ _type: 'table', rows: [{ _type: 'tableRow', cells: ['…'] }] }`), `gallery`, `embed` and `video`. List them in the body field's `of`, for example `[{ type: 'block' }, { type: 'image', name: 'inlineImage' }, { type: 'code' }, { type: 'table' }]` ([Schema reference: article blocks](../../../docs/reference/schema/media-and-rich-text.md#gallery-code-and-table)).

Check the schema allows what you send: a block member's `options.styles` and `options.lists` limit styles (defaults: `normal`, `h1`-`h4`, `blockquote`; `bullet`, `number`, `todo`). Map `h5`/`h6` to `h4` or extend the styles.

## The script

```ts
// migration/import-markdown.ts
import { readFileSync, readdirSync } from 'node:fs'
import { join, basename, dirname, resolve } from 'node:path'
import { createClient } from 'separe'

const client = createClient({ apiHost: process.env.SEPARE_URL!, projectId: process.env.SEPARE_PROJECT_ID!,
  dataset: process.env.SEPARE_DATASET ?? 'production', token: process.env.SEPARE_MIGRATION_TOKEN! })

const dir = 'src/content/blog'
// every Markdown file in the folder and its subfolders (Hugo page bundles, nested collections)
const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /\.mdx?$/.test(f))

/** Minimal frontmatter split; use a YAML parser (for example the yaml package) for nested values. */
function parse(text: string) {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text)
  const data: Record<string, string> = {}
  for (const line of (m?.[1] ?? '').split('\n')) { const kv = /^(\w+):\s*(.*)$/.exec(line); if (kv) data[kv[1]] = kv[2].replace(/^["']|["']$/g, '') }
  return { data, body: m ? m[2] : text }
}

const tx = client.transaction()
for (const file of files) {
  const { data, body } = parse(readFileSync(join(dir, file), 'utf8'))
  const name = basename(file).replace(/\.mdx?$/, '')
  const slug = data.slug ?? (name === 'index' || name === '_index' ? basename(dirname(file)) : name) // a page bundle takes its folder's name
  tx.createOrReplace({
    _id: `post-${slug}`,
    _type: 'post',
    title: data.title,
    slug,
    publishedAt: data.date ? new Date(data.date).toISOString() : undefined,
    excerpt: data.description,
    categories: data.tags ? data.tags.replace(/[[\]]/g, '').split(',').map((t) => t.trim()) : [],
    body: await toBody(body, dirname(resolve(dir, file))),
  })
}
const res = await tx.commit({ dryRun: process.env.DRY_RUN === '1' })
console.log(res.results.length, 'written;', res.validation.filter((v) => !v.valid).length, 'invalid')
```

- Batch large collections (at most 1000 mutations per transaction; 100-500 is easier to debug).
- `categories` as slugs or codes works when the field references a taxonomy; otherwise create the referenced documents first.
- Frontmatter `draft: true` maps to a `drafts.post-<slug>` id.

## Images and other non-text parts

Send the text as Markdown and the rest as explicit blocks. A body field can mix Markdown strings and blocks in one array:

```ts
async function toBody(md: string, baseDir: string) {
  const out: unknown[] = []
  let text: string[] = []
  const flush = () => { if (text.length) { out.push(text.join('\n')); text = [] } }
  const lines = md.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const img = /^!\[([^\]]*)\]\(<?([^)\s>]+)>?(?:\s+["'(](.*?)["')])?\)\s*$/.exec(lines[i]) // ![alt](path) or ![alt](path "title")
    if (img) {
      flush()
      const asset = await client.assets.upload('image', readFileSync(resolve(baseDir, img[2])), { filename: basename(img[2]), altText: img[1], title: img[3] })
      out.push({ _type: 'inlineImage', asset: asset._id, alt: img[1] }) // the image member's name in your schema
      continue
    }
    if (lines[i].startsWith('```')) {
      flush()
      const language = lines[i].slice(3).trim()
      const code: string[] = []
      while (++i < lines.length && !lines[i].startsWith('```')) code.push(lines[i])
      out.push({ _type: 'code', language, code: code.join('\n') }) // the built-in code block
      continue
    }
    text.push(lines[i])
  }
  flush()
  return out
}
```

`asset: '<asset id>'` on an image member is normalized to a reference. Remote image URLs: let the server fetch them with `POST /p/<project>/v1/assets/import/<dataset>` ([import-scripts](import-scripts.md#assets)).

## MDX

MDX components (`<Callout type="warning">…</Callout>`, `<YouTube id="…" />`) have no Markdown equivalent. For each component used, declare a custom object member in the body field (`callout`, `embed`) and map the component's props to its fields in the script. Report components the mapping does not know instead of dropping them.

## Localized collections

- One folder per language (`blog/en/hello.md`, `blog/de/hallo.md`) maps to document-level i18n: `_lang` from the folder, `_translationOf` on each translation pointing at the source language's id. Pair files by a shared frontmatter key (`translationKey`) or by slug.
- Short content with all languages in one file (title_en, title_de) maps to `localized: true` fields: `title: { en: …, de: … }`.

## After the import

- The site switches from reading files to querying Separe (client skill `separe-best-practices`). Keep the old URL structure, or import redirects ([verification-and-cutover](verification-and-cutover.md#redirects)).
- Remove the Markdown files from the repository only after the user agrees and the content is verified.
