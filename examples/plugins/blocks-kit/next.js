// SPDX-License-Identifier: MIT
// blocks-kit, the website part: React components for the plugin's types, for Next.js (App Router, server components)
// and any React site. Self-contained: it imports only `react` (no JSX, no hooks), so it renders on the server.
//
//   import { blockComponents, Sections } from 'separe/react'
//   import { components as blocksKit } from 'separe-plugin-blocks-kit/next'
//   import 'separe-plugin-blocks-kit/styles.css'                    // or style the bk-* classes yourself
//
//   const components = blockComponents(blocksKit, { hero: Hero })  // your own components win over the kit's
//   <Sections value={page.sections} components={components} />     // a page builder
//   <PortableText value={post.body} components={{ types: components }} />   // rich text (@portabletext/react)
//
// The contract (docs/extending/custom-blocks-and-sections.md#5-render-them-on-the-website): a plugin's website module
// exports `components`, one component per `_type`, and each component takes `{ value }`, the item as queried.
import { createElement as h } from 'react'

const TONES = new Set(['brand', 'subtle', 'dark'])
const PERIOD = { month: 'per month', year: 'per year', once: 'one-off' }
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
/** Only http(s), mailto, tel and site paths reach an href. */
const safeHref = (v) => (typeof v === 'string' && (/^(https?:|mailto:|tel:)/i.test(v) || (v.startsWith('/') && !v.startsWith('//'))) ? v : undefined)

/** "€49", "Free", or "Contact us" without a price. `locale` formats the number (default: the runtime's). */
export function priceLabel(price, currency = 'EUR', locale) {
  if (typeof price !== 'number' || !Number.isFinite(price)) return 'Contact us'
  if (price === 0) return 'Free'
  try { return new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: price % 1 ? 2 : 0 }).format(price) } catch { return `${price} ${currency}` }
}

/** The `kitCallToAction` block or section: `<aside class="bk-cta bk-cta--brand">` with a heading, text and a link. */
export function CallToAction({ value, className }) {
  if (!isObj(value) || (!value.heading && !value.buttonLabel)) return null
  const tone = TONES.has(value.tone) ? value.tone : 'brand'
  const href = safeHref(value.link)
  return h('aside', { className: `bk-cta bk-cta--${tone}${className ? ` ${className}` : ''}`, 'data-tone': tone },
    h('div', { className: 'bk-cta__body' },
      value.heading ? h('h2', { className: 'bk-cta__heading' }, value.heading) : null,
      value.text ? h('p', { className: 'bk-cta__text' }, value.text) : null),
    value.buttonLabel && href ? h('a', { className: 'bk-cta__button', href }, value.buttonLabel) : null)
}

function Plan({ plan, currency, locale }) {
  const href = safeHref(plan.link)
  const features = Array.isArray(plan.features) ? plan.features.filter((f) => typeof f === 'string' && f) : []
  return h('li', { className: `bk-plan${plan.featured ? ' bk-plan--featured' : ''}`, 'data-featured': plan.featured ? '' : undefined },
    h('h3', { className: 'bk-plan__name' }, plan.name ?? ''),
    h('p', { className: 'bk-plan__price' }, priceLabel(plan.price, currency, locale),
      typeof plan.price === 'number' && plan.price > 0 && PERIOD[plan.period] ? h('span', { className: 'bk-plan__period' }, ` ${PERIOD[plan.period]}`) : null),
    plan.description ? h('p', { className: 'bk-plan__description' }, plan.description) : null,
    features.length ? h('ul', { className: 'bk-plan__features' }, features.map((f, i) => h('li', { key: i }, f))) : null,
    plan.buttonLabel && href ? h('a', { className: 'bk-plan__button', href }, plan.buttonLabel) : null)
}

/**
 * The `kitPricingTable` section: `<section class="bk-pricing bk-pricing--cards">` (or `--compact`) with one `<li>` per
 * plan. An unknown or missing variant renders as cards. `locale` formats prices.
 */
export function PricingTable({ value, className, locale }) {
  if (!isObj(value)) return null
  const plans = Array.isArray(value.plans) ? value.plans.filter(isObj) : []
  if (!plans.length) return null
  const layout = value.variant === 'compact' ? 'compact' : 'cards'
  const currency = typeof value.currency === 'string' && /^[A-Z]{3}$/.test(value.currency) ? value.currency : 'EUR'
  return h('section', { className: `bk-pricing bk-pricing--${layout}${className ? ` ${className}` : ''}`, 'data-layout': layout },
    value.heading || value.intro ? h('header', { className: 'bk-pricing__header' },
      value.heading ? h('h2', { className: 'bk-pricing__heading' }, value.heading) : null,
      value.intro ? h('p', { className: 'bk-pricing__intro' }, value.intro) : null) : null,
    h('ul', { className: 'bk-pricing__plans' }, plans.map((p, i) => h(Plan, { key: p._key ?? i, plan: p, currency, locale }))))
}

/** One component per `_type` of the plugin, for blockComponents() and <Sections> from separe/react. */
export const components = { kitCallToAction: CallToAction, kitPricingTable: PricingTable }
