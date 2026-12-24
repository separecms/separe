#!/usr/bin/env node
// Start a throwaway Separe server for CI and end-to-end tests: wipes a data dir, seeds the demo project
// (unless --no-seed), starts the server on a free port and writes the connection details as JSON.
//
//   node --disable-warning=ExperimentalWarning scripts/serve-seeded.ts --data-dir .tmp/e2e [--port 4520] [--out server.json] [--no-seed] [--site-address-setting]
//
// --site-address-setting (TES-396): store the address as the site address setting, as the installer does, instead of
// SEPARE_PUBLIC_URL (which would lock it), so the setup wizard and Server admin › Site address can change it.
//
// The JSON file ({ url, port, dataDir, projectId, setupToken, admin, tokens, organizations }) appears once the server
// accepts connections; poll for it or for GET <url>/healthz. Stop the server with SIGTERM/SIGINT.
import { parseArgs } from 'node:util'
import { createServer } from 'node:net'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { resolve, dirname } from 'node:path'

const { values } = parseArgs({
  options: {
    'data-dir': { type: 'string' },
    port: { type: 'string' },
    out: { type: 'string' },
    'no-seed': { type: 'boolean', default: false },
    'keep-data': { type: 'boolean', default: false },
    'site-address-setting': { type: 'boolean', default: false },
    // TES-537: the instance email transport to store: log (default), capture, or smtp://<host>:<port> (no TLS, no login; Mailpit)
    email: { type: 'string', default: 'log' },
  },
})

const dataDir = resolve(values['data-dir'] ?? '.tmp/serve-seeded')
const port = values.port ? Number(values.port) : await freePort()
const host = process.env.SEPARE_HOST ?? '127.0.0.1'

if (!values['keep-data']) rmSync(dataDir, { recursive: true, force: true })
mkdirSync(dataDir, { recursive: true })
process.env.SEPARE_DATA_DIR = dataDir
process.env.SEPARE_PORT = String(port)
process.env.SEPARE_HOST = host
const siteAddress = process.env.SEPARE_PUBLIC_URL ?? `http://localhost:${port}`
if (values['site-address-setting']) delete process.env.SEPARE_PUBLIC_URL
else process.env.SEPARE_PUBLIC_URL = siteAddress
process.env.SEPARE_SETUP_TOKEN ??= randomBytes(24).toString('base64url') // WS-O: strong, like a real install (reported in --out)
process.env.SEPARE_ALLOW_PRIVATE_NETWORK ??= '1'

const { loadConfig } = await import('../src/config.ts')
// Postgres (SEPARE_DATABASE_URL with SEPARE_DATABASE_SCHEMA='e2e_*'): the schema is named after the data directory, so
// wiping the directory must drop it too, or the next run would start on the last run's data. Only a schema with the `*`
// pattern is dropped (a throwaway by definition), never `public` or a fixed name.
if (!values['keep-data']) {
  const cfg = loadConfig()
  if (cfg.databaseUrl && cfg.databaseSchema?.includes('*')) {
    const { databaseSchemaFor } = await import('../src/store/schema-name.ts')
    const { PgDatabase } = await import('../src/store/postgres/db.ts')
    const db = new PgDatabase(cfg.databaseUrl)
    try { db.exec(`DROP SCHEMA IF EXISTS "${databaseSchemaFor(cfg)!.replace(/"/g, '""')}" CASCADE`) } finally { db.close() }
  }
}
const { App } = await import('../src/server/context.ts')
const { start } = await import('../src/main.ts')

let seeded: { projectId: string; admin: { email: string; password: string } | null; agentToken: string; readToken: string; formsToken: string; organizations: unknown } | null = null
if (!values['no-seed']) {
  const { seed, DEMO_ADMIN } = await import('../src/cli/seed.ts')
  const r = await seed(new App(loadConfig()))
  // --keep-data: an earlier run created the admin, so the seed reports none; it is the same demo login.
  seeded = { projectId: r.project.id, admin: r.admin ?? { ...DEMO_ADMIN }, agentToken: r.agentToken, readToken: r.readToken, formsToken: r.formsToken, organizations: r.organizations }
}

// 0.19 (WS-Q): the server log transport, stored like Server admin › Email would (the default on localhost is the dev inbox); --email chooses another.
{
  const { putInstanceEmail } = await import('../src/email/instance.ts')
  // TES-537: stored once, as the first setting (a later change pauses step-up confirmation links for a day).
  const smtp = /^smtp:\/\/([^:/]+):(\d+)$/.exec(values.email ?? '')
  const setting = smtp ? { kind: 'smtp', fromName: 'Separe e2e', fromAddress: 'separe@mailpit.e2e.test', smtp: { host: smtp[1], port: Number(smtp[2]), security: 'none', username: null } } : { kind: values.email === 'capture' ? 'capture' : 'log' }
  await putInstanceEmail(new App(loadConfig()), setting, { dryRun: false, verify: false, by: null })
}

if (values['site-address-setting']) {
  const { setSiteAddressDirect } = await import('../src/setup/site-address.ts')
  const app = new App(loadConfig())
  setSiteAddressDirect(app, siteAddress)
  app.admin.db.close()
}

const { stop } = await start()
const url = siteAddress
await waitFor(`${url}/healthz`)
const info = {
  url, port, dataDir,
  setupToken: values['no-seed'] ? process.env.SEPARE_SETUP_TOKEN : null,
  projectId: seeded?.projectId ?? null,
  admin: seeded?.admin ?? null, // the seed's demo login (DEMO_ADMIN in src/cli/seed.ts)
  tokens: seeded ? { agent: seeded.agentToken, read: seeded.readToken, forms: seeded.formsToken } : null,
  // 0.18: the seed's organizations: the demo one and Acme Agency with its administrator's login
  organizations: seeded?.organizations ?? null,
}
if (values.out) {
  mkdirSync(dirname(resolve(values.out)), { recursive: true })
  writeFileSync(resolve(values.out), JSON.stringify(info, null, 2) + '\n')
}
console.log(`serve-seeded: ready ${JSON.stringify({ url, projectId: info.projectId })}`)

const shutdown = () => { stop(); process.exit(0) }
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const srv = createServer()
    srv.unref()
    srv.on('error', rej)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const p = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => res(p))
    })
  })
}

async function waitFor(target: string, timeoutMs = 30_000) {
  const until = Date.now() + timeoutMs
  for (;;) {
    try { if ((await fetch(target)).ok) return } catch { /* not up yet */ }
    if (Date.now() > until) throw new Error(`serve-seeded: ${target} did not come up within ${timeoutMs} ms`)
    await new Promise((r) => setTimeout(r, 100))
  }
}
