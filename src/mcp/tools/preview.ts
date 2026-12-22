// TES-009 MCP tools: checking the website's draft-mode routes, and decoding stega found in rendered pages. A document's
// preview URLs are get_document_urls { preview: true } (src/mcp/tools/routes.ts).
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { checkPreview } from '../../preview/check.ts'
import { stegaDecodeAll, stegaClean } from '../../../sdk/stega.js'

const { obj, dataset } = toolHelpers

registerToolProvider(({ app }): Tool[] => {
  const tools: Tool[] = [
    {
      // 0.12.1: the Studio cannot read the Presentation frame, so a site that answers "Invalid secret" needs a check from the server.
      name: 'check_preview', toolset: 'content', untrustedOutput: true, egress: true, title: 'Check the website preview', perm: 'content:read', group: 'content.read',
      covers: ['POST /p/:pid/:ver/preview/:dataset/check'],
      annotations: { title: 'Check the website preview', ...ANN.read, openWorldHint: true },
      description: 'Calls each site\'s draft-mode route from the server, the way Presentation does (POST with a fresh short-lived token as `secret`), and reports per site ' +
        '{ site, label, url, status, httpStatus?, response?, message, hint? }. status: ok, invalid_secret (the site\'s SEPARE_PREVIEW_SECRET differs from the project\'s preview secret, ' +
        'or its projectId/dataset do not match), not_found (wrong preview URL or no route), method_not_allowed (the route does not export POST), site_error, unreachable, ' +
        'blocked (private address, see SEPARE_ALLOW_PRIVATE_NETWORK), no_preview_url, no_secret. Use it when a preview shows "Invalid secret" or stays blank; the hint says what to change. ' +
        'In the demo project, `demoWebsite.command` is the command that starts its website (the Next.js example, `npx separe demo website`): give it to the person when the website is not running. ' +
        'Changes nothing in Separe; the website may set its draft-mode cookie on the server\'s request only.',
      inputSchema: obj({ site: { type: 'string', description: 'Only this site (default: every site)' }, path: { type: 'string', description: 'Page path to redirect to (default /)' }, dataset }),
      run: (a, ctx) => checkPreview(app, ctx, { site: a.site, path: a.path }),
    },
    {
      name: 'decode_stega', toolset: 'content', title: 'Decode stega in rendered text', perm: 'content:read', group: 'content.read', annotations: { title: 'Decode stega in rendered text', ...ANN.read },
      description: 'Visual editing hides the source of each rendered string in invisible characters (stega). Pass text copied from a draft-mode page (or an API result fetched with stega) ' +
        'and get the visible text plus, per encoded value, { id, type, path, dataset }: the document field to edit (patch it with the content tools).',
      inputSchema: obj({ text: { type: 'string', description: 'Text or HTML from a draft-mode page' } }, ['text']),
      run: (a) => ({ cleaned: stegaClean(String(a.text ?? '')), sources: stegaDecodeAll(String(a.text ?? '')).map(({ origin: _o, studioUrl: _s, ...p }) => p) }),
    },
  ]
  return tools
})
