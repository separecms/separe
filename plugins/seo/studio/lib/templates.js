// Templates people make in the Studio (the plugin option `cardTemplates`): what may be stored, and the layouts a new one
// starts from. Pure: the server checks a save with it, the builder shows the same problems while someone works.

/** How many templates a project keeps. */
export const MAX_TEMPLATES = 50
export const TEMPLATE_NAME = /^[a-z][a-zA-Z0-9-]{0,47}$/

/** The four built-in templates as layouts: a new template made from one looks close to it and can be changed block by block. */
export const STARTERS = {
  standard: {
    image: { place: 'right', size: 'half' }, ground: 'background',
    top: [{ block: 'logo' }, { block: 'siteName' }],
    middle: [{ block: 'eyebrow' }, { block: 'title', size: 'm', lines: 3 }, { block: 'subtitle', lines: 3 }],
    bottom: [{ block: 'line' }, { block: 'siteAddress' }],
  },
  split: {
    image: { place: 'left', size: 'half' }, ground: 'accent',
    top: [{ block: 'logo' }, { block: 'siteName' }],
    middle: [{ block: 'eyebrow' }, { block: 'title', size: 'm', lines: 4 }],
    bottom: [{ block: 'siteAddress' }],
  },
  banner: {
    image: { place: 'behind' }, ground: 'background',
    top: [{ block: 'logo' }, { block: 'siteName' }],
    middle: [],
    bottom: [],
  },
  minimal: {
    image: { place: 'none' }, ground: 'background',
    top: [{ block: 'line' }],
    middle: [{ block: 'eyebrow' }, { block: 'title', size: 'l', lines: 3 }, { block: 'subtitle', lines: 2 }],
    bottom: [{ block: 'logo' }, { block: 'siteName' }, { block: 'siteAddress' }],
  },
}
STARTERS.banner.middle = [{ block: 'eyebrow' }, { block: 'title', size: 'm', lines: 3 }]
STARTERS.banner.bottom = [{ block: 'siteAddress' }]

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

/** The stored templates, as saved. */
export const storedTemplates = (options) => (Array.isArray(options?.cardTemplates) ? options.cardTemplates.filter((t) => isObj(t) && typeof t.name === 'string') : [])

/** A name for a title: "Price tag" → "price-tag", with a number when it is taken. */
export function templateNameFor(title, taken = []) {
  const plain = String(title ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').replace(/-+$/, '').slice(0, 40).replace(/-+$/, '')
  const base = plain || 'template'
  if (!taken.includes(base)) return base
  for (let i = 2; ; i++) if (!taken.includes(`${base}-${i}`)) return `${base}-${i}`
}
