'use client'
// TES-388 (0.40): <SocialEmbed/>, a privacy-friendly embed card for React (separe/embed/react). It shows the stored
// snapshot (author, text, date; the thumbnail only when you ask for it) and loads the provider's original embed only
// after the visitor clicks (GDPR two-click consent). `remember` keeps the choice per provider. No dependencies besides
// React; works in the Next App Router (a client component) and any React 18+ app.
import { createElement as h, useEffect, useRef, useState } from 'react'
import { embedCard, embedThumbnailSrc, hasEmbedConsent, mountEmbedOriginal, rememberEmbedConsent } from './embed.js'

const LABELS = {
  load: (name) => `Show the ${name} post`,
  notice: (name) => `Loading it connects to ${name}, which may set cookies and see your IP address.`,
  open: (name) => `Open on ${name}`,
}

function dateText(iso, locale) {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  try { return new Date(t).toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }) } catch { return new Date(t).toISOString().slice(0, 10) }
}

/**
 * Props: `value` (the embed field value), `consent` (default true: a button loads the original; false loads it at
 * once), `remember` (keep consent per provider), `thumbnail` (false by default; true or a URL mapper to show it),
 * `locale`, `labels`, `className`, `onLoad`.
 */
export function SocialEmbed({ value, consent = true, remember = false, thumbnail = false, locale, labels, className, onLoad }) {
  const card = embedCard(value)
  const [open, setOpen] = useState(false)
  const box = useRef(null)
  const l = { ...LABELS, ...(labels ?? {}) }
  const provider = card?.provider ?? ''
  useEffect(() => {
    if (!card?.original) return
    if (!consent || (remember && hasEmbedConsent(provider))) setOpen(true)
  }, [consent, remember, provider, card?.original ? 1 : 0])
  useEffect(() => {
    if (!open || !box.current) return
    if (mountEmbedOriginal(box.current, value)) onLoad?.()
  }, [open, value?.url])
  if (!card) return null
  const name = card.providerName || 'the provider'
  if (open && card.original) return h('div', { ref: box, className: className ?? 'separe-embed', 'data-provider': provider, 'data-loaded': '' })

  const thumb = embedThumbnailSrc(card, thumbnail)
  const date = card.publishedAt ? dateText(card.publishedAt, locale) : ''
  const handle = card.authorHandle.replace(/^@/, '')
  return h('figure', { className: className ?? 'separe-embed', 'data-provider': provider },
    thumb ? h('img', { src: thumb, alt: '', loading: 'lazy', referrerPolicy: 'no-referrer', ...(card.thumbnailWidth && card.thumbnailHeight ? { width: card.thumbnailWidth, height: card.thumbnailHeight } : {}) }) : null,
    h('blockquote', { cite: card.url },
      card.authorName || handle ? h('header', { className: 'separe-embed-author' }, card.authorName ? h('strong', null, card.authorName) : null, handle ? h('span', null, ` @${handle}`) : null) : null,
      card.text || card.title ? h('p', null, card.text || card.title) : null,
      h('footer', null,
        h('a', { href: card.url, rel: 'noopener noreferrer', target: '_blank' }, l.open(name)),
        date ? h('time', { dateTime: card.publishedAt }, ` ${date}`) : null)),
    card.original && consent
      ? h('button', { type: 'button', className: 'separe-embed-load', onClick: () => { if (remember) rememberEmbedConsent(provider); setOpen(true) } }, l.load(name))
      : null,
    card.original && consent ? h('small', { className: 'separe-embed-notice' }, l.notice(name)) : null)
}
