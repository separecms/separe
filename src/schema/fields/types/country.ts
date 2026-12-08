// country (TES-445): an ISO 3166-1 alpha-2 code in upper case ("SK"). The table (codes, English names, continents,
// calling codes) is sdk/countries.js, shared with the Studio and websites; names in any language come from
// Intl.DisplayNames. options.countries is an allow-list, options.exclude removes codes, options.priority pins codes
// at the top of the Studio's picker. Several countries: { type: 'array', of: [{ type: 'country' }] }.
import { defineFieldType, json, setting, type AnyField, type MetaIssue } from '../registry.ts'
import { settingPath } from '../check.ts'
import { allowedCountryCodes, getCountry, isCountryCode, toCountryCode } from '../../../../sdk/countries.js'

const LISTS = ['countries', 'exclude', 'priority'] as const
const listOf = (f: AnyField, key: string): string[] | undefined => {
  const v = setting<unknown>(f, key)
  return Array.isArray(v) && v.every((x) => typeof x === 'string') ? v as string[] : undefined
}
const optionsOf = (f: AnyField) => ({ countries: listOf(f, 'countries'), exclude: listOf(f, 'exclude'), priority: listOf(f, 'priority') })
/** The allowed codes when the field narrows them (allow-list or exclusions), else null (every country). */
export function countryAllowList(f: AnyField): string[] | null {
  const o = optionsOf(f)
  return o.countries?.length || o.exclude?.length ? allowedCountryCodes(o) : null
}
const CODE = { type: 'string', pattern: '^[A-Z]{2}$', description: 'ISO 3166-1 alpha-2, upper case' }
const sample = (codes: string[]) => (codes.length > 12 ? `${codes.slice(0, 12).join(', ')} … (${codes.length})` : codes.join(', '))
/** What the field allows, in words: the allow-list, or (exclusions only) the codes it leaves out. */
const allowedText = (f: AnyField, allowed: string[]) => {
  const o = optionsOf(f)
  return o.countries?.length ? `one of ${sample(allowed)}` : `any country except ${(o.exclude ?? []).join(', ')}`
}

export const countryType = defineFieldType({
  name: 'country', title: 'Country', category: 'location', primitive: 'string',
  description: 'A country as its ISO 3166-1 alpha-2 code in upper case ("SK"; XK for Kosovo). options.countries limits the choice, ' +
    'options.exclude removes codes, options.priority lists codes shown first in the Studio. Several countries: an array of country. ' +
    'Websites show the name in any language with countryName(code, locale) from separe/countries.',
  checkDef(f, ctx) {
    const out: MetaIssue[] = []
    for (const key of LISTS) {
      const raw = setting<unknown>(f, key)
      if (raw === undefined) continue
      const path = settingPath(f, key, ctx.path)
      if (!Array.isArray(raw) || !raw.every((x) => typeof x === 'string')) { out.push({ path, message: `${key} must be an array of country codes like ["SK", "CZ"]` }); continue }
      raw.forEach((code, i) => {
        if (isCountryCode(code)) return
        const known = getCountry(code)
        out.push({ path: `${path}[${i}]`, message: known
          ? `Write ${json(code)} as the upper-case alpha-2 code ${json(known.code)}`
          : `Unknown country code ${json(code)}: use an ISO 3166-1 alpha-2 code in upper case, e.g. "SK" or "DE" (GET /v1/field-types lists the type)` })
      })
    }
    const o = optionsOf(f)
    const allowed = countryAllowList(f)
    if (allowed && !allowed.length) out.push({ path: settingPath(f, 'countries', ctx.path), message: 'countries and exclude leave no country to choose' })
    if (allowed && o.priority) {
      const outside = o.priority.filter((c) => isCountryCode(c) && !allowed.includes(c))
      if (outside.length) out.push({ path: settingPath(f, 'priority', ctx.path), message: `priority lists ${outside.join(', ')}, which the field does not allow` })
    }
    return out
  },
  validate(value, f, ctx) {
    if (typeof value !== 'string') return [ctx.mismatch('country code like "SK"', value)]
    if (!isCountryCode(value)) {
      const known = getCountry(value)
      return [{ code: 'invalid_country', level: 'error', received: value, stop: true, message: `${json(value)} is not an ISO 3166-1 alpha-2 country code`,
        hint: known ? `Send ${json(known.code)}` : 'Send the alpha-2 code in upper case, e.g. "SK", "DE" or "US" (XK for Kosovo)' }]
    }
    const allowed = countryAllowList(f)
    if (allowed && !allowed.includes(value)) {
      return [{ code: 'country_not_allowed', level: 'error', received: value, stop: true, message: `${value} is not one of the countries this field allows`, hint: `Use ${allowedText(f, allowed)}` }]
    }
  },
  // Agents send names and other spellings: "sk", "SVK", "703" and "Slovakia" become "SK". Unknown input stays as sent (validation reports it).
  normalize: (v) => (typeof v === 'string' ? toCountryCode(v) ?? v.trim() : v),
  tsType: (f) => {
    const allowed = countryAllowList(f)
    return allowed ? allowed.map((c) => json(c)).join(' | ') : 'CountryCode'
  },
  agentHint: (f) => {
    const allowed = countryAllowList(f)
    return `an ISO 3166-1 alpha-2 code in upper case, e.g. "SK"${allowed ? ` (${allowedText(f, allowed)})` : ''}; "sk", "SVK" and "Slovakia" are accepted`
  },
  describe: (f) => { const allowed = countryAllowList(f); return allowed && allowed.length <= 12 ? `country(${allowed.join('|')})` : 'country' },
  groq: 'the stored value is the code: *[_type == "store" && country == "SK"], *[_type == "store" && country in ["SK", "CZ"]]; for an array of country, "SK" in countries',
  optionsSchema: {
    type: 'object',
    properties: {
      countries: { type: 'array', items: CODE, title: 'Allowed countries', description: 'Alpha-2 codes; empty = every country' },
      exclude: { type: 'array', items: CODE, title: 'Excluded countries' },
      priority: { type: 'array', items: CODE, title: 'Shown first', description: 'Codes pinned at the top of the picker, in this order' },
    },
  },
})
