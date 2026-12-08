// Separe rich text is standard Portable Text, so @portabletext/react renders it; the article blocks go in `types`.
// Mentions (`@` in the Studio) and links to documents carry the live title and URL the query projected (RICH_TEXT in
// lib/queries.ts): a mention is a link to the page, a link to a document a plain <a>. A target this reader may not see
// has no title and no URL, so a mention shows nothing and a link keeps its text.
import Link from 'next/link'
import { PortableText, type PortableTextComponents } from '@portabletext/react'
import { buttonHref, foldToggleHeadings, headingsOf } from 'separe/portable-text'
import { urlFor } from '@/lib/separe'
import { SepareImage } from './SepareImage'
import { AudioBlock, Callout, CodeBlock, Divider, Embed, FileBlock, Gallery, Table, VideoBlock } from './ArticleBlocks'
import { PLUGIN_BLOCKS } from './plugin-blocks'
import { Breadcrumbs } from './Breadcrumbs'

/** A function that gives a guide page its URL (the guide has no permalink in the CMS; its app route does). */
type GuideHref = (slug: string) => string

/** The URL of a mentioned or linked document: its permalink, or the guide's app route; `block` is the anchor of one block. */
function targetHref(value: { href?: string | null; guideSlug?: string | null; block?: string } | undefined, guideHref?: GuideHref): string | null {
  const base = value?.href ?? (value?.guideSlug && guideHref ? guideHref(value.guideSlug) : null)
  return base ? `${base}${value?.block ? `#${encodeURIComponent(value.block)}` : ''}` : null
}

/** A table of contents: the text's headings (h2 to h4), nested by level, each a link to its heading's id. */
function TableOfContents({ blocks }: { blocks: unknown[] }) {
  const headings = headingsOf(blocks as never, { maxLevel: 4 }).filter((h) => h.key && h.text && h.level >= 2)
  if (!headings.length) return null
  return (
    <nav className="toc" aria-label="Table of contents">
      <ol>{headings.map((h) => <li key={h.key} data-level={h.level}><a href={`#${h.key}`}>{h.text}</a></li>)}</ol>
    </nav>
  )
}

/** Rich text of a block (a column, a folded section) with the same components; toggle headings folded. */
function Nested({ value, locale, guideHref, blocks }: { value: unknown; locale?: string; guideHref?: GuideHref; blocks: unknown[] }) {
  return Array.isArray(value) && value.length ? <PortableText value={foldToggleHeadings(value as never) as never} components={components(locale, guideHref, blocks)} /> : null
}

function components(locale?: string, guideHref?: GuideHref, blocks: unknown[] = []): PortableTextComponents {
  return {
    // To-do items (`- [ ]` in Markdown): a list with a checkbox per item, ticked when the item is done.
    list: { todo: ({ children }) => <ul className="todo-list">{children}</ul> },
    listItem: {
      todo: ({ children, value }) => {
        const done = (value as { checked?: boolean }).checked === true
        return (
          <li className="todo-item" data-checked={done ? 'true' : 'false'}>
            <input type="checkbox" checked={done} readOnly disabled aria-label={done ? 'Done' : 'Not done'} /> {children}
          </li>
        )
      },
    },
    // Headings carry their block key as an id, so a link to one block of a page (`block` on a link or a mention) lands on it.
    block: {
      h2: ({ children, value }) => <h2 id={value._key}>{children}</h2>,
      h3: ({ children, value }) => <h3 id={value._key}>{children}</h3>,
      h4: ({ children, value }) => <h4 id={value._key}>{children}</h4>,
    },
    types: {
      // Blocks from plugins (Blocks kit's call to action, at the end of "Connect an AI agent"): the plugin's components,
      // the same map the page builder uses (components/Sections.tsx). The site's own blocks below.
      ...PLUGIN_BLOCKS,
      // A mention of another document: its live title, linked when it has a URL.
      mention: ({ value }) => {
        if (!value?.title) return null
        const href = targetHref(value, guideHref)
        return href ? <Link className="mention" href={href}>{value.title}</Link> : <span className="mention">{value.title}</span>
      },
      // An image in the text: its own size (asset metadata), so the layout does not jump while it loads.
      inlineImage: ({ value }) => value?.asset ? (
        <figure>
          <SepareImage src={urlFor(value).width(1200).url()} alt={value.alt ?? ''} sizes="(max-width: 760px) 100vw, 720px"
            width={value.dimensions?.width ?? 1200} height={value.dimensions?.height ?? 750} style={{ width: '100%', height: 'auto' }} />
          {value.caption && <figcaption>{value.caption}</figcaption>}
        </figure>
      ) : null,
      callout: ({ value }) => <Callout value={value ?? {}} />,
      gallery: ({ value }) => <Gallery images={value?.images} display={value?.display} />,
      code: ({ value }) => <CodeBlock value={value ?? {}} />,
      table: ({ value }) => <Table value={value ?? {}} />,
      embed: ({ value }) => <Embed value={value ?? {}} locale={locale} />,
      video: ({ value }) => <VideoBlock value={value} />,
      divider: ({ value }) => <Divider value={value ?? {}} />,
      audio: ({ value }) => <AudioBlock value={value} />,
      file: ({ value }) => <FileBlock value={value} />,
      // Notion's toggle: its title opens its body (rich text of its own); a table of contents lists the headings.
      toggle: ({ value }) => (
        <details className="toggle">
          <summary>{value?.title}</summary>
          <Nested value={value?.body} locale={locale} guideHref={guideHref} blocks={value?.body ?? []} />
        </details>
      ),
      tableOfContents: () => <TableOfContents blocks={blocks} />,
      // A toggle heading and the blocks it folds (foldToggleHeadings groups them): the heading is the summary of a
      // <details>, so the section opens without JavaScript and its text is on the page.
      toggleHeading: ({ value }) => (
        <details className="toggle-heading">
          <summary><PortableText value={[value.heading]} components={components(locale, guideHref, blocks)} /></summary>
          <Nested value={value.body} locale={locale} guideHref={guideHref} blocks={blocks} />
        </details>
      ),
      // Two to four columns: side by side on wide screens, stacked on phones (globals.css, .columns).
      columns: ({ value }) => {
        const cols = (Array.isArray(value?.columns) ? value.columns : []).filter(Boolean)
        return cols.length ? (
          <div className="columns" data-columns={cols.length}>
            {cols.map((c: { _key?: string; body?: unknown[] }, i: number) => <div key={c._key ?? i} className="column"><Nested value={c.body} locale={locale} guideHref={guideHref} blocks={blocks} /></div>)}
          </div>
        ) : null
      },
      // The LaTeX source, in the element the SDK's toHTML writes too; a site that wants typeset math renders it with
      // KaTeX or MathJax (docs: frontend integration, "Equations").
      equation: ({ value }) => value?.latex ? <div className="equation" data-latex={value.latex}><code className="language-latex">{value.latex}</code></div> : null,
      // A button: a guide page's app route, else the URL the query projected or the link's own (buttonHref).
      button: ({ value }) => {
        const href = value?.guideSlug && guideHref ? guideHref(value.guideSlug) : buttonHref(value)
        if (!value?.label || !href) return null
        const external = /^https?:\/\//.test(href)
        const cls = `btn ${value.style === 'secondary' || value.style === 'outline' ? 'btn--ghost' : 'btn--primary'}`
        return <p className="button-block" data-style={value.style ?? 'primary'}>{external ? <a className={cls} href={href} rel="noopener noreferrer">{value.label}</a> : <Link className={cls} href={href}>{value.label}</Link>}</p>
      },
      // The page's place in its page tree: the trail the query projected (separe::ancestors), then the page.
      breadcrumb: ({ value }) => {
        const trail = (Array.isArray(value?.trail) ? value.trail : []).map((t: { _id: string; title: string | null; href?: string | null; slug?: string | null }) => ({ _id: t._id, title: t.title, href: t.href ?? (t.slug && guideHref ? guideHref(t.slug) : null) }))
        return trail.length ? <div className="crumbs-block"><Breadcrumbs items={trail} current={value.current ?? ''} label="Breadcrumb" /></div> : null
      },
    },
    marks: {
      // A link to a document (kind "internal") uses the URL the query resolved; without one its text stays plain.
      // External links open as usual.
      link: ({ value, children }) => {
        if (value?.kind === 'internal') {
          const href = targetHref(value, guideHref)
          return href ? <Link href={href}>{children}</Link> : <>{children}</>
        }
        return <a href={value?.href} rel={/^https?:\/\//.test(value?.href ?? '') ? 'noopener noreferrer' : undefined}>{children}</a>
      },
    },
  }
}

/**
 * Portable Text from a query (a post body, a rich text section, a guide page). `locale` labels social embeds;
 * `guideHref` gives mentioned and linked guide pages their URL.
 */
export function Body({ value, locale, guideHref }: { value: unknown; locale?: string; guideHref?: GuideHref }) {
  if (!Array.isArray(value) || !value.length) return null
  // Toggle headings fold the blocks after them (rendered by `toggleHeading` above); other text is unchanged.
  return <PortableText value={foldToggleHeadings(value) as never} components={components(locale, guideHref, value)} />
}
