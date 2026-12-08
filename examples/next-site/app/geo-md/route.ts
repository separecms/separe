// The Markdown twin of a page (/blog/hello.md, /index.md). proxy.ts rewrites those requests here with ?path=.
import { markdown } from '@/lib/geo'

export const GET = markdown
