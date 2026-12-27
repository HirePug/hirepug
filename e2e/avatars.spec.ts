import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import {
  addCandidate,
  createBoard,
  createDraft,
  expect,
  openTab,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const faces = (page: Page) => page.locator('[data-slot=candidate-avatar]')
const table = (page: Page) =>
  page.getByRole('button', { name: 'Table', exact: true }).click()

const address = (face: Locator) =>
  face.evaluate((element) => element.style.backgroundImage.match(/"(.+)"/)?.[1])

/** The address of the only face on the page. */
async function onlyFace(page: Page) {
  await expect(faces(page)).toHaveCount(1)
  return address(faces(page))
}

test('a candidate has the same face everywhere', async ({
  page,
  baseURL,
  playwright,
}) => {
  test.setTimeout(90_000)
  const outside: string[] = []
  page.on('request', (request) => {
    if (
      !/^(data|blob):/.test(request.url()) &&
      !request.url().startsWith(baseURL!)
    )
      outside.push(request.url())
  })
  await signUpWithCompany(page, 'Olga Owner', 'Many Faces')
  await createDraft(page, 'Baker', 'Bread')
  const email = await addCandidate(page, 'Rosa Rye')
  const loaded = page.waitForResponse('**/api/avatar/*')
  await page.reload()
  expect((await loaded).ok()).toBe(true)
  const src = await onlyFace(page)
  expect(src).toMatch(/^\/api\/avatar\/[0-9a-f-]{36}$/)
  const sameFace = async () => expect(await onlyFace(page)).toBe(src)

  // Teammates keep their initials.
  await openTab(page, 'Notes')
  await page.getByLabel('Add a note').fill('Hello')
  await page.getByRole('button', { name: 'Add note' }).click()
  await expect(page.getByRole('tabpanel', { name: 'Notes' })).toContainText(
    'OO',
  )
  await sameFace()

  await page.getByRole('button', { name: 'Add interview' }).click()
  const dialog = page.getByRole('dialog')
  await dialog
    .getByLabel('Date', { exact: true })
    .fill(new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10))
  await dialog.getByLabel('Start time').fill('10:00')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toHaveCount(0)

  await page.getByRole('link', { name: 'Baker' }).click()
  await table(page)
  await sameFace()

  // The same person applies for another job.
  await createDraft(page, 'Cook', 'Soup')
  await page.getByRole('link', { name: 'Applicants', exact: true }).click()
  await page.getByRole('button', { name: 'Add candidate' }).last().click()
  await dialog.getByLabel('Full name').fill('Rosa Rye')
  await dialog.getByLabel('Email').fill(email)
  await dialog.getByRole('button', { name: 'Add candidate' }).click()
  await expect(page.getByRole('heading', { name: 'Rosa Rye' })).toBeVisible()
  await sameFace()
  await page.getByRole('link', { name: 'Cook' }).click()
  await table(page)
  await sameFace()

  await page.goto('/dashboard')
  await expect(
    page.getByRole('region', { name: 'Next interview' }),
  ).toBeVisible()
  // The third is under "Recently viewed".
  await expect(faces(page)).toHaveCount(3)
  for (const face of await faces(page).all()) {
    expect(await address(face)).toBe(src)
  }
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(violations).toEqual([])

  await page.goto('/dashboard/candidates')
  await expect(faces(page)).toHaveCount(2)
  await page.getByRole('link', { name: 'Rosa Rye' }).first().click()
  await sameFace()
  await page.getByRole('button', { name: 'Edit details' }).click()
  await page.getByLabel('Full name').fill('Zoe Zander')
  await page.getByLabel('Email').fill('zoe@example.com')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('heading', { name: 'Zoe Zander' })).toBeVisible()
  await sameFace()
  await page.reload()
  await sameFace()
  expect(outside).toEqual([])

  // Without a session, a real id looks like any other.
  const anyone = await playwright.request.newContext({ baseURL })
  const real = await anyone.get(src!)
  const unknown = await anyone.get(`/api/avatar/${crypto.randomUUID()}`)
  for (const response of [real, unknown]) {
    expect(response.status()).toBe(200)
    expect(response.headers()['content-type']).toBe('image/svg+xml')
    expect(await response.text()).toMatch(/^<svg /)
  }
  expect(Object.keys(real.headers()).sort()).toEqual(
    Object.keys(unknown.headers()).sort(),
  )
  expect(await real.text()).not.toMatch(/rosa|zoe|example/i)
  expect((await anyone.get('/api/avatar/rosa')).status()).toBe(404)
  await anyone.dispose()
})

test('a face that does not load leaves a circle of the same size', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'No Pictures')
  const board = await createBoard(page, 'Cook', {
    Applied: ['Ann One', 'Ben Two'],
  })
  const row = page.getByRole('row', { name: 'Ann One' })
  await page.goto(`${board}?view=table`)
  await expect(faces(page)).toHaveCount(2)
  const size = await row.boundingBox()

  await page.route('**/api/avatar/**', (route) => route.abort())
  const failed = page.waitForEvent('requestfailed')
  await page.reload()
  await failed
  expect(await row.boundingBox()).toEqual(size)
  const circle = faces(page).first()
  await expect(circle).toHaveCSS('background-color', 'rgb(254, 210, 148)')
  expect(await circle.boundingBox()).toMatchObject({ width: 40, height: 40 })

  await page.setViewportSize({ width: 375, height: 800 })
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(375)
})

test('the face changes with the person', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Next Faces')
  await createBoard(page, 'Cook', { Applied: ['Ann One', 'Ben Two'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  const ann = await onlyFace(page)
  await page.getByRole('button', { name: 'Next candidate' }).click()
  await expect(page.getByRole('heading', { name: 'Ben Two' })).toBeVisible()
  expect(await onlyFace(page)).not.toBe(ann)
})
