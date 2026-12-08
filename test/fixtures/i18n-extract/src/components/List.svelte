<script>
  import { t } from './i18n'
  // t('svelte.comment')
</script>
<p>{$t('svelte.p')}</p><p>{t('svelte.q', { count: 2 }, '{count} things')}</p>
