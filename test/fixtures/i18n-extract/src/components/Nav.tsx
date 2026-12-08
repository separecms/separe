// Fixture for test/dictionary-strings.test.ts (separe i18n extract). t('commented.out') must not be found.
import { t } from '../i18n'
/* t('block.out') */
export function Nav({ n, name }: { n: number; name: string }) {
  const re = /t\('regex'\)/
  return <nav>
    <p>Don't miss {t('nav.contact', {}, 'Contact')}</p>
    <a href="https://example.com">{t("cart.items", { count: n }, '{count} items')}</a>
    {i18n.t('legacy.key', 'Legacy default')}
    {t(`tpl.key`)} {t(`dyn.${n}`)} {obj.t('not.this')}
    {t('opts.key', { defaultValue: 'Hello {name}', name })}
    {t('bad key')}
  </nav>
}
