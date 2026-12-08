// Plain JS with the SDK translator.
import { createTranslator } from 'separe'
const t = createTranslator({}, { locale: 'en' })
export const label = t('nav.contact', null, 'Contact us') // a second default for the same key: reported as a conflict
export const dynamic = (k) => t(k)
document.title = t('page.title', { site: 'Demo' }, '{site} home')
