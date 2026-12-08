// TES-434: a second Separe process on the same Postgres database and schema (test/presence-notify.postgres.test.ts).
// Usage: node test/fixtures/presence-peer.ts <data dir> <schema>. It prints {"ready":true}, then answers each line of
// stdin ({ method, path, token, body }) with one line ({ status, text }) from its own HTTP app.
import { createInterface } from 'node:readline'
import { loadConfig } from '../../src/config.ts'
import { App } from '../../src/server/context.ts'
import { createHttpApp } from '../../src/server/http.ts'

const [dir, schema] = process.argv.slice(2)
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test', databaseSchema: schema }))
const http = createHttpApp(app)
process.stdout.write(JSON.stringify({ ready: true }) + '\n')
for await (const line of createInterface({ input: process.stdin })) {
  const { method, path, token, body } = JSON.parse(line) as { method: string; path: string; token: string; body?: unknown }
  const res = await http.request(`http://cms.test${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  process.stdout.write(JSON.stringify({ status: res.status, text: await res.text() }) + '\n')
}
process.exit(0)
