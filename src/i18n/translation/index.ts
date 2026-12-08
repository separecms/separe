// WS-T (TES-246): one TranslationService per App (created by registerTranslation, so its commit listener is in place
// before the first request). See docs/guides/localization.md#translation-workflow.
import type { App } from '../../server/context.ts'
import { TranslationService } from './service.ts'

export { TranslationService } from './service.ts'

const services = new WeakMap<App, TranslationService>()
export function translation(app: App): TranslationService {
  let s = services.get(app)
  if (!s) services.set(app, (s = new TranslationService(app)))
  return s
}
