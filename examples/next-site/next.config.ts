import type { NextConfig } from 'next'

const config: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  images: {
    // Separe resizes images itself; next/image uses the Separe loader (components/SepareImage.tsx).
    remotePatterns: [{ protocol: 'http', hostname: 'localhost' }, { protocol: 'https', hostname: '**' }],
  },
  // /sitemap.xml: app/sitemap.ts serves the files (/sitemap/<id>.xml) and app/api/sitemap the whole sitemap or its index.
  // Feeds: /feed.xml and every <page>/feed.(xml|atom|json) go to app/api/feed, which reads the request's own path (Separe knows which feed lives there).
  rewrites: async () => ({
    beforeFiles: [
      { source: '/sitemap.xml', destination: '/api/sitemap' },
      // The Google News sitemap (the SEO plugin): the news articles of the last two days.
      { source: '/news-sitemap.xml', destination: '/api/news-sitemap' },
      { source: '/feed.:ext(xml|atom|json)', destination: '/api/feed' },
      { source: '/:path+/feed.:ext(xml|atom|json)', destination: '/api/feed' },
      // Custom feeds (Settings › Feeds › Custom feeds): /feeds/posts-export.csv, /de/feeds/posts-export.json.
      { source: '/feeds/:name.:ext(xml|json|csv)', destination: '/api/feed' },
      { source: '/:lang/feeds/:name.:ext(xml|json|csv)', destination: '/api/feed' },
    ],
    afterFiles: [], fallback: [],
  }),
  experimental: {
    // The forms post through a server action, uploads included: the consultation brief may be 10 MB (lib/forms.ts).
    serverActions: { bodySizeLimit: '11mb' },
  },
}
export default config
