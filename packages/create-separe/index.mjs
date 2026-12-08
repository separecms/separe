#!/usr/bin/env node
// create-separe (WS-O; AA 0.21): `npm create separe my-cms` / `npx create-separe my-cms` sets up a Separe server.
// Makes a project directory with a package.json that depends on @separecms/server, installs it and runs
// `separe-server init` inside (the setup wizard: .env, secrets, database, email, first admin and project, and with
// --with docker,caddy,nginx,systemd the deployment files). Every flag after the directory goes to init (--yes,
// --server, --admin-email, --with, --json, …). TES-360: like `npm create sanity`, init asks for the starter schema
// (`--template clean|blog`), writes it to separe.config.ts and deploys it to the first project; the project depends on
// the separe client too, which that file imports and whose `npx separe schema deploy` deploys the next change.
// Before the packages are on npm, point it at the tarballs of `node scripts/pack.mjs`:
//   npx create-separe ../my-cms --from dist/separe-server-<version>.tgz
// (the separe tarball next to it is added too). Guide: docs/self-hosting/install-and-configure.md#create-separe.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { resolve, join, basename, dirname, relative, isAbsolute } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = dirname(realpathSync(fileURLToPath(import.meta.url)))
const VERSION = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')).version

const HELP = `npm create separe [dir] [-- separe-server init flags]
npx create-separe [dir] [options] [separe-server init flags]

  dir                  project directory to create (default: separe-site)
  --from <spec>        where @separecms/server comes from: an npm spec, a .tgz from scripts/pack.mjs, a git URL or
                       a folder (default: @separecms/server@${VERSION}; a checkout with packed tarballs uses dist/)
  --no-install         write the files only; run npm install and npx separe-server init yourself
  --package-manager <npm|pnpm|yarn|bun>
  --template <clean|blog>
                       the starter schema in separe.config.ts: clean (default: site settings with SEO defaults)
                       or blog (post, page, author, category); asked when not given
  Any other flag goes to separe-server init, e.g. --yes --admin-email you@example.com --project "My site"
  (--with docker,caddy writes Compose and proxy files; docs/self-hosting/install-and-configure.md)`

const argv = process.argv.slice(2)
if (argv.includes('--help') || argv.includes('-h')) { console.log(HELP); process.exit(0) }
// TES-473: a flag that takes a value and has none (last, or followed by another flag) is an error, never the default.
const take = (flag) => {
  const i = argv.indexOf(flag)
  if (i < 0) return undefined
  const v = argv[i + 1]
  if (v === undefined || v === '' || v.startsWith('-')) { console.error(`${flag} needs a value, e.g. ${flag === '--package-manager' ? '--package-manager pnpm' : `${flag} dist/separe-server-${VERSION}.tgz`}`); process.exit(1) }
  argv.splice(i, 2)
  return v
}
const has = (flag) => { const i = argv.indexOf(flag); if (i < 0) return false; argv.splice(i, 1); return true }
const from = take('--from')
const PACKAGE_MANAGERS = ['npm', 'pnpm', 'yarn', 'bun']
const startedWith = process.env.npm_config_user_agent?.split('/')[0]
const pm = take('--package-manager') ?? (PACKAGE_MANAGERS.includes(startedWith) ? startedWith : 'npm')
if (!PACKAGE_MANAGERS.includes(pm)) { console.error(`--package-manager must be npm, pnpm, yarn or bun (got "${pm}")`); process.exit(1) }
const noInstall = has('--no-install')
const dirArg = argv[0] && !argv[0].startsWith('-') ? argv.shift() : 'separe-site'
const dir = resolve(dirArg)
const json = argv.includes('--json')
const say = (s = '') => { if (!json) console.log(s) }
// TES-380: the two-line mark (sdk/cli/tty.ts LOGO_COMPACT) in the brand colour on a terminal; never with --json or in
// piped output. Sky on dark terminals (cobalt on light ones, COLORFGBG), ANSI 94 without truecolor; NO_COLOR,
// FORCE_COLOR and TERM=dumb as in the CLIs. separe-server init prints the full logo when its questions start.
const tty = !!process.stdout.isTTY && process.env.TERM !== 'dumb'
const fc = process.env.FORCE_COLOR
const colour = fc !== undefined && fc !== '' && fc !== '0' && fc !== 'false' ? true : tty && !process.env.NO_COLOR && fc !== '0' && fc !== 'false'
const light = /(^|;)(7|15)$/.test(process.env.COLORFGBG ?? '')
const brand = (s) => !colour ? s : fc === '3' || /^(truecolor|24bit)$/i.test(process.env.COLORTERM ?? '') ? `\x1b[38;2;${light ? '43;63;216' : '175;192;255'}m${s}\x1b[39m` : `\x1b[94m${s}\x1b[39m`
const dim = (s) => (colour ? `\x1b[2m${s}\x1b[22m` : s)
const bold = (s) => (colour ? `\x1b[1m${s}\x1b[22m` : s)

if (Number(process.versions.node.split('.')[0]) < 24) { console.error(`Separe needs Node.js 24 or newer (this is ${process.versions.node}).`); process.exit(1) }
if (existsSync(dir) && readdirSync(dir).filter((f) => f !== '.git').length) {
  console.error(`${dir} is not empty. Pick a new directory, or run \`npx separe-server init\` inside an existing project.`)
  process.exit(1)
}

/** A dependency spec as written in package.json: tarballs and folders become file: paths relative to the project. */
function specOf(s) {
  if (/^(file:|https?:|git[+:]|github:|npm:)/.test(s) || (!s.startsWith('.') && !isAbsolute(s) && !s.endsWith('.tgz'))) return s
  const abs = resolve(s)
  if (!existsSync(abs)) { console.error(`--from ${s}: no such file or folder`); process.exit(1) }
  const rel = relative(dir, abs) || '.'
  return `file:${rel.startsWith('../../') ? abs : rel}`
}

// Where the server comes from. A checkout (this script in packages/create-separe) with packed tarballs uses them.
const checkoutTarball = join(here, '..', '..', 'dist', `separe-server-${VERSION}.tgz`)
const serverFrom = from ?? (existsSync(checkoutTarball) ? checkoutTarball : null)
// TES-360: the separe client is a direct dependency: separe.config.ts imports separe/schema, and `npx separe` deploys it.
const dependencies = { '@separecms/server': serverFrom ? specOf(serverFrom) : VERSION, separe: VERSION }
// Before publishing, @separecms/server's dependency on separe resolves only with the separe tarball next to it.
const tarball = serverFrom && /separe-server-(.+)\.tgz$/.exec(serverFrom)
if (tarball) {
  const client = join(dirname(resolve(serverFrom)), `separe-${tarball[1]}.tgz`)
  if (existsSync(client)) dependencies.separe = specOf(client)
}
if (serverFrom && !tarball) delete dependencies.separe // a folder or git URL: its own dependency on separe applies

if (tty && !json) say(`\n  ${brand('▄▀▀▀▄')}  ${bold('Separe')} ${dim(VERSION)}\n  ${brand('█ ● █')}  ${dim(`Create a Separe server in ${relative(process.cwd(), dir) || '.'}`)}`)
mkdirSync(dir, { recursive: true })
const name = basename(dir).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'separe-site'
writeFileSync(join(dir, 'package.json'), JSON.stringify({
  name, private: true, type: 'module',
  scripts: { start: 'separe-server serve', doctor: 'separe-server doctor', separe: 'separe-server' },
  dependencies,
  engines: { node: '>=24' },
}, null, 2) + '\n')
say(`\n  Created ${relative(process.cwd(), dir) || '.'}/package.json (@separecms/server ${dependencies['@separecms/server']})`)

if (noInstall) {
  say(`\n  Next:\n    cd ${relative(process.cwd(), dir) || '.'}\n    ${pm} install\n    npx separe-server init\n`)
  process.exit(0)
}
say(`  Installing with ${pm}…`)
// On Windows npm, pnpm and yarn are .cmd files, which Node only starts through the shell (the name and the flags are fixed).
const install = spawnSync(pm, ['install', ...(pm === 'npm' ? ['--no-fund', '--no-audit'] : [])], { cwd: dir, stdio: json ? 'ignore' : 'inherit', shell: process.platform === 'win32' })
if (install.status !== 0) {
  console.error(`${pm} install failed (exit ${install.status}). Fix it and run \`npx separe-server init\` in ${dir}.${serverFrom ? '' : `\nBefore @separecms/server is on npm, pass --from <path>/separe-server-${VERSION}.tgz (node scripts/pack.mjs in a Separe checkout).`}`)
  process.exit(install.status ?? 1)
}
const pkgDir = join(dir, 'node_modules', '@separecms', 'server')
const bin = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')).bin['separe-server']
const init = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(pkgDir, bin), 'init', ...argv], { cwd: dir, stdio: 'inherit' })
process.exit(init.status ?? 1)
