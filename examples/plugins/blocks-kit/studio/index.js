// blocks-kit, the Studio part: what editors see. A plain browser ES module (no build step); React and the Studio API
// come from the Studio's import map, so the plugin never bundles React.
//
//   portableTextBlocks  the call to action inside rich text: its preview and its entry under Insert
//   arrayItemPreviews   the pricing table (and the call to action used as a section) on page-builder cards
//
// The frame stays the Studio's: the toolbar, selection, keyboard moves, dragging, the edit form and an error boundary
// that falls back to the built-in preview. The previews only draw the content.
import { createElement as h } from 'react'
import { defineStudioPlugin } from '@separecms/studio'

const TONE_LABEL = { brand: 'Brand', subtle: 'Subtle', dark: 'Dark' }
const PERIOD = { month: '/ month', year: '/ year', once: 'one-off' }

/** "€49", "Free", or "Contact us" without a price (the Studio's locale formats the number). */
export function priceLabel(price, currency = 'EUR') {
  if (typeof price !== 'number') return 'Contact us'
  if (price === 0) return 'Free'
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: price % 1 ? 2 : 0 }).format(price) } catch { return `${price} ${currency}` }
}

/**
 * The call to action as it will look: a panel in its tone with the heading, the text and the button. Used in rich
 * text (portableTextBlocks: `focused` is set) and on section cards (arrayItemPreviews: `variant` is set).
 */
function CallToActionPreview({ value, onEdit, readOnly, renderDefault, focused }) {
  if (!value.heading && !value.buttonLabel) return renderDefault() // nothing to show yet: the built-in card
  const tone = TONE_LABEL[value.tone] ? value.tone : 'brand'
  const inText = focused !== undefined
  return h('div', { className: `bk-cta bk-cta--${tone}${inText ? ' bk-cta--in-text' : ''}`, 'data-testid': 'blocks-kit-cta-preview', 'data-tone': tone },
    h('div', { className: 'bk-cta__body' },
      h('p', { className: 'bk-cta__heading' }, value.heading || 'Untitled call to action'),
      value.text ? h('p', { className: 'bk-cta__text' }, value.text) : null),
    h('button', { type: 'button', className: 'bk-cta__button', onClick: onEdit, disabled: readOnly, title: value.link ? `Links to ${value.link}` : 'No link yet' }, value.buttonLabel || 'Button'))
}

/** The pricing table in its layout: cards side by side (the highlighted plan raised) or one row per plan. */
function PricingTablePreview({ value, variant, renderDefault }) {
  const plans = Array.isArray(value.plans) ? value.plans : []
  if (!plans.length) return renderDefault()
  const layout = variant?.value === 'compact' || value.variant === 'compact' ? 'compact' : 'cards'
  return h('div', { className: `bk-pricing bk-pricing--${layout}`, 'data-testid': 'blocks-kit-pricing-preview', 'data-layout': layout },
    value.heading ? h('p', { className: 'bk-pricing__heading' }, value.heading) : null,
    h('ul', { className: 'bk-pricing__plans' }, plans.map((p, i) => h('li', { key: p?._key ?? i, className: `bk-plan${p?.featured ? ' bk-plan--featured' : ''}`, 'data-featured': p?.featured ? '' : undefined },
      h('span', { className: 'bk-plan__name' }, p?.name || 'Plan'),
      h('span', { className: 'bk-plan__price' }, priceLabel(p?.price, value.currency), typeof p?.price === 'number' && p.price > 0 ? h('small', null, ` ${PERIOD[p?.period] ?? ''}`) : null),
      layout === 'cards' && Array.isArray(p?.features) && p.features.length ? h('span', { className: 'bk-plan__features' }, `${p.features.length} feature${p.features.length === 1 ? '' : 's'}`) : null))))
}

export default defineStudioPlugin({
  name: 'blocks-kit',
  stylesheets: ['./blocks-kit.css'],
  portableTextBlocks: [
    { type: 'kitCallToAction', icon: 'Megaphone', preview: CallToActionPreview, insertMenu: { group: 'marketing', image: new URL('./previews/call-to-action.svg', import.meta.url).href } },
  ],
  arrayItemPreviews: [
    { type: 'kitPricingTable', icon: 'Table', preview: PricingTablePreview },
    { type: 'kitCallToAction', icon: 'Megaphone', preview: CallToActionPreview },
  ],
})
