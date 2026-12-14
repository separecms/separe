// TES-763: wiring of the knowledge layer at boot. Passages (M1, core) keep their derived index with the write pipeline;
// the knowledge module (M2) adds its entry type to the schema of each project where it is on.
import type { App } from '../server/context.ts'
import { moduleEnabled } from '../modules.ts'
import { installPassages } from './passages.ts'
import { entryTypeDef } from './model.ts'

export function installKnowledge(app: App) {
  installPassages(app)
  const entry = entryTypeDef()
  app.schemas.moduleTypes = (pid) => (moduleEnabled(app, 'knowledge', pid) ? [entry] : [])
  app.schemas.moduleGeneration = (pid) => (moduleEnabled(app, 'knowledge', pid) ? 'knowledge' : '')
}
