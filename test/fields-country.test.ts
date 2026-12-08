// TES-445: the country field type (an ISO 3166-1 alpha-2 code) end to end: meta-validation of its options, loose input
// normalized on write, the denial codes, typegen, JSON Schema, the agent digest, and the shared table in separe/countries.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './fields-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { inferQueryType } from '../src/query/typegen.ts'
import { schemaJsonSchema } from '../src/schema/jsonschema.ts'
import { schemaDigest } from '../src/schema/digest.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { describeFieldTypeDef, getFieldType } from '../src/schema/fields/index.ts'
import type { SchemaDefinition } from '../src/schema/types.ts'
import { COUNTRIES, COUNTRY_CODES, allowedCountryCodes, countryFlag, countryList, countryName, getCountry, isCountryCode, toCountryCode } from '../sdk/countries.js'

const SCHEMA: SchemaDefinition = { types: [{
  name: 'store', type: 'document', fields: [
    { name: 'title', type: 'string' },
    { name: 'country', type: 'country', options: { priority: ['SK', 'CZ'] } },
    { name: 'region', type: 'country', options: { countries: ['SK', 'CZ', 'AT'] } },
    { name: 'notHere', type: 'country', options: { exclude: ['RU', 'BY'] } },
    { name: 'markets', type: 'array', of: [{ type: 'country' }] },
  ],
}] }

test('meta-validation: the options are lists of upper-case alpha-2 codes; unknown codes name the fix', () => {
  assert.deepEqual(checkSchema(SCHEMA), [])
  const issues = (options: Record<string, unknown>) => checkSchema({ types: [{ name: 'x', type: 'document', fields: [{ name: 'c', type: 'country', options }] }] } as never)
  const unknown = issues({ countries: ['SK', 'XX'] })
  assert.equal(unknown.length, 1)
  assert.equal(unknown[0].path, 'types[0].fields[0].options.countries[1]')
  assert.match(unknown[0].message, /Unknown country code "XX".*alpha-2 code in upper case, e\.g\. "SK"/)
  const lower = issues({ priority: ['sk', 'SVK'] })
  assert.deepEqual(lower.map((i) => i.message), ['Write "sk" as the upper-case alpha-2 code "SK"', 'Write "SVK" as the upper-case alpha-2 code "SK"'])
  assert.match(issues({ exclude: 'SK' })[0].message, /exclude must be an array of country codes/)
  assert.match(issues({ countries: ['SK'], priority: ['SK', 'DE'] })[0].message, /priority lists DE, which the field does not allow/)
  assert.match(issues({ countries: ['SK'], exclude: ['SK'] })[0].message, /leave no country/)
  // Field-level spelling works too, as for every type setting.
  assert.equal(checkSchema({ types: [{ name: 'x', type: 'document', fields: [{ name: 'c', type: 'country', countries: ['QQ'] }] }] } as never)[0].path, 'types[0].fields[0].countries[0]')
})

test('values: codes, alpha-3, numeric codes and English names become the alpha-2 code; arrays too', () => {
  const { write } = setup(SCHEMA)
  const ok = write('store', { title: 'A', country: 'sk', region: 'Austria', notHere: 'SVK', markets: ['de', 'CZE', 'Slovakia', '040'] })
  assert.deepEqual(ok.codes, [])
  assert.equal(ok.doc.country, 'SK')
  assert.equal(ok.doc.region, 'AT')
  assert.equal(ok.doc.notHere, 'SK')
  assert.deepEqual(ok.doc.markets, ['DE', 'CZ', 'SK', 'AT'])
  assert.equal(write('store', { title: 'K', country: 'xk' }).doc.country, 'XK', 'Kosovo (user-assigned) is accepted')
})

test('denials: an unknown code fails invalid_country, a code outside the allow-list or excluded fails country_not_allowed', () => {
  const { write } = setup(SCHEMA)
  const bad = write('store', { title: 'B', country: 'XX', region: 'DE', notHere: 'RU', markets: ['SK', 'ZZ'] })
  assert.deepEqual(bad.codes.sort(), ['country:invalid_country', 'markets[1]:invalid_country', 'notHere:country_not_allowed', 'region:country_not_allowed'])
  const issue = (path: string) => bad.errors.find((e) => e.path === path)!
  assert.match(String(issue('country').hint), /alpha-2 code in upper case, e\.g\. "SK"/)
  assert.equal(issue('region').hint, 'Use one of AT, CZ, SK')
  assert.equal(issue('notHere').hint, 'Use any country except RU, BY')
  assert.ok(write('store', { title: 'C', country: 42 }).codes.includes('country:type_mismatch'))
})

test('typegen: CountryCode (every code) unless the field has an allow-list; written only when used', () => {
  const ts = generateTypes(SCHEMA, ['en'])
  assert.equal(ts.match(/export type CountryCode =/g)?.length, 1)
  assert.match(ts, /export type CountryCode =\n {2}\| "AD" \| "AE"/)
  assert.ok(ts.includes('"XK"'))
  assert.match(ts, /\n {2}country\?: CountryCode\n/)
  assert.match(ts, /\n {2}region\?: "AT" \| "CZ" \| "SK"\n/)
  assert.match(ts, /\n {2}markets\?: Array<CountryCode>\n/)
  assert.doesNotMatch(generateTypes({ types: [{ name: 'p', type: 'document', fields: [{ name: 'region', type: 'country', options: { countries: ['SK'] } }] }] }, ['en']), /CountryCode/)
  assert.doesNotMatch(generateTypes({ types: [{ name: 'p', type: 'document', fields: [{ name: 't', type: 'string' }] }] }, ['en']), /CountryCode/)
  // Query result types use the same types.
  assert.equal(inferQueryType(SCHEMA, ['en'], '*[_type == "store"][0].region'), '"AT" | "CZ" | "SK" | null')
  assert.equal(inferQueryType(SCHEMA, ['en'], '*[_type == "store"][0].country'), 'CountryCode | null')
})

test('JSON Schema: a shared enum of every code, or the allow-list', () => {
  const js = schemaJsonSchema(SCHEMA, { locales: ['en'] }) as any
  const props = js.$defs.store.properties
  assert.deepEqual(props.country, { $ref: '#/$defs/separe.countryCode' })
  assert.deepEqual(props.region, { type: 'string', enum: ['AT', 'CZ', 'SK'] })
  assert.equal(props.notHere.enum.length, 248)
  assert.deepEqual(props.markets.items, { $ref: '#/$defs/separe.countryCode' })
  assert.equal(js.$defs['separe.countryCode'].enum.length, 250)
})

test('agents: the field type catalogue and the schema digest describe the type', () => {
  const t = describeFieldTypeDef(getFieldType('country')!)
  assert.equal(t.category, 'location')
  assert.equal(t.stores, 'string')
  assert.match(t.agentHint, /alpha-2 code in upper case, e\.g\. "SK"/)
  assert.match(String(t.groq), /country == "SK"/)
  const d = schemaDigest(new SchemaIndex(SCHEMA), { dataset: 'production', locales: ['en'], defaultLocale: 'en' })
  assert.match(d, /region:country\(AT\|CZ\|SK\)/)
  assert.match(d, /markets:country\[\]/)
})

test('separe/countries: the table, names in any language with an English fallback, flags and lookups', () => {
  assert.equal(COUNTRIES.length, 250)
  assert.equal(COUNTRY_CODES.length, 250)
  assert.deepEqual(getCountry('sk'), { code: 'SK', alpha3: 'SVK', numeric: '703', name: 'Slovakia', continent: 'EU', callingCodes: ['+421'], userAssigned: false })
  assert.equal(getCountry('SVK')?.code, 'SK')
  assert.equal(getCountry(703)?.code, 'SK')
  assert.equal(getCountry('XK')?.alpha3, 'XKX')
  assert.equal(getCountry('XK')?.numeric, null)
  assert.equal(getCountry('QQ'), undefined)
  assert.equal(isCountryCode('SK'), true)
  assert.equal(isCountryCode('sk'), false)
  assert.equal(isCountryCode('SVK'), false)
  assert.equal(countryName('DE', 'sk'), 'Nemecko')
  assert.equal(countryName('CZ', 'de'), 'Tschechien')
  assert.equal(countryName('DE', 'en'), 'Germany')
  assert.equal(countryName('DE'), 'Germany')
  assert.equal(countryName('SK', 'not a locale!'), 'Slovakia', 'an invalid locale falls back to the English name')
  assert.equal(countryName('QQ', 'en'), '')
  assert.equal(countryFlag('sk'), '🇸🇰')
  assert.equal(countryFlag('QQ'), '')
  assert.equal(toCountryCode('slovakia'), 'SK')
  assert.equal(toCountryCode('Česko'), undefined, 'names only in English')
  assert.equal(toCountryCode('czechia'), 'CZ')
  assert.deepEqual(allowedCountryCodes({ countries: ['SK', 'CZ', 'AT'], exclude: ['CZ'] }), ['AT', 'SK'])
  const list = countryList('sk', { countries: ['DE', 'AT', 'SK', 'CZ'], priority: ['SK'] })
  assert.deepEqual(list.map((c) => [c.code, c.label, c.priority]), [['SK', 'Slovensko', true], ['CZ', 'Česko', false], ['DE', 'Nemecko', false], ['AT', 'Rakúsko', false]])
  assert.equal(list[0].flag, '🇸🇰')
})
