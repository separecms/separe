// `link` values (WS-L): parsing of loose input and URL resolution. Pure: shared by the server, GROQ and the Studio.

export const LINK_KINDS = ['internal', 'external', 'email', 'phone', 'file', 'anchor'] as const
export type LinkKind = (typeof LINK_KINDS)[number]

interface LinkRef { _type: 'reference'; _ref: string; _weak?: boolean }
export interface LinkValue {
  _type: 'link'
  kind: LinkKind
  /** internal: the target document; file: the file asset. */
  reference?: LinkRef
  /** external: URL or site-relative path; email: address; phone: number. */
  href?: string
  text?: string
  newTab?: boolean
  /** anchor: the fragment (without "#"); internal: an optional fragment on the target page. */
  anchor?: string
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE_RE = /^\+?[0-9][0-9 ()./-]{2,30}$/
export const ANCHOR_RE = /^[A-Za-z][\w:.-]{0,127}$/

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The kind a bare string most likely means: "mailto:" / "tel:" / "#…" / an address / a number / anything else is external. */
export function linkFromString(s: string): Omit<LinkValue, '_type'> {
  const v = s.trim()
  if (/^mailto:/i.test(v)) return { kind: 'email', href: v.replace(/^mailto:/i, '') }
  if (/^tel:/i.test(v)) return { kind: 'phone', href: v.replace(/^tel:/i, '') }
  if (v.startsWith('#')) return { kind: 'anchor', anchor: v.slice(1) }
  if (EMAIL_RE.test(v) && !v.includes('/')) return { kind: 'email', href: v }
  if (PHONE_RE.test(v) && /\d{3}/.test(v.replace(/\D/g, ''))) return { kind: 'phone', href: v }
  return { kind: 'external', href: v }
}

export const isEmailAddress = (s: string) => EMAIL_RE.test(s)
export const isPhoneNumber = (s: string) => PHONE_RE.test(s)

/** True for http(s) URLs, protocol-relative URLs and site-relative paths ("/about", "/about#team", "?q=1"). */
export function isExternalHref(s: string): boolean {
  if (s.startsWith('/') && !s.startsWith('//')) return true
  if (s.startsWith('?')) return true
  try {
    const u = new URL(s.startsWith('//') ? `https:${s}` : s)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch { return false }
}

interface HrefResolvers {
  /** internal links: the target document's URL path in `lang` (null when it has none). */
  documentUrl?: (ref: string, lang: unknown) => string | null
  /** file links: the asset's public URL. */
  assetUrl?: (ref: string) => string | null
}

/** The `href` a link renders to, or null when it cannot be resolved. Backs GROQ `separe::href(link, $lang)`. */
export function linkHref(link: unknown, lang: unknown, r: HrefResolvers = {}): string | null {
  if (typeof link === 'string') link = linkFromString(link)
  if (!isRec(link)) return null
  const ref = isRec(link.reference) && typeof link.reference._ref === 'string' ? link.reference._ref : undefined
  const href = typeof link.href === 'string' ? link.href : undefined
  const anchor = typeof link.anchor === 'string' && link.anchor ? `#${link.anchor.replace(/^#/, '')}` : ''
  switch (link.kind) {
    case 'internal': {
      if (!ref) return null
      const path = r.documentUrl?.(ref, lang) ?? null
      return path === null ? null : path + anchor
    }
    case 'external': return href ?? null
    case 'email': return href ? `mailto:${href.replace(/^mailto:/i, '')}` : null
    case 'phone': return href ? `tel:${href.replace(/^tel:/i, '').replace(/[^\d+]/g, '')}` : null
    case 'file': return ref ? r.assetUrl?.(ref) ?? null : null
    case 'anchor': return anchor || null
  }
  return null
}
