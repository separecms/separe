# Separe Studio (admin)

Vite + React 19 + TypeScript + Tailwind v4 + shadcn/ui. This is a standalone package, separate from the root `package.json`.

```bash
cd admin
npm install
npm run dev        # http://localhost:5173/admin/ (proxies /v1, /p, /images, /files, /media, /mcp, /llms.txt to :4400)
npm run build      # type-checks, then writes dist/, which the server serves under /admin/
npm run typecheck
```

Layout: `src/lib` (API client, queries, Markdown⇄Portable Text, schema helpers), `src/components/ui` (shadcn), `src/components/app` (shell pieces), `src/screens/*` (desk, editor, media, schema, settings), `src/fields/*` (one widget per field type; the rich-text editor is `@portabletext/editor`).
