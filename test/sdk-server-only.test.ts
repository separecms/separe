// TES-496: separe/next, separe/next/live and separe/next/revalidate read tokens and secrets, so the package exports
// the real modules under the `react-server` condition only (Server Components, Route Handlers, Server Actions, the
// proxy). Any other import (a client component, plain Node, webpack reading a metadata image file's `size`) gets a
// stub that loads, and whose exports throw a clear error when they are called or rendered.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const ROOT = resolve(import.meta.dirname, '..')
const ENTRIES = { 'separe/next': 'index', 'separe/next/live': 'live', 'separe/next/revalidate': 'revalidate' } as const
type Exports = Record<string, string | { types?: string; 'react-server'?: string; default?: string }>

/** Runs a module in a fresh Node from the repository root (the root package.json is `separe`, so self-imports resolve). */
function node(code: string, conditions: string[] = []) {
  return spawnSync(process.execPath, [...conditions.map((c) => `--conditions=${c}`), '--input-type=module', '-e', code], { cwd: ROOT, encoding: 'utf8' })
}

test('server-only entries: both manifests export the real module under react-server and a stub otherwise, with the real types', () => {
  for (const file of ['package.json', 'packages/separe/package.json']) {
    const { exports } = JSON.parse(readFileSync(join(ROOT, file), 'utf8')) as { exports: Exports }
    for (const [entry, base] of Object.entries(ENTRIES)) {
      const target = exports[`./${entry.slice('separe/'.length)}`]
      assert.deepEqual(target, { types: `./sdk/next/${base}.d.ts`, 'react-server': `./sdk/next/${base}.js`, default: `./sdk/next/${base}-stub.js` }, `${file}: ${entry}`)
      assert.deepEqual(Object.keys(target as object), ['types', 'react-server', 'default'], `${file}: ${entry}: types first, default last`)
    }
  }
})

test('server-only entries: without react-server the stub loads, and every export throws server_only when it is used', async () => {
  for (const entry of Object.keys(ENTRIES)) {
    const mod = await import(entry) as Record<string, unknown> // loads: webpack reads metadata image files this way
    assert.ok(Object.keys(mod).length > 0, entry)
    for (const [name, value] of Object.entries(mod)) {
      assert.equal(typeof value, 'function', `${entry}: ${name} is a function (or component) stand-in`)
      assert.equal((value as { name: string }).name, name, `${entry}: ${name} keeps its name`)
      assert.throws(() => (value as (...a: unknown[]) => unknown)({}), (err: Error & { code?: string }) => {
        assert.equal(err.name, 'SepareServerOnlyError')
        assert.equal(err.code, 'server_only')
        assert.ok(err.message.startsWith(`${name} from ${entry} is server-only: `), err.message)
        assert.match(err.message, /Server Component, a Route Handler or a Server Action/)
        assert.match(err.message, /'use client'/)
        assert.match(err.message, /--conditions=react-server/)
        return true
      }, `${entry}: ${name}`)
    }
  }
})

test('server-only entries: with react-server the real modules load; plain Node gets the stub', () => {
  // separe/next/live needs react (a peer of the host app), so it is resolved, not loaded.
  const r = node(`
    const next = await import('separe/next')
    const revalidate = await import('separe/next/revalidate')
    console.log(JSON.stringify({ html: next.htmlLang({ tag: 'de-AT', dir: 'ltr' }), revalidate: Object.keys(revalidate).sort(), live: import.meta.resolve('separe/next/live') }))`, ['react-server'])
  assert.equal(r.status, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.deepEqual(out.html, { lang: 'de-AT', dir: 'ltr' })
  assert.deepEqual(out.revalidate, ['POST', 'createRevalidateHandler'])
  assert.match(out.live, /\/sdk\/next\/live\.js$/)
  const plain = node(`
    const { createRevalidateHandler } = await import('separe/next/revalidate')
    console.log(import.meta.resolve('separe/next/revalidate'))
    createRevalidateHandler({ secret: 's' })`)
  assert.match(plain.stdout, /\/sdk\/next\/revalidate-stub\.js$/m, 'the import itself succeeds')
  assert.notEqual(plain.status, 0)
  assert.match(plain.stderr, /createRevalidateHandler from separe\/next\/revalidate is server-only/)
  assert.doesNotMatch(plain.stderr, /was imported in the browser/, 'the import warning is for browsers only')
})

test('server-only entries: each stub has exactly the real module\'s exports (bundlers link the names)', async () => {
  const real = async (base: string): Promise<string[]> => {
    if (base !== 'live') return Object.keys(await import(`../sdk/next/${base}.js`))
    // live.js imports react (a peer of the host app); its exports are read from the source.
    const src = readFileSync(join(ROOT, 'sdk/next/live.js'), 'utf8')
    return [...src.matchAll(/^export\s+(?:async\s+)?function\s+(\w+)/gm)].map((m) => m[1])
      .concat([...src.matchAll(/^export\s*\{([^}]*)\}/gm)].flatMap((m) => m[1].split(',').map((p) => p.trim().split(/\s+as\s+/).pop()!.trim())))
  }
  for (const base of Object.values(ENTRIES)) {
    const stub = Object.keys(await import(`../sdk/next/${base}-stub.js`))
    assert.deepEqual(stub.sort(), (await real(base)).sort(), `sdk/next/${base}-stub.js`)
  }
})

test('server-only entries: in a browser in development the stub logs one console error at import', async () => {
  const g = globalThis as { window?: unknown }
  const errors: string[] = []
  const orig = console.error
  g.window = {}
  console.error = (msg: string) => { errors.push(msg) }
  try {
    const internal = '../sdk/next/server-only.js' // internal module without declarations
    const { warnServerOnlyImport } = await import(internal) as { warnServerOnlyImport: (entry: string) => void }
    warnServerOnlyImport('separe/next/live')
  } finally {
    console.error = orig
    delete g.window
  }
  assert.equal(errors.length, 1)
  assert.match(errors[0], /^\[separe\] separe\/next\/live was imported in the browser\. It is server-only/)
})
