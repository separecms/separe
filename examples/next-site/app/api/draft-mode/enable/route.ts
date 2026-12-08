// Draft mode on. The Studio (Preview menu, Presentation) POSTs a short-lived token signed with the preview secret, so no
// secret ever appears in a URL; `?secret=<the secret>` still works for links you build yourself. The client's project
// and dataset scope the Studio tokens.
// Settings › Websites › Draft preview, Preview URL: https://your-site/api/draft-mode/enable?redirect={path}  (+ the same secret)
import { defineEnableDraftMode } from 'separe/next'
import { client } from '@/lib/separe'
export const { GET, POST } = defineEnableDraftMode({ client, secret: process.env.SEPARE_PREVIEW_SECRET })
