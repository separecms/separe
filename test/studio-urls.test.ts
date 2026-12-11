// 0.55 review (Studio): what may become a link or be loaded as code in the Studio (admin/src/lib/urls.ts), the one
// download helper (admin/src/lib/download.ts), and guards that keep the shared helpers the only copies.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { isHttpUrl, isPluginModulePath, isSafePath, safeHref } from '../admin/src/lib/urls.ts'
import { filenameOf } from '../admin/src/lib/download.ts'

const SRC = join(import.meta.dirname, '..', 'admin', 'src')
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f)
  return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : []
})
const sources = files(SRC).map((p) => ({ path: relative(SRC, p).replaceAll('\\', '/'), text: readFileSync(p, 'utf8') }))

test('safeHref: content never becomes a script, data or file link', () => {
  for (const bad of [
    'javascript:alert(1)', 'JavaScript:alert(1)', '  javascript:alert(1)', '\u0001javascript:alert(1)', 'java\tscript:alert(1)', 'java\nscript:alert(1)',
    'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)', 'file:///etc/passwd', 'blob:https://cms.example/x', 'x-custom:run',
    '', '   ', null, undefined, 42, {}, ['https://example.com'],
  ]) assert.equal(safeHref(bad), undefined, JSON.stringify(bad))
})

test('safeHref: web, mail and phone links and relative addresses pass', () => {
  for (const ok of ['https://example.com/a?b=1#c', 'http://example.com', 'HTTPS://EXAMPLE.COM', 'mailto:hello@example.com', 'tel:+421900000000', '/blog/post', '#section', 'page/next', '?q=1', '//cdn.example.com/x.png'])
    assert.equal(safeHref(ok), ok, ok)
  assert.equal(safeHref('  https://example.com '), 'https://example.com ', 'leading spaces are dropped, as the browser does')
  // A colon after the first path segment is not a scheme.
  assert.equal(safeHref('/a:b'), '/a:b')
  assert.equal(safeHref('#a:b'), '#a:b')
})

test('isHttpUrl: absolute http(s) URLs only', () => {
  for (const ok of ['https://example.com', 'http://localhost:3000/x', ' https://example.com ']) assert.equal(isHttpUrl(ok), true, ok)
  for (const bad of ['javascript:alert(1)', 'ftp://example.com', '/relative', 'example.com', 'mailto:a@b.c', '', null, undefined, 1]) assert.equal(isHttpUrl(bad), false, String(bad))
})

test('isSafePath: a path of the Studio, never another origin', () => {
  for (const ok of ['/', '/p/demo/production/content', '/p/demo?x=1#y']) assert.equal(isSafePath(ok), true, ok)
  for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)', '/a\nb', '/a\\b', 'p/demo', '', null, undefined]) assert.equal(isSafePath(bad), false, String(bad))
})

test('isPluginModulePath: plugin code is loaded from this server\'s plugin routes only', () => {
  for (const ok of ['/admin/plugins/seo/index.js', '/admin/plugins/my-plugin/studio/index.js', '/admin/plugins/a.b_c/x.mjs']) assert.equal(isPluginModulePath(ok), true, ok)
  for (const bad of [
    'https://evil.example/admin/plugins/seo/index.js', '//evil.example/admin/plugins/seo/index.js', '/\\evil.example/admin/plugins/seo/index.js',
    '/admin/plugins/seo/../../../v1/files/x.js', '/admin/plugins/../x.js', '/admin/plugins/seo', '/admin/plugins/seo/', '/admin/assets/index.js', '/v1/files/x.js',
    '/admin/plugins/seo/index.js?x=1', '/admin/plugins/seo/index.js#x', 'data:text/javascript,alert(1)', 'admin/plugins/seo/index.js', '', null, undefined,
  ]) assert.equal(isPluginModulePath(bad), false, String(bad))
})

test('the Studio guards the places that use them', () => {
  const text = (path: string) => sources.find((s) => s.path === path)?.text ?? assert.fail(`missing ${path}`)
  // Sign-in returns to a page of the Studio.
  assert.match(text('screens/Auth.tsx'), /const back = isSafePath\(wanted\) \? wanted : '\/'/)
  // Plugin modules are checked before import().
  const provider = text('components/plugins/PluginsProvider.tsx')
  assert.ok(provider.indexOf('isPluginModulePath(p.studio!.entry)') > -1 && provider.indexOf('isPluginModulePath(p.studio!.entry)') < provider.indexOf('import(/* @vite-ignore */ url)'))
  // Links built from content values.
  for (const path of ['fields/properties/PropertyValue.tsx', 'fields/pt/WritingModePreview.tsx', 'fields/EmbedInput.tsx', 'fields/VideoInput.tsx', 'fields/LinkInput.tsx',
    'fields/PortableTextInput.tsx', 'fields/MessageInput.tsx', 'components/structure/StructurePane.tsx', 'screens/structure/Inspector.tsx'])
    assert.match(text(path), /safeHref\(/, path)
  assert.match(text('screens/oauth/Consent.tsx'), /isHttpUrl\(info\.client\.clientUri\)/)
  // No link takes a raw content value: the patterns this review replaced stay gone.
  for (const s of sources) {
    for (const raw of ['href={value.url}', 'href={value.href}', 'href={def.href}', 'href={item.url}', 'href={row.url}', 'href={String(value)}', 'href={String(v)}'])
      assert.ok(!s.text.includes(raw), `${s.path}: ${raw} without safeHref`)
  }
})

test('filenameOf: the name a download response suggests', () => {
  const res = (v: string | null) => ({ headers: { get: (n: string) => (n === 'content-disposition' ? v : null) } })
  assert.equal(filenameOf(res('attachment; filename="terms-2026.csv"'), 'x.csv'), 'terms-2026.csv')
  assert.equal(filenameOf(res('attachment'), 'x.csv'), 'x.csv')
  assert.equal(filenameOf(res(null), 'media.zip'), 'media.zip')
})

test('one copy of the shared helpers', () => {
  // The error toast: lib/toast.ts (the editor keeps its own with a title prefix).
  const toastDefs = sources.filter((s) => /(?:const|function) toastError\b/.test(s.text)).map((s) => s.path).sort()
  assert.deepEqual(toastDefs, ['lib/toast.ts', 'screens/editor/Editor.tsx'])
  const inline = sources.filter((s) => /const d = describeError\(e\); toast\.error\(d\.title, \{ description: /.test(s.text)).map((s) => s.path)
  assert.deepEqual(inline, ['lib/toast.ts'], 'use toastError(e) from @/lib/toast')
  // toastError takes the error only: it is passed straight to mutations as onError (which adds the variables).
  assert.match(sources.find((s) => s.path === 'lib/toast.ts')!.text, /export const toastError = \(e: unknown\): void =>/)
  // Downloads: lib/download.ts (the upload dialog previews a picked image with an object URL of its own, and the plugin
  // settings preview shows the picture the server drew, 2026-11-17; the comment box previews a picked or pasted image
  // while it uploads, feat/comment-attachments; TES-770: the assistant's message box previews an attached image the same way).
  const objectUrls = sources.filter((s) => s.text.includes('URL.createObjectURL')).map((s) => s.path).sort()
  assert.deepEqual(objectUrls, ['components/assistant/Attachments.tsx', 'components/comments/CommentComposer.tsx', 'components/media/dialogs.tsx', 'components/plugins/SettingsPreview.tsx', 'lib/download.ts'])
})

test('Settings and Admin load one section at a time', () => {
  for (const path of ['screens/settings/SettingsPage.tsx', 'screens/instance/AdminPage.tsx']) {
    const text = sources.find((s) => s.path === path)!.text
    const staticScreens = text.split('\n').filter((l) => /^import \{ \w+(Settings|SettingsSection|SettingsPage|Panel|DatasetDetail|ProjectEmailMessagePage) \} from /.test(l))
    assert.deepEqual(staticScreens, [], `${path}: sections are lazy (named(() => import(…)))`)
    assert.match(text, /<Suspense fallback=\{loading\}>/, path)
  }
})
