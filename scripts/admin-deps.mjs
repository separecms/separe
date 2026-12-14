#!/usr/bin/env node
// TES-836: the Studio's dependencies before its build (npm run build:admin), installed only when needed.
//
//   node scripts/admin-deps.mjs
//
// - admin/node_modules is a symlink (a worktree that shares the main checkout's install, AGENTS.md § Multi-agent
//   workstreams): nothing is installed. `npm install` would replace the link with a fresh install of about 600 MB in
//   every worktree.
// - admin/node_modules was installed by this script for the same admin/package.json and admin/package-lock.json (a
//   hash of both in admin/node_modules/.separe-deps): nothing is installed.
// - Otherwise: `npm --prefix admin install`, then the hash is written.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const admin = join(import.meta.dirname, '..', 'admin')
const modules = join(admin, 'node_modules')
const stamp = join(modules, '.separe-deps')

if (existsSync(modules) && lstatSync(modules).isSymbolicLink()) {
  console.log('admin-deps: admin/node_modules is a link to another checkout; not installing')
  process.exit(0)
}
const hash = createHash('sha256')
for (const f of ['package.json', 'package-lock.json']) hash.update(existsSync(join(admin, f)) ? readFileSync(join(admin, f)) : '')
const want = hash.digest('hex')
if (existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === want) process.exit(0)

const r = spawnSync('npm', ['--prefix', admin, 'install', '--no-audit', '--no-fund'], { stdio: 'inherit' })
if (r.status !== 0) process.exit(r.status ?? 1)
writeFileSync(stamp, `${want}\n`)
