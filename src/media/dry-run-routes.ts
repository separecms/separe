// 0.121 (audit DEAD-2): the media routes that take dryRun, declared instead of guessed from the handler's source (a
// handler that hands its body to a service, like the bulk route, has no "dryRun" in its own text). call_api and
// describe_api read the declaration (src/mcp/dispatch.ts routeTable); test/media-api-pass.test.ts checks that every
// media write route whose handler or service reads dryRun is listed, and no other.

/** `METHOD path` of every media, file and embed write route with a dry run (Hono paths as registered). */
export const MEDIA_DRY_RUN_ROUTES: ReadonlySet<string> = new Set([
  'POST /p/:pid/:ver/assets/:dataset/bulk',
  'PATCH /p/:pid/:ver/assets/:dataset/:assetId',
  'DELETE /p/:pid/:ver/assets/:dataset/:assetId',
  'POST /p/:pid/:ver/assets/:dataset/:assetId/replace',
  'POST /p/:pid/:ver/assets/:dataset/:assetId/restore',
  'POST /p/:pid/:ver/assets/:dataset/:assetId/edit',
  'POST /p/:pid/:ver/assets/:dataset/:assetId/optimize',
  'POST /p/:pid/:ver/assets/:dataset/:assetId/transcribe',
  'POST /p/:pid/:ver/assets/:dataset/warm',
  'POST /p/:pid/:ver/assets/:dataset/folders',
  'PATCH /p/:pid/:ver/assets/:dataset/folders/:folderId',
  'DELETE /p/:pid/:ver/assets/:dataset/folders/:folderId',
  'POST /v1/projects/:pid/media/rewrite-urls',
  'POST /v1/projects/:pid/files/delete',
  'POST /v1/projects/:pid/files/copy-to-library',
  'POST /v1/projects/:pid/files/orphans/cleanup',
  'POST /v1/instance/file-moves/retry',
  'POST /v1/projects/:pid/embeds/refresh',
  'PATCH /v1/projects/:pid/embed/settings',
  'PATCH /v1/instance/embed/settings',
  'PATCH /v1/instance/geocode',
])
