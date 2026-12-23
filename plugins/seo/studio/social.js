// The picture networks get for a document, shared by the two document tabs (SEO analysis, Share image) and the Social
// image field. The server decides it (server/share.js, the function behind the metadata a website renders), so the three
// can never show different pictures. Plain browser ES module, no build step.
import { createElement as h, useEffect, useState } from 'react'
import { Alert, AlertDescription, AlertTitle, cn, icons, useDocument, usePluginApi, useProject, useQuery } from '@separecms/studio'
import { hostOf } from './serp.js'

const NAME = 'seo'

function useDebounced(value, ms) {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

/** Changes when the stored draft does: with a save of the open editor, or a revision somebody else wrote. */
export function useStoredRev(document) {
  const saved = useDocument()?.savedAt ?? ''
  return useDebounced(`${document?._rev ?? document?._updatedAt ?? ''}:${saved}`, 300)
}

/** What a network gets for the document as it is saved now (its draft), on `site` or its first website: the query of GET /plugins/seo/:pid/share. */
export function useNetworkPicture({ id, document, locale, site = '' }) {
  const { pid, ds } = useProject()
  const plugin = usePluginApi(NAME)
  const base = String(id ?? '').replace(/^drafts\./, '')
  const rev = useStoredRev(document)
  return useQuery({
    queryKey: ['plugin', NAME, pid, ds, 'share', base, locale ?? '', site, rev],
    queryFn: () => plugin.get('/share', { query: { id: base, ...(locale ? { lang: locale } : {}), ...(site ? { site } : {}) } }),
    enabled: !!base,
    placeholderData: (before) => (before?.id === base ? before : undefined), // the picture stays while the next one is asked for
  })
}

/**
 * A shared link as a network shows it. `picture` is the answer of useNetworkPicture() (its query state too: the picture
 * is a grey field while it is asked for), the texts are the page's (`meta`: openGraph, twitter). Without `picture`, `meta`
 * is the server's answer already and its own picture shows. `kind`: "og" (Facebook, LinkedIn), "x", or "chat": chat apps
 * show a small square, so the sides of the picture are cut.
 */
export function SocialPreview({ meta, url, kind, picture }) {
  const p = picture?.data
  const shown = kind === 'x' ? p?.x : p?.image
  const src = picture ? shown?.preview : kind === 'x' ? meta.twitter.images[0] : meta.openGraph.images[0]?.url
  const [failed, setFailed] = useState(null)
  const large = kind === 'og' || kind === 'x' && (p?.xCard ?? meta.twitter.card) === 'summary_large_image'
  const none = picture?.isLoading ? '' : picture?.error ? 'The picture could not be read' : failed === src && src ? 'The picture could not be loaded' : p?.noPicture ? 'No picture: private dataset' : 'No share image'
  return h('figure', { className: cn('seo-card', `seo-card-${kind}`, !large && 'seo-card-small'), 'aria-label': `${kind === 'x' ? 'X' : kind === 'chat' ? 'Chat app' : 'Facebook and LinkedIn'} card preview`, 'data-picture': shown?.from ?? 'none' },
    h('div', { className: 'seo-card-image', 'aria-busy': !!picture?.isLoading }, src && failed !== src ? h('img', { src, alt: shown?.alt ?? '', loading: 'lazy', onError: () => setFailed(src) }) : h('span', null, none)),
    h('div', { className: 'seo-card-body' },
      h('div', { className: 'seo-card-host' }, hostOf(url) || 'example.com'),
      h('div', { className: 'seo-card-title' }, meta.openGraph.title || 'No title'),
      kind !== 'x' ? h('div', { className: 'seo-card-desc' }, meta.openGraph.description) : null))
}

/** What stands in the way of the picture: a private dataset names none, a type names a template nobody defines. */
export function PictureNotes({ picture }) {
  const { noPicture, problem } = picture?.data ?? {}
  return [
    noPicture ? h(Alert, { key: 'private', 'data-testid': 'seo-no-picture' }, h(icons.Lock, { className: 'size-4' }), h(AlertTitle, null, 'Networks get no picture for this page'),
      h(AlertDescription, null, `${noPicture.message}. ${noPicture.hint}`)) : null,
    problem ? h(Alert, { key: 'template', variant: 'destructive', 'data-testid': 'seo-card-problem' }, h(icons.AlertTriangle, { className: 'size-4' }), h(AlertTitle, null, `The template "${problem.template}" does not exist`),
      h(AlertDescription, null, `${problem.message}. The card uses another template until it is fixed. ${problem.hint}`)) : null,
  ]
}

const FROM = {
  own: 'the image in the page\'s own SEO fields', card: 'the generated card', document: 'an image of this document', site: 'a default image from the site settings',
}
/** Where a picture comes from, in words. */
export const pictureFrom = (shown) => (shown ? FROM[shown.from] ?? '' : '')
