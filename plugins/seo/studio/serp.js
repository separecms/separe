// The search result preview (Google's layout in Arial, so the pixel limits match), shared by the document panel, the
// homepage preview and the app routes of the Site defaults tab.
import { createElement as h } from 'react'
import { cn } from '@separecms/studio'
import { truncatePx } from './lib/text.js'

export const hostOf = (url) => { try { return new URL(url).host } catch { return '' } }
const crumbs = (url) => { try { const u = new URL(url); return [u.host, ...u.pathname.split('/').filter(Boolean)].join(' › ') } catch { return url ?? '' } }

export function SerpPreview({ meta, url, siteName, mobile }) {
  const titleMax = mobile ? 660 : 580
  const descMax = mobile ? 980 : 920
  return h('figure', { className: cn('seo-serp', mobile && 'seo-serp-mobile'), 'aria-label': `${mobile ? 'Mobile' : 'Desktop'} search result preview` },
    h('div', { className: 'seo-serp-site' },
      h('span', { className: 'seo-serp-favicon', 'aria-hidden': true }, (siteName || hostOf(url) || '?').slice(0, 1).toUpperCase()),
      h('span', { className: 'min-w-0' },
        h('span', { className: 'seo-serp-name' }, siteName || hostOf(url) || 'Your site'),
        h('span', { className: 'seo-serp-url' }, url ? crumbs(url) : 'No URL yet: set a permalink for this type'))),
    h('div', { className: 'seo-serp-title' }, meta.title ? truncatePx(meta.title, titleMax, 20) : h('em', null, 'No title')),
    h('p', { className: 'seo-serp-desc' }, meta.description ? truncatePx(meta.description, descMax, 14) : h('em', null, 'No description: search engines pick text from the page.')))
}
