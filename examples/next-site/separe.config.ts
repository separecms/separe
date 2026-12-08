// Schema as code for this site: `npm run schema:diff` previews, `npm run schema:deploy` applies.
// Values come from .env.local (the npm scripts load it); the deploy token needs schema:write.
// The Structure (separe.structure.ts) and the project dashboard (separe.dashboard.ts) are code too: the deploy sends
// them with the schema.
import { defineConfig } from 'separe/schema'
import schema from './separe.schema.ts'
import structure from './separe.structure.ts'
import dashboard from './separe.dashboard.ts'

export default defineConfig({
  projectId: process.env.SEPARE_PROJECT_ID,
  dataset: process.env.SEPARE_DATASET ?? 'production',
  api: { url: process.env.SEPARE_URL ?? 'http://localhost:4400', tokenEnv: 'SEPARE_SCHEMA_TOKEN' },
  schema,
  structure,
  dashboard,
})
