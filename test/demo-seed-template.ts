// Seeds one demo template for test/demo-seed.ts in its own process, as `separe seed` does, and exits.
//   node test/demo-seed-template.ts <dataDir> <publicUrl>
// The seed's result (project, tokens, logins) and the addresses it asked for go to <dataDir>/.seed.json. The database URL
// and schema pattern come from the environment of the test run (scripts/run-tests.mjs), so the template lives on the engine
// of the run.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { analytics } from '../src/analytics/index.ts'
import { flushOnStop } from '../src/store/maintenance/pause.ts'
import { seedOffline } from './demo-seed.ts'

const [dataDir, publicUrl] = process.argv.slice(2)
globalThis.fetch = (async () => { throw new Error('no network in the seed') }) as typeof fetch // what runs on after the seed too
const app = new App(loadConfig({ dataDir, publicUrl }))
const result = await seedOffline(app)
// What a server's stop does with pending writes (src/main.ts), so the copied files hold everything.
analytics(app).close()
;(app.admin.db as unknown as { flush?: () => void }).flush?.()
flushOnStop(app)
writeFileSync(join(dataDir, '.seed.json'), JSON.stringify(result))
process.exit(0)
