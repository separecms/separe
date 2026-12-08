---
updated: 2026-12-08
---

# Migrating from Markdown and static site generators

Move Markdown or MDX files into Separe: Hugo, Jekyll, Astro content collections, Eleventy, Docusaurus or Next.js with MDX. Front matter becomes fields, and the body becomes Portable Text.

A short script with the `separe` SDK reads the files and sends each one as a document. The server does the hardest part: a Markdown string written to a Portable Text field is converted to blocks on write.

Read [Migrating to Separe](README.md) first: it has the plan, the staging dataset, verification and cutover.

**On this page**

- [Where the files are](#where-the-files-are)
- [What maps to what](#what-maps-to-what)
- [What the server converts](#what-the-server-converts)
- [The script](#the-script)
- [Images, code and other parts](#images-code-and-other-parts)
- [MDX components](#mdx-components)
- [Languages](#languages)
- [With an agent](#with-an-agent)
- [Limits](#limits)

## Where the files are

- **Hugo:** `content/<section>/*.md`, or page bundles (`content/posts/hello/index.md` with its images next to it). Front matter is YAML (`---`), TOML (`+++`) or JSON.
- **Jekyll:** `_posts/YYYY-MM-DD-slug.md`. The date and slug come from the file name when the front matter has none. Pages are other `.md` files.
- **Astro:** content collections in `src/content/<collection>/`. The collection's schema in `src/content.config.ts` (or `src/content/config.ts`) lists the fields: map it to a Separe type.
- **Eleventy, Docusaurus:** Markdown files with YAML front matter, in the folders the site's config names.
- **Next.js with MDX:** `.mdx` files, often under `content/` or `app/`, with front matter or an exported `metadata` object.

## What maps to what

- **A folder or collection** → a document type, such as `post`.
- **`title`** → `title`.
- **`slug`, or the file name** → `slug`.
- **`date`** → `publishedAt`, as an ISO date-time.
- **`lastmod`, `updated`** → `updatedAt`.
- **`description`, `summary`** → `excerpt`, or the [`seo` field](../seo.md#the-seo-field)'s description.
- **`tags`, `categories`** → references to a [taxonomy](../taxonomies.md). Writes take term slugs or codes.
- **`author`** → a reference to a `person` document.
- **`image`, `cover`, `featured_image`** → an `image` field, after you upload the file.
- **`draft: true`** → the id `drafts.post-<slug>`.
- **`aliases` (Hugo), `redirect_from` (Jekyll)** → managed redirects to the new URL.
- **The body** → a Portable Text field, `body`.
- **Anything else** → a field you declare, or nothing. Fields the schema does not declare are kept but reported as `unknown_field`.

A type for a blog:

```ts
defineType({
  name: 'post', type: 'document',
  options: { dates: { published: 'publishedAt', updated: 'updatedAt' } },
  fields: [
    defineField({ name: 'title', type: 'string', validation: { required: true } }),
    defineField({ name: 'slug', type: 'slug', options: { source: 'title' } }),
    defineField({ name: 'publishedAt', type: 'datetime' }),
    defineField({ name: 'updatedAt', type: 'datetime' }),
    defineField({ name: 'excerpt', type: 'text' }),
    defineField({ name: 'categories', type: 'array', of: [{ type: 'reference', to: [{ type: 'category' }] }] }),
    defineField({ name: 'body', type: 'array', of: [
      { type: 'block' },
      { type: 'image', name: 'inlineImage' },
      { type: 'code' },
      { type: 'table' },
    ] }),
    defineField({ name: 'legacyUrl', type: 'string', hidden: true }),
  ],
})
```

## What the server converts

Markdown sent to a Portable Text field becomes blocks ([Input normalization](../../reference/mutations-and-actions.md#input-normalization)):

- **`#` to `######` headings**, and a line underlined with `===` or `---`, → the styles `h1` to `h6`.
- **`> quote`** → the style `blockquote`.
- **`-`, `*`, `+` and `1.` lists**, nested by indentation → `listItem: 'bullet'` or `'number'`, with `level`.
- **`**bold**`, `__bold__`** → `strong`.
- **`*italic*`, `_italic_`** → `em`.
- **`` `code` ``** → `code`.
- **`~~strike~~`** → `strike-through`.
- **`[text](https://…)`** and **`<https://…>`** → a `link` annotation with `href`.
- **`[text](doc:<id>)`, `@[Title](doc:<id>)`** → a link to a document, and a mention, where the field allows them.
- **Paragraphs separated by blank lines** → the style `normal`.

Where the field has the block for them:

- **Fenced code** (` ``` ` or `~~~`, with a language) → the built-in `code` block. Without a `code` member, it is one paragraph that keeps its line breaks, marked as code.
- **Pipe tables** (`| a | b |` with a `|---|` line) → the built-in `table` block, with the header row. Without a `table` member, the rows stay lines of text.
- **`---`, `***`, `___`** → a `divider` block. Without a `divider` member, the line stays text.

Not converted: images, raw HTML, footnotes, link reference definitions, shortcodes, Liquid tags and MDX components. They are stored as text. Split them out in the script ([below](#images-code-and-other-parts)).

**Warnings.** Whatever stays text is reported, so nothing is lost silently. Each write returns, per document, `validation[].warnings` with the code `markdown_flattened`:

```json
{
  "code": "markdown_flattened",
  "level": "warning",
  "path": "body[3]",
  "received": "image",
  "message": "An image in the Markdown was stored as text in this block",
  "hint": "Upload the image and send it as an image block…"
}
```

- Dry runs return the same warnings, so a script can count them before it writes anything.
- The upsert route (`upsert_documents`) returns them per row under `warnings`, the CLI's document writes print them after the summary, and the MCP write tools return them in the same `validation`.
- A warning does not stop the write.

Check what the block member allows. `options.styles` limits the styles and `options.lists` the lists. The default styles are `normal`, `h1` to `h4` and `blockquote`. Map `h5` and `h6` to `h4`, or extend the styles.

## The script

```ts
// migration/import-markdown.ts
import { readFileSync, readdirSync } from 'node:fs'
import { join, basename, dirname, resolve } from 'node:path'
import { createClient } from 'separe'

const client = createClient({
  apiHost: process.env.SEPARE_URL!,
  projectId: process.env.SEPARE_PROJECT_ID!,
  dataset: process.env.SEPARE_DATASET ?? 'migration',
  token: process.env.SEPARE_MIGRATION_TOKEN!,
})

const dir = 'src/content/blog'
// Every Markdown file in the folder and its subfolders (Hugo page bundles, Astro nested collections).
const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /\.mdx?$/.test(f))

/** A minimal front matter split. Use a YAML parser (such as the yaml package) for nested values. */
function parse(text: string) {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text)
  const data: Record<string, string> = {}
  for (const line of (m?.[1] ?? '').split('\n')) {
    const kv = /^(\w+):\s*(.*)$/.exec(line)
    if (kv) data[kv[1]] = kv[2].replace(/^["']|["']$/g, '')
  }
  return { data, body: m ? m[2] : text }
}

const tx = client.transaction()
for (const file of files) {
  const { data, body } = parse(readFileSync(join(dir, file), 'utf8'))
  // A page bundle (hello/index.md) takes the folder's name.
  const name = basename(file).replace(/\.mdx?$/, '')
  const slug = data.slug ?? (name === 'index' || name === '_index' ? basename(dirname(file)) : name)
  const id = `post-${slug}`
  tx.createOrReplace({
    _id: data.draft === 'true' ? `drafts.${id}` : id,
    _type: 'post',
    title: data.title,
    slug,
    publishedAt: data.date ? new Date(data.date).toISOString() : undefined,
    excerpt: data.description,
    categories: data.tags ? data.tags.replace(/[[\]]/g, '').split(',').map((t) => t.trim()) : [],
    body: await toBody(body, dirname(resolve(dir, file))),
    legacyUrl: `/blog/${slug}/`,
  })
}
const res = await tx.commit({ dryRun: process.env.DRY_RUN === '1' })
console.log(res.results.length, 'written,', res.validation.filter((v) => !v.valid).length, 'invalid')
```

Run it with a dry run, then for real:

```bash
DRY_RUN=1 node --env-file=.env.local migration/import-markdown.ts
node --env-file=.env.local migration/import-markdown.ts
```

- Batch large collections: at most 1,000 mutations per transaction, and 100 to 500 are easier to debug.
- `categories` as slugs or codes works when the field references a taxonomy. Import the terms first ([Taxonomies: import and export](../taxonomies.md#import-and-export-csv--json)).
- Hugo's TOML front matter (`+++`) needs a TOML parser instead.

## Images, code and other parts

Send the text as Markdown and the rest as explicit blocks. A Portable Text field takes an array that mixes Markdown strings and blocks:

```ts
async function toBody(md: string, baseDir: string) {
  const out: unknown[] = []
  let text: string[] = []
  const flush = () => { if (text.length) { out.push(text.join('\n')); text = [] } }
  const lines = md.split('\n')
  for (let i = 0; i < lines.length; i++) {
    // ![alt](path) and ![alt](path "title"); the title goes to the asset's title.
    const img = /^!\[([^\]]*)\]\(<?([^)\s>]+)>?(?:\s+["'(](.*?)["')])?\)\s*$/.exec(lines[i])
    if (img) {
      flush()
      const file = readFileSync(resolve(baseDir, img[2]))
      const asset = await client.assets.upload('image', file, { filename: basename(img[2]), altText: img[1], title: img[3] })
      out.push({ _type: 'inlineImage', asset: asset._id }) // the image member's name in your schema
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

- **Images:** `asset` set to an asset id becomes a reference. The alt text from `![alt](…)` goes to the asset, and the image inherits it. Remote image URLs: let the server download them ([Media](README.md#media)).
- **Code blocks:** the built-in `code` block ([Article blocks](../content-modeling/rich-text.md#article-blocks)). The server converts fenced code in a Markdown string too, when the field has a `code` member; the script above does it itself.
- **Tables:** the built-in `table` block. Pipe tables in a Markdown string convert by themselves when the field has a `table` member. Other tables need an explicit block:

  ```ts
  { _type: 'table', rows: [{ _type: 'tableRow', cells: ['Plan', 'Price'] }] }
  ```

- **Shortcodes and Liquid tags** (`{{< youtube … >}}`, `{% include … %}`): map each one you use to a block, such as an `embed` member for videos. List the ones you do not map.
- **Raw HTML:** convert it as for WordPress ([HTML to Portable Text](wordpress.md#3-convert-html-to-portable-text)).

## MDX components

MDX components (`<Callout type="warning">…</Callout>`, `<YouTube id="…" />`) have no Markdown equivalent.

1. For each component the files use, declare an object member in the body field ([Custom blocks](../content-modeling/rich-text.md#custom-blocks)):

   ```ts
   defineField({ name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'callout' }, { type: 'embed' }] })
   ```

2. In the script, map the component's props to the block's fields:

   ```ts
   { _type: 'callout', tone: 'warning', text: '…' }
   ```

3. Report components the mapping does not know, instead of dropping them.

`import` and `export` lines at the top of an MDX file are code, not content: drop them. The website renders the blocks with its own components ([Portable Text](../frontend-integration.md)).

## Languages

- **One folder per language** (`blog/en/hello.md`, `blog/de/hallo.md`): one document per language, with `i18n: 'document'` on the type. Set `_lang` from the folder, and `_translationOf` on each translation to the source language's document id. Pair the files by a shared front matter key (Hugo's `translationKey`) or by slug.
- **All languages in one file** (`title_en`, `title_de`): `localized: true` fields, written as `title: { en: …, de: … }`.

See [Localization](../localization.md).

## With an agent

Connect the agent and install the skills as in [With an agent](README.md#with-an-agent). Then ask, for example:

```text
Move the blog in src/content/blog (Astro content collections, Markdown and MDX) into Separe.

1. Read src/content.config.ts and the front matter of every file, and propose the post, category
   and author types. Show me the mapping before you deploy the schema.
2. Write migration/import-markdown.ts: front matter to fields, the body as Markdown with images
   uploaded, code blocks as code blocks, and every MDX component mapped to a block.
3. Run it against the migration dataset with DRY_RUN=1, fix what fails, then run it for real.
4. Build redirects for every URL that changes, and report the components you could not map.
Do not delete the Markdown files.
```

## Limits

- **Front matter:** nested YAML and TOML need a parser in the script.
- **The Markdown converter** handles text, headings, lists, quotes, marks and links, and code, tables and dividers where the field has those blocks. Images, HTML, footnotes and shortcodes need explicit blocks; the write reports them as `markdown_flattened` warnings.
- **Shortcodes, Liquid tags and MDX components** are mapped one by one.
- **After the switch,** the website queries Separe instead of reading files. Remove the Markdown files only when the content is checked.
