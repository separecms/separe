// TES-384 (0.40): the code field. The language picker lists the field's options.languages (options.language is the
// default), withFilename shows the filename, the editor highlights the syntax (highlight.js, loaded per language),
// clicking a line number or "Highlight selection" toggles highlighted lines, Copy puts the code on the clipboard, and
// the stored value is the Portable Text code block's shape. At 375 px the page does not scroll sideways and the keyboard
// is never trapped (Esc, then Tab, leaves the editor). Each test uses its own project.
import type { APIRequestContext, Page } from '@playwright/test'
import { test, expect, uid } from '../support/fixtures.ts'

const SCHEMA = { types: [{ name: 'snippet', type: 'document', fields: [
  { name: 'title', type: 'string' },
  { name: 'example', type: 'code', options: { languages: ['typescript', { title: 'Shell', value: 'sh' }, 'groq'], language: 'typescript', withFilename: true } },
  { name: 'plain', type: 'code' },
] }] }

async function setup(api: APIRequestContext, attributes: Record<string, unknown> = {}) {
  const res = await api.post('/v1/projects', { data: { name: uid('Code field ') } })
  expect(res.status(), await res.text()).toBe(201)
  const pid = (await res.json()).project.id as string
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: SCHEMA } })
  expect(deploy.status(), await deploy.text()).toBe(200)
  const id = uid('snippet-')
  const act = await api.post(`/p/${pid}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'snippet', title: 'Code', ...attributes } }] } })
  expect(act.ok(), await act.text()).toBeTruthy()
  const field = async (name: string) => {
    const qs = new URLSearchParams({ query: `coalesce(*[_id == "drafts.${id}"][0], *[_id == "${id}"][0]).${name}`, perspective: 'raw' })
    return (await (await api.get(`/p/${pid}/v1/data/query/production?${qs}`)).json()).result ?? null
  }
  return { pid, id, field }
}

const open = async (page: Page, pid: string, id: string) => {
  await page.goto(`/admin/p/${pid}/production/content/snippet/${id}`)
  await expect(page.getByTestId('save-indicator')).toBeVisible()
}
const noHorizontalScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)

test('code field: languages, default language, filename, syntax highlighting, line highlights and copy', async ({ page, api, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const { pid, id, field } = await setup(api)
  await open(page, pid, id)
  const example = page.locator('[data-path="example"]')
  const plain = page.locator('[data-path="plain"]')

  // withFilename shows the filename on `example` only; the default language is preselected.
  await expect(example.getByLabel('Filename')).toBeVisible()
  await expect(plain.getByLabel('Filename')).toHaveCount(0)
  const language = example.getByRole('combobox', { name: 'Language' })
  await expect(language).toHaveText('TypeScript')

  // Typing: Enter keeps the indentation; the code is highlighted once the language has loaded.
  const editor = example.getByTestId('code-editor')
  await editor.click()
  await page.keyboard.type('export function hi() {')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await page.keyboard.type("return 'hi'")
  await page.keyboard.press('Enter')
  await page.keyboard.type('}')
  await expect(editor).toHaveValue("export function hi() {\n  return 'hi'\n  }")
  await expect(example.getByTestId('code-input')).toHaveAttribute('data-highlight', 'ready')
  await expect(example.locator('pre .hljs-keyword').first()).toHaveText('export')
  await example.getByLabel('Filename').fill('hi.ts')

  // A line number click highlights that line; "Highlight selection" toggles the selected lines.
  await example.getByTestId('code-gutter').locator('[data-line="2"]').click()
  await expect(example.getByLabel('Highlight lines')).toHaveValue('2')
  await editor.evaluate((el: HTMLTextAreaElement) => { el.focus(); el.setSelectionRange(0, el.value.indexOf('\n') + 3) }) // lines 1–2
  await example.getByTestId('code-highlight-toggle').click()
  await expect(example.getByLabel('Highlight lines')).toHaveValue('1-2')
  await example.getByTestId('code-highlight-toggle').click()
  await expect(example.getByLabel('Highlight lines')).toHaveValue('')
  await example.getByTestId('code-gutter').locator('[data-line="3"]').click()
  await expect(example.getByTestId('code-gutter').locator('[data-line="3"]')).toHaveAttribute('data-highlighted', 'true')

  // The picker lists only the field's languages; GROQ uses the Studio's own GROQ colours.
  await language.click()
  await expect(page.getByRole('option')).toHaveText(['TypeScript', 'Shell', 'GROQ'])
  await page.getByRole('option', { name: 'Shell' }).click()
  await expect(language).toHaveText('Shell')

  await expect.poll(() => field('example'), { timeout: 15_000 }).toEqual({ _type: 'code', code: "export function hi() {\n  return 'hi'\n  }", language: 'sh', filename: 'hi.ts', highlightedLines: [3] })

  // Copy puts the code on the clipboard.
  await example.getByTestId('code-copy').click()
  await expect(example.getByTestId('code-copy')).toHaveText('Copied')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("export function hi() {\n  return 'hi'\n  }")

  // An empty field: a placeholder and a disabled Copy; plain text needs no highlighter.
  await expect(plain.getByTestId('code-editor')).toHaveAttribute('placeholder', /Paste or type code/)
  await expect(plain.getByTestId('code-copy')).toBeDisabled()
  await expect(plain.getByTestId('code-input')).toHaveAttribute('data-highlight', 'none')
})

test('code field at 375 px: no sideways page scroll, long lines scroll in the editor, the keyboard is not trapped', async ({ page, api }) => {
  await page.setViewportSize({ width: 375, height: 812 }) // viewport emulation of this test's page
  const long = `const url = '${'https://example.com/'.repeat(8)}'`
  const { pid, id, field } = await setup(api, { example: { _type: 'code', code: `${long}\nconsole.log(url)`, language: 'typescript', highlightedLines: [2] } })
  await open(page, pid, id)
  const example = page.locator('[data-path="example"]')
  const editor = example.getByTestId('code-editor')
  await expect(editor).toBeVisible()
  await expect(example.getByTestId('code-gutter').locator('[data-line="2"]')).toHaveAttribute('data-highlighted', 'true')
  expect(await noHorizontalScroll(page)).toBe(true)
  expect(await editor.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)

  // Tab indents inside the editor; Esc, then Tab, moves on to the editor's buttons.
  await editor.evaluate((el: HTMLTextAreaElement) => { el.focus(); el.setSelectionRange(el.value.length, el.value.length) })
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await page.keyboard.type('x()')
  await expect(editor).toHaveValue(`${long}\nconsole.log(url)\n  x()`)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Tab')
  await expect(editor).not.toBeFocused()
  await expect(example.getByTestId('code-highlight-toggle')).toBeFocused()
  await page.keyboard.press('Enter') // highlights the caret's line (3) from the keyboard
  await expect.poll(() => field('example.highlightedLines'), { timeout: 15_000 }).toEqual([2, 3])
  expect(await noHorizontalScroll(page)).toBe(true)
})
