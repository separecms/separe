// TES-981, TES-985: somebody leaves. The dialog that removes a member shows what they leave and offers one person to take it
// over; with nothing to hand over it is the short confirmation. What nobody took over waits in the Inbox, where an editor
// decides. "Set a field…" replaces one person of a byline with another.
import type { APIRequestContext, Browser, Page } from '@playwright/test'
import { test, expect, studio, PID, uid, createDoc, groq, seeded } from '../support/fixtures.ts'

const PASSWORD = 'Pw-1-leaves-x9!Kq'
async function signIn(browser: Browser, email: string, password = 'demo') {
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport: test.info().project.use.viewport })
  const r = await ctx.request.post('/v1/auth/login', { data: { email, password } })
  expect(r.ok(), `sign in as ${email}`).toBe(true)
  return { page: await ctx.newPage(), ctx, csrf: (await r.json()).csrfToken as string }
}
async function member(api: APIRequestContext, name: string, role = 'editor') {
  const email = `${uid('leaves-')}@example.com`
  expect((await api.post('/v1/instance/users', { data: { email, name, password: PASSWORD } })).status()).toBe(201)
  const r = await api.post(`/v1/projects/${PID}/members`, { data: { email, role } })
  expect(r.ok(), await r.text()).toBe(true)
  return { id: (await r.json()).member.id as string, email, name }
}
const item = (api: APIRequestContext, title: string, assignee: string) => createDoc(api, 'backlogItem', { title, status: 'todo', assignee: { _type: 'userRef', id: assignee } }, { id: uid('leaves-item-') })
async function remove(page: Page, email: string) {
  await page.goto(studio('/settings/members'))
  await page.locator(`[data-testid="member-row"][data-email="${email}"]`).getByRole('button').last().click()
  await page.getByRole('menuitem', { name: /Remove/ }).click()
  return page.getByTestId('hand-over-dialog')
}
const pick = async (page: Page, name: string) => {
  await page.getByTestId('hand-over-to').click()
  await page.getByPlaceholder('Search people…').fill(name)
  await page.getByTestId('hand-over-candidate').filter({ hasText: name }).first().click()
}

test('removing a member: short with nothing to hand over; else what they leave, one person, a check, and it moves', async ({ page, api }) => {
  const name = uid('Tessa '), tessa = await member(api, name), nobody = await member(api, uid('Nils '))
  // Nothing: the question and two buttons, nothing else.
  let dialog = await remove(page, nobody.email)
  await expect(dialog.getByTestId('hand-over-without')).toHaveText('Remove member')
  await expect(dialog.getByTestId('hand-over-without')).toBeEnabled()
  await expect(dialog.getByTestId('leaves-list')).toHaveCount(0)
  await expect(dialog.getByTestId('hand-over-to')).toHaveCount(0)
  await dialog.getByTestId('hand-over-without').click()
  await expect(page.getByText('Member removed')).toBeVisible()
  await expect(page.locator(`[data-testid="member-row"][data-email="${nobody.email}"]`)).toHaveCount(0)

  const title = uid('Tidy the shelf '), id = await item(api, title, tessa.id)
  dialog = await remove(page, tessa.email)
  const docs = dialog.getByTestId('leaves-documents')
  await expect(docs).toContainText('1 document names them in a field')
  await docs.getByRole('button').click()
  await expect(docs.getByRole('link', { name: title })).toHaveAttribute('target', '_blank')
  await expect(dialog.getByTestId('hand-over-confirm')).toBeDisabled()
  await pick(page, 'Mira Novak')
  // Off by default: nothing moves until the switch says so.
  await expect(dialog.getByTestId('hand-over-check')).toContainText('Nothing moves yet')
  await expect(dialog.getByTestId('hand-over-confirm')).toBeDisabled()
  await dialog.getByTestId('hand-over-documents').click()
  await expect(dialog.getByTestId('hand-over-check')).toContainText('Mira Novak replaces them in 1 draft.')
  await dialog.getByTestId('hand-over-confirm').click()
  await expect(page.getByText('Mira Novak replaced them in 1 draft.')).toBeVisible()
  await expect(page.locator(`[data-testid="member-row"][data-email="${tessa.email}"]`)).toHaveCount(0)
  const members = (await (await api.get(`/v1/projects/${PID}/members`)).json()).members as { id: string; email: string }[]
  expect(await groq(api, '*[_id == $id][0].assignee.id', 'raw', { id: `drafts.${id}` })).toBe(members.find((m) => m.email === 'mira@example.com')!.id)
})

test('without handing over, the page of a former member still shows what is there, and hands it over', async ({ page, api }) => {
  const otto = await member(api, uid('Otto '))
  await item(api, uid('Sort the pictures '), otto.id)
  const dialog = await remove(page, otto.email)
  await expect(dialog.getByTestId('hand-over-without')).toHaveText('Remove without handing over')
  await dialog.getByTestId('hand-over-without').click()
  await expect(page.getByText('Member removed')).toBeVisible()
  await page.getByRole('button', { name: 'What they left' }).click()
  await expect(page).toHaveURL(new RegExp(`/settings/members/members/${otto.id}$`))
  const left = page.getByTestId('member-former')
  await expect(left).toContainText('What they left')
  await expect(left.getByTestId('leaves-documents')).toHaveAttribute('data-total', '1')
  await left.getByTestId('member-hand-over').click()
  await pick(page, 'Mira Novak')
  await page.getByTestId('hand-over-documents').click()
  await page.getByTestId('hand-over-confirm').click()
  await expect(page.getByText('Handed over', { exact: true })).toBeVisible()
  // Nothing is left: back to the list.
  await expect(page).toHaveURL(/\/settings\/members$/)
})

test('several members at once: who is removed, what each leaves, and who may not take a plan over', async ({ page, api }) => {
  const a = await member(api, uid('Runa ')), b = await member(api, uid('Sten '))
  await item(api, uid('One '), a.id); await item(api, uid('Two '), b.id)
  await page.goto(studio('/settings/members'))
  for (const m of [a, b]) await page.locator(`[data-testid="member-row"][data-email="${m.email}"]`).getByRole('checkbox').click()
  await page.getByTestId('bulk-remove').click()
  const dialog = page.getByTestId('hand-over-dialog')
  await expect(dialog.getByTestId('member-change')).toHaveCount(2)
  await expect(dialog.getByTestId('leaves')).toHaveCount(2)
  await pick(page, 'Leo Park')
  await dialog.getByTestId('hand-over-documents').click()
  await expect(dialog.getByTestId('hand-over-check')).toContainText('replaces them in 2 drafts')
  await dialog.getByTestId('hand-over-confirm').click()
  await expect(page.getByText('2 members removed')).toBeVisible()
})

test('the waiting item: somebody left with a post planned; at its time it waits, and an editor cancels the plan', async ({ page, api, browser }) => {
  test.setTimeout(120_000)
  const vera = await member(api, uid('Vera ')), title = uid('Planned before she left ')
  const { ctx, csrf } = await signIn(browser, vera.email, PASSWORD)
  const id = await createDoc(api, 'backlogItem', { title, status: 'todo' })
  const r = await ctx.request.post(`/p/${PID}/v1/schedules/production`, { headers: { 'x-csrf-token': csrf }, data: { documentId: id, action: 'publish', at: new Date(Date.now() + 25_000).toISOString() } })
  expect(r.status(), await r.text()).toBe(201)
  await ctx.close()
  const dialog = await remove(page, vera.email)
  await expect(dialog.getByTestId('leaves-planned')).toContainText('1 planned publish')
  // A contributor may not publish it: it says so and stays.
  await pick(page, 'Leo Park')
  await expect(dialog.getByTestId('hand-over-kept')).toContainText(`${title}: Leo Park may not publish this`)
  await expect(dialog.getByTestId('hand-over-confirm')).toBeDisabled()
  await dialog.getByTestId('hand-over-without').click()
  await expect(page.getByText('Member removed')).toBeVisible()
  await expect.poll(async () => ((await (await api.get(`/v1/projects/${PID}/tasks?kind=publish_waiting&status=open`)).json()).tasks as { title: string }[]).some((t) => t.title.includes(title)), { timeout: 60_000 }).toBe(true)
  const mira = (await signIn(browser, 'mira@example.com')).page
  await mira.goto(studio('/inbox'))
  await mira.getByText(title).first().click()
  const plan = mira.getByTestId('waiting-plan').filter({ hasText: title })
  await expect(plan.getByTestId('waiting-plan-publish')).toBeEnabled()
  await expect(plan.getByTestId('waiting-plan-again')).toBeEnabled()
  await plan.getByTestId('waiting-plan-cancel').click()
  await mira.getByRole('alertdialog').getByRole('button', { name: /plan/i }).last().click()
  await expect(plan).toHaveCount(0)
  expect(await groq(api, 'count(*[_id == $id])', 'raw', { id })).toBe(0)
  await mira.context().close()
})

test('Set a field…: one author of a byline replaced by another, the rest of the byline stays', async ({ page, api }) => {
  const word = uid('Swap'), credit = (id: string, role: string) => ({ person: { _type: 'reference', _ref: id }, role })
  const post = (n: number, author: unknown[]) => createDoc(api, 'post', { _lang: 'en', title: `${word} ${n}`, slug: `${word.toLowerCase()}-${n}`, author })
  const first = await post(0, [credit('leo-park', 'author'), credit('mira-novak', 'author')])
  await post(1, [credit('mira-novak', 'author')])
  await page.goto(studio('/content/post'))
  await page.getByRole('searchbox').or(page.getByPlaceholder('Search…')).first().fill(word)
  await expect(page.getByText(`${word} 1`)).toBeVisible()
  // The list has narrowed to the two posts before the header's checkbox ticks every row.
  await expect(page.getByText('2 documents', { exact: true })).toBeVisible()
  await expect(page.getByRole('checkbox')).toHaveCount(3)
  await page.getByRole('checkbox').first().click()
  await expect(page.getByRole('region', { name: 'Selection' })).toContainText('2 selected')
  await page.getByTestId('bulk-actions').click()
  await page.getByTestId('bulk-setField').click()
  const dialog = page.getByTestId('bulk-dialog')
  await dialog.getByTestId('bulk-field').click()
  await page.getByRole('option', { name: 'Byline' }).click()
  await dialog.getByTestId('bulk-replace-from').click()
  await expect(page.getByRole('option', { name: 'Mira Novak in 2 documents' })).toBeVisible()
  await page.getByRole('option', { name: 'Leo Park in 1 document' }).click()
  await dialog.getByTestId('bulk-replace-with').getByRole('button').first().click()
  await page.getByRole('option', { name: 'Sam Okafor' }).click()
  await dialog.getByRole('button', { name: /^Check/ }).click()
  await expect(dialog.getByTestId('bulk-ok-count')).toHaveText('1 document')
  await dialog.getByTestId('bulk-run').click()
  await expect(dialog.getByTestId('bulk-done-count')).toBeVisible()
  expect(await groq(api, '*[_id == $id][0].author[].person._ref', 'raw', { id: `drafts.${first}` })).toEqual(['sam-okafor', 'mira-novak'])
})
