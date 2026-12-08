// Seeds one demo template for test/demo-seed.ts in its own process, as `separe seed` does, and exits.
//   node test/demo-seed-template.ts <dataDir> <publicUrl> <secondOrganization: 1|0>
// The seed's result (project, tokens, logins) goes to <dataDir>/.seed.json. The database URL and schema pattern come
// from the environment of the test run (scripts/run-tests.mjs), so the template lives on the engine of the run.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { seed } from '../src/cli/seed.ts'
import { analytics } from '../src/analytics/index.ts'
import { flushOnStop } from '../src/store/maintenance/pause.ts'
import { loadDemoPlugins } from './demo-seed.ts'

const [dataDir, publicUrl, second] = process.argv.slice(2)
globalThis.fetch = (async () => { throw new Error('no network in the seed') }) as typeof fetch
const app = new App(loadConfig({ dataDir, publicUrl }))
await loadDemoPlugins(app) // the built-in plugins and Blocks kit, as in the demo config
const result = await seed(app, { quiet: true, secondOrganization: second === '1' })
await app.content.validationIdle()
// What a server's stop does with pending writes (src/main.ts), so the copied files hold everything.
analytics(app).close()
;(app.admin.db as unknown as { flush?: () => void }).flush?.()
flushOnStop(app)
writeFileSync(join(dataDir, '.seed.json'), JSON.stringify(result))
process.exit(0)
