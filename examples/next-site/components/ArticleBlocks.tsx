// The article blocks of the demo's post bodies (and the page builder's gallery and video): every block the seed uses.
//  - code:    <Code> from separe/react (filename caption, one line per row, highlighted lines), with syntax colours
//             from sugar-high through `renderLine`;
//  - video:   <Video> from separe/react: a <video> for uploads and files, a privacy-enhanced <iframe> for YouTube and Vimeo;
//  - audio:   resolveAudio() from separe/audio: the file's URL, the cover, the duration and the chapters for an <audio>;
//  - embeds:  social posts with <SocialEmbed> from separe/embed/react (the stored snapshot as a card; the network's own
//             embed loads only after the visitor clicks); other embeds are a link card. A provider's player HTML is
//             untrusted, so it is never inserted;
//  - file:    an attachment's name, kind and size (fileMeta from separe/portable-text) and a download link;
//  - gallery, table, callout, divider, toggle and table of contents: plain markup.
// Non-React sites get the same markup from `separe/portable-text-blocks` (htmlSerializers).
import { highlight, type LanguageName } from 'sugar-high'
import { Code, Video } from 'separe/react'
import { embedProviderName, isSocialProvider } from 'separe/embed'
import { SocialEmbed } from 'separe/embed/react'
import type { VideoValue } from 'separe/video'
import { resolveAudio, type AudioValue } from 'separe/audio'
import { fileMeta } from 'separe/portable-text'
import type { PortableTextCode, PortableTextEmbed, PortableTextTable } from 'separe/portable-text-blocks'
import { hotspotToObjectPosition } from 'separe/image'
import { fileUrl, urlFor, videoOptions } from '@/lib/separe'
import { SepareImage } from './SepareImage'

type Image = { _key?: string; asset?: { _ref: string }; alt?: string | null; caption?: string | null; lqip?: string | null; hotspot?: { x?: number; y?: number; width?: number; height?: number }; crop?: { top?: number; bottom?: number; left?: number; right?: number } }

/**
 * The built-in gallery type: a mosaic (the first image large) or a carousel that scrolls sideways (scroll snap, no
 * script). The editor's crop and hotspot decide each frame: the URL carries the crop, the hotspot the object-position.
 */
export function Gallery({ images, display }: { images?: Image[] | null; display?: string | null }) {
  const list = (images ?? []).filter((img): img is Image & { asset: { _ref: string } } => !!img?.asset)
  if (!list.length) return null
  if (display === 'carousel') {
    return (
      <div className="gallery carousel" data-display="carousel" tabIndex={0} role="region" aria-label={list.map((i) => i.caption).filter(Boolean).join(', ') || 'Gallery'}>
        {list.map((img, i) => (
          <figure key={img._key ?? i}>
            <SepareImage src={urlFor(img).width(1200).height(800).fit('crop').url()} alt={img.alt ?? ''} width={1200} height={800}
              sizes="(max-width: 700px) 80vw, 640px" placeholder={img.lqip ? 'blur' : 'empty'} blurDataURL={img.lqip ?? undefined} />
            {img.caption && <figcaption>{img.caption}</figcaption>}
          </figure>
        ))}
      </div>
    )
  }
  return (
    <div className="gallery mosaic" data-display="grid">
      {list.map((img, i) => (
        <figure key={img._key ?? i}>
          <SepareImage src={urlFor(img).width(i === 0 ? 1400 : 900).url()} alt={img.alt ?? ''} fill sizes={i === 0 ? '(max-width: 700px) 100vw, 600px' : '(max-width: 700px) 50vw, 300px'}
            placeholder={img.lqip ? 'blur' : 'empty'} blurDataURL={img.lqip ?? undefined} style={{ objectFit: 'cover', objectPosition: hotspotToObjectPosition(img as never) }} />
          {img.caption && <figcaption>{img.caption}</figcaption>}
        </figure>
      ))}
    </div>
  )
}

// The code field's language values (css, typescript, sh, groq, …) to sugar-high's names; others stay plain.
const LANGUAGES: Record<string, LanguageName> = { css: 'css', js: 'javascript', javascript: 'javascript', ts: 'typescript', typescript: 'typescript', tsx: 'typescript', json: 'json', sh: 'shell', bash: 'shell', shell: 'shell', html: 'html' }

/** A code block or code field: the filename (else the language) as caption, highlighted lines tinted, syntax coloured. */
export function CodeBlock({ value }: { value: PortableTextCode }) {
  const lang = LANGUAGES[value.language ?? '']
  return (
    <Code value={value} className="code" showLanguage
      // sugar-high returns escaped HTML with a <span> per token (colours: the --sh-* variables in globals.css).
      renderLine={lang ? (line) => <span dangerouslySetInnerHTML={{ __html: highlight(line.text, { lang }) }} /> : undefined} />
  )
}

/** A video block or video field, with its description as caption. */
export function VideoBlock({ value }: { value: VideoValue | null | undefined }) {
  if (!value) return null
  return (
    <figure className="video">
      <Video value={value} options={videoOptions} style={{ width: '100%', height: 'auto' }} />
      {value.description && <figcaption>{value.description}</figcaption>}
    </figure>
  )
}

export function Table({ value }: { value: PortableTextTable }) {
  const rows = (value.rows ?? []).map((r) => r.cells ?? [])
  if (!rows.length) return null
  const body = value.headerRow ? rows.slice(1) : rows
  return (
    <div className="table-wrap" tabIndex={0} role="region" aria-label={value.caption ?? 'Table'}>
      <table>
        {value.caption && <caption>{value.caption}</caption>}
        {value.headerRow && <thead><tr>{rows[0].map((c, j) => <th key={j} scope="col">{c}</th>)}</tr></thead>}
        <tbody>{body.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  )
}

export function Embed({ value, locale }: { value: PortableTextEmbed; locale?: string }) {
  if (!value.url || !/^https?:\/\//.test(value.url)) return null
  // Social posts: the snapshot as a card, the original after consent (nothing third-party loads before the click).
  if (isSocialProvider(value.provider)) return <SocialEmbed value={{ ...value, _type: 'embed' }} locale={locale} />
  const provider = value.provider ? embedProviderName(value.provider) : ''
  return (
    <figure className="embed">
      <a href={value.url} rel="noopener noreferrer" target="_blank">
        {provider && <small>{provider}</small>}
        <span>{value.title || value.url}</span>
      </a>
    </figure>
  )
}

/** The demo schema's callout object: a note in one of three tones. */
export function Callout({ value }: { value: { tone?: string; text?: string } }) {
  return <aside className="callout" data-tone={value.tone ?? 'info'}>{value.text}</aside>
}

export function Divider({ value }: { value: { style?: string } }) {
  return value.style === 'space' ? <div className="divider-space" aria-hidden /> : <hr className={value.style === 'dots' ? 'divider-dots' : undefined} />
}

/** An attachment in the text (a file block): its name, kind and size, and a download link. The query projects the asset. */
export function FileBlock({ value }: { value: { title?: string; asset?: { url?: string | null; originalFilename?: string | null; mimeType?: string | null; size?: number | null } | null } | null | undefined }) {
  const a = value?.asset
  const href = a && fileUrl(a as Parameters<typeof fileUrl>[0])
  if (!a || !href) return null
  const meta = fileMeta(a.mimeType, a.size)
  return (
    <p className="file">
      <a href={href} download={a.originalFilename ?? undefined}>{value?.title || a.originalFilename || 'Download'}</a>
      {meta && <span className="meta"> · {meta}</span>}
    </p>
  )
}

/** An audio field (a post read aloud, a podcast episode): the cover, the title and duration, a player and the chapters. */
export function AudioBlock({ value }: { value: AudioValue | null | undefined }) {
  // The cover is a square crop through the image builder; the file and its type come from the dereferenced asset.
  const a = resolveAudio(value, { ...videoOptions, coverWidth: 240 })
  if (!a) return null
  return (
    <figure className="audio">
      {a.cover && <img src={a.cover} alt="" width={120} height={120} />}
      <div>
        <figcaption><strong>{a.title}</strong>{a.durationText && <span className="meta"> · {a.durationText}</span>}</figcaption>
        {a.description && <p>{a.description}</p>}
        <audio controls preload="metadata"><source src={a.src} type={a.type} /></audio>
        {a.chapters.length > 0 && <ol className="chapters">{a.chapters.map((c) => <li key={c.start}><span className="label">{c.time}</span>{c.title}</li>)}</ol>}
      </div>
    </figure>
  )
}
