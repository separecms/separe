#!/usr/bin/env node
// Typechecks examples/next-site against this checkout's client (the gate "next example"; CONTRIBUTING § The Next.js
// example). The example depends on the published client (`separe` from npm; `npm run dev:local` there installs the
// packed dist/separe instead), which is older than this checkout; here `separe` and every subpath it exports
// (packages/separe/package.json) resolve to the sources in sdk/ and plugins/, so a change to the SDK's types that
// breaks the example fails at once.
// The full `next build` needs a running, seeded server: it is in the release checklist and e2e/tests/next-example.spec.ts.
//
//   node scripts/check-next-example.mjs            install the example's dependencies when missing, then typecheck
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const ROOT = resolve(import.meta.dirname, '..')
const SITE = join(ROOT, 'examples/next-site')
const run = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' }).status ?? 1

if (!existsSync(join(SITE, 'node_modules/next/package.json'))) {
  console.log('check-next-example: installing the example\'s dependencies (npm ci in examples/next-site)')
  if (run('npm', ['ci', '--no-audit', '--no-fund', '--ignore-scripts'], SITE) !== 0) process.exit(1)
}

// separe → sdk/index.d.ts, separe/next/seo → plugins/seo/next.d.ts, …: the `types` of each export.
const { exports } = JSON.parse(readFileSync(join(ROOT, 'packages/separe/package.json'), 'utf8'))
const paths = {}
for (const [key, target] of Object.entries(exports)) {
  const types = typeof target === 'object' ? target.types : null
  if (!types) continue
  paths[key === '.' ? 'separe' : `separe/${key.slice(2)}`] = [relative(SITE, join(ROOT, 'packages/separe', types.replace('./sdk/', '../../sdk/').replace('./plugins/', '../../plugins/')))]
}
// The example's own aliases (tsconfig.json): `@/*` and the Blocks kit plugin's website module (separe-plugin-blocks-kit/*).
Object.assign(paths, JSON.parse(readFileSync(join(SITE, 'tsconfig.json'), 'utf8')).compilerOptions?.paths ?? { '@/*': ['./*'] })

const config = join(SITE, '.tsconfig.check.json')
writeFileSync(config, JSON.stringify({
  extends: './tsconfig.json',
  compilerOptions: { noEmit: true, incremental: false, paths },
  include: ['**/*.ts', '**/*.tsx'],
  exclude: ['node_modules', '.next'],
}, null, 2))
try {
  const status = run(join(ROOT, 'node_modules/.bin/tsc'), ['-p', config, ...process.argv.slice(2)], SITE)
  if (status !== 0) { console.error('check-next-example: examples/next-site does not typecheck against this checkout\'s client'); process.exit(1) }
  console.log('check-next-example: examples/next-site typechecks against sdk/ and plugins/')
} finally {
  rmSync(config, { force: true })
}
