import { normalizeFeedSettings } from '../feeds/config.ts'
import { installFeedHooks } from '../feeds/websub.ts'
import { registerFeeds } from '../server/routes/feeds.ts'
import { defineModule } from './define.ts'

export const feeds = defineModule({
  name: 'feeds',
  adds: () => ({
    settings: [
      // TES-557: 400 invalid_feed_settings (the shape; the feeds route also checks the schema)
      { key: 'feeds', normalize: normalizeFeedSettings },
    ],
  }),
  install: installFeedHooks,
  routes: [registerFeeds],
})
