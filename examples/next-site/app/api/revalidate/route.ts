// Separe webhook → on-demand revalidation. Configure a webhook to POST here with projection
// {_id, _type, "slug": slug.current} and the same secret as SEPARE_WEBHOOK_SECRET.
import { createRevalidateHandler } from 'separe/next/revalidate'

export const POST = createRevalidateHandler({
  secret: process.env.SEPARE_WEBHOOK_SECRET ?? '',
  tags: (body: any) => (body?._type === 'post' && body.slug ? [`post:${body.slug}`] : []),
})
