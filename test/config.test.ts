// TES-517 (B10): the one table of environment variables (src/config.ts): typed reads, defaults, and the rule that
// nothing else in src/ reads process.env. The docs list generated from the table is checked by
// scripts/check-docs-coverage.mjs (test/docs-coverage.test.ts runs it against the repository).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { ENV, OTHER_ENV, env, loadConfig, publicEnvNames, type EnvVar } from '../src/config.ts'
import { renderEnvReference, withEnvReference, START, END } from '../scripts/env-reference.mjs'

const ROOT = join(import.meta.dirname, '..')

test('the table: every variable has a type, a group and a description; the count stays near 50', () => {
  const names = Object.keys(ENV)
  for (const [name, v] of Object.entries(ENV) as [string, EnvVar][]) {
    assert.ok(['string', 'number', 'boolean', 'list', 'secret'].includes(v.type), name)
    assert.ok(v.description.length > 10 && !/[<>`]/.test(v.description), `${name}: a plain description (it is rendered into the docs)`)
    if (v.default !== undefined && v.type === 'number') assert.equal(typeof v.default, 'number', name)
    if (v.default !== undefined && v.type === 'boolean') assert.equal(typeof v.default, 'boolean', name)
    assert.equal(name.startsWith('SEPARE_'), !v.external, `${name}: only variables of other tools lack the prefix`)
    assert.ok(!(name in OTHER_ENV), `${name} is read by the server, so it is not in OTHER_ENV`)
  }
  const separe = publicEnvNames().filter((n) => n.startsWith('SEPARE_'))
  assert.ok(separe.length <= 55, `${separe.length} public SEPARE_* variables: a new one needs a reason (a setting with a Studio home has no variable)`)
  assert.equal(new Set(names).size, names.length)
})

test('typed reads: trimmed text, numbers, flags, lists and secrets, with the defaults of the table', () => {
  assert.equal(env.raw('SEPARE_HOST', { SEPARE_HOST: '  ' }), undefined, 'empty counts as unset')
  assert.equal(env.raw('SEPARE_HOST', { SEPARE_HOST: ' ::1 ' }), '::1')
  assert.equal(env.str('SEPARE_HOST', {}), '0.0.0.0')
  assert.equal(env.str('SEPARE_UPDATE_URL', {}), undefined)
  assert.equal(env.num('SEPARE_PORT', {}), 4400)
  assert.equal(env.num('SEPARE_PORT', { SEPARE_PORT: '8080' }), 8080)
  assert.equal(env.num('SEPARE_PORT', { SEPARE_PORT: 'eighty' }), 4400, 'not a number: the default')
  // TES-529: the port rule (the Docker image sets neither, so a platform's PORT works): SEPARE_PORT, else PORT, else 4400.
  assert.equal(loadConfig({}, {}).port, 4400)
  assert.equal(loadConfig({}, { PORT: '8080' }).port, 8080)
  assert.equal(loadConfig({}, { PORT: '8080', SEPARE_PORT: '4401' }).port, 4401)
  assert.equal(loadConfig({}, { PORT: '8080', SEPARE_PORT: ' ' }).port, 8080, 'an empty SEPARE_PORT is unset')
  assert.equal(loadConfig({}, { PORT: '10000' }).publicUrl, 'http://localhost:10000')
  assert.equal(env.num('SEPARE_QUERY_CACHE_MAX_MB', { SEPARE_QUERY_CACHE_MAX_MB: '0' }), 0, 'zero is a value')
  assert.equal(env.positive('SEPARE_MAX_BODY_MB', { SEPARE_MAX_BODY_MB: '0' }), 32, 'a limit cannot be removed by 0 or a typo')
  assert.equal(env.positive('SEPARE_MAX_BODY_MB', { SEPARE_MAX_BODY_MB: '8' }), 8)
  for (const v of ['1', 'true', 'ON', 'yes']) assert.equal(env.bool('SEPARE_UPDATE_CHECK', { SEPARE_UPDATE_CHECK: v }), true, v)
  for (const v of ['0', 'false', 'off', 'No']) assert.equal(env.bool('SEPARE_UPDATE_CHECK', { SEPARE_UPDATE_CHECK: v }), false, v)
  assert.equal(env.bool('SEPARE_UPDATE_CHECK', {}), true, 'on by default')
  assert.equal(env.bool('SEPARE_UPDATE_CHECK', { SEPARE_UPDATE_CHECK: 'maybe' }), true, 'anything else is the default')
  assert.equal(env.flag('SEPARE_ALLOW_PRIVATE_NETWORK', {}), undefined, 'no default: unset is a third state')
  assert.deepEqual(env.list('SEPARE_ALLOWED_HOSTS', { SEPARE_ALLOWED_HOSTS: ' a.test, b.test  c.test,' }), ['a.test', 'b.test', 'c.test'])
  assert.equal(env.secret('SEPARE_SECRET_KEY', { SEPARE_SECRET_KEY: ' k ' }), ' k ', 'a secret is not trimmed')
  assert.equal(env.secret('SEPARE_SECRET_KEY', { SEPARE_SECRET_KEY: '' }), undefined)
  const e: Record<string, string | undefined> = {}
  env.set('SEPARE_DATA_DIR', '/x', e)
  assert.equal(env.isSet('SEPARE_DATA_DIR', e), true)
  env.unset('SEPARE_DATA_DIR', e)
  assert.equal(env.isSet('SEPARE_DATA_DIR', e), false)
})

test('loadConfig reads another environment; SEPARE_PORT wins over PORT; settings with a Studio home are not read', () => {
  const c = loadConfig({}, { PORT: '3000', SEPARE_DATA_DIR: 'd', SEPARE_MEDIA_HOSTS: 'A.test, b.test', SEPARE_BASE_DOMAIN: 'api.example.com' })
  assert.equal(c.port, 3000)
  assert.equal(c.publicUrl, 'http://localhost:3000')
  assert.deepEqual(c.mediaHosts, ['a.test', 'b.test'])
  assert.equal(c.baseDomain, undefined, 'the base domain is the setting of Server admin › Site address')
  assert.equal(loadConfig({}, { PORT: '3000', SEPARE_PORT: '4500' }).port, 4500)
  assert.equal(loadConfig({}, {}).host, '0.0.0.0', 'every interface by default')
  assert.equal(loadConfig({}, { SEPARE_HOST: '127.0.0.1' }).host, '127.0.0.1')
  assert.equal(loadConfig({}, { SEPARE_MAX_IMAGE_MB: '1' }).maxImageBytes, 1024 * 1024)
})

test('nothing in src/ reads process.env except the table', () => {
  // Code a website or a person copies (snippets, templates) names process.env on purpose; so do comments.
  const snippets = ['src/forms/snippets.ts', 'src/setup/templates.ts', 'src/content/dataset-detail.ts', 'src/preview/check.ts']
  const offenders: string[] = []
  const walk = (dir: string) => {
    for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`
      if (e.isDirectory()) { walk(rel); continue }
      if (!e.name.endsWith('.ts') || rel === 'src/config.ts' || snippets.includes(rel)) continue
      readFileSync(join(ROOT, rel), 'utf8').split('\n').forEach((line, i) => {
        const code = line.replace(/\/\/.*$/, '').replace(/^\s*\*.*$/, '')
        if (/\bprocess\.env\b/.test(code)) offenders.push(`${rel}:${i + 1}`)
      })
    }
  }
  walk('src')
  assert.deepEqual(offenders, [], 'read variables through env.* of src/config.ts (add the variable to the ENV table)')
})

test('the reference page: the generated list is built from the table and is current', () => {
  const md = renderEnvReference(ENV)
  for (const name of publicEnvNames()) assert.ok(md.includes(`**\`${name}\`**`), name)
  assert.ok(!md.includes('SEPARE_EXEC_LOG'), 'test hooks are not listed')
  assert.match(md, /\*\*`SEPARE_PORT`\*\*: The port the server listens on\. Number\. Default: `4400`\./)
  const page = readFileSync(join(ROOT, 'docs/reference/configuration.md'), 'utf8')
  assert.equal(withEnvReference(page, ENV), page, 'run: node --disable-warning=ExperimentalWarning scripts/env-reference.mjs')
  assert.equal(withEnvReference('no markers', ENV), null)
  assert.equal(withEnvReference(`a\n${START}\nold\n${END}\nb`, ENV), `a\n${START}\n\n${md}\n\n${END}\nb`)
})
