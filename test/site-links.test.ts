// TES-753: the Studio's links to separe.dev. A module's page slug is its id with `_` as `-`; a plugin's is its name.
// Every module and first-party plugin of the catalogs the website builds from gets an address of that form.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { siteCatalogUrl } from '../admin/src/lib/site-links.ts'

test('module and plugin pages on separe.dev', () => {
  assert.equal(siteCatalogUrl('module', 'type_locks'), 'https://separe.dev/modules/type-locks/')
  assert.equal(siteCatalogUrl('module', 'ai'), 'https://separe.dev/modules/ai/')
  assert.equal(siteCatalogUrl('plugin', 'seo-insights'), 'https://separe.dev/plugins/seo-insights/')
  const ids = (file: string) => {
    const j = JSON.parse(readFileSync(new URL(`../docs/releases/${file}.json`, import.meta.url), 'utf8'))
    const list = Array.isArray(j) ? j : (j[file] ?? Object.values(j)[0])
    return (Array.isArray(list) ? list : Object.keys(list)).map((x: any) => x.id ?? x.name ?? x) as string[]
  }
  for (const id of ids('modules')) assert.match(siteCatalogUrl('module', id), /^https:\/\/separe\.dev\/modules\/[a-z0-9-]+\/$/)
  for (const id of ids('plugins')) assert.equal(siteCatalogUrl('plugin', id), `https://separe.dev/plugins/${id}/`)
})
