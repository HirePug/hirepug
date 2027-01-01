import type { Page } from '@playwright/test'
import {
  createBoard,
  expect,
  openTab,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

// A long conversation starts with its newest emails again, also when its page
// was loading its data as someone left it.

const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const heading = (page: Page, name: string) =>
  page.getByRole('heading', { name, exact: true })
const older = (page: Page) => button(page, 'Show older emails')

/** The subjects "Mail 60." down to "Mail <to>.". */
const mails = (to: number) =>
  Array.from(
    { length: 61 - to },
    (_, index) => new RegExp(`Mail ${60 - index}\\.`),
  )

/** Opens the application of Ann One, who has 60 emails. Returns its id. */
async function openAnn(page: Page, company: string) {
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Baker', { Applied: ['Ann One', 'Ben Two'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(heading(page, 'Ann One')).toBeVisible()
  const id = new URL(page.url()).pathname.split('/').at(-1)!
  await queryDatabase(
    'open',
    `insert into email_message
       (organization_id, application_id, direction, "to", status, from_address,
        subject, body, read_at, created_at)
     select organization_id, id, 'in', '', 'sent', 'ann.one@example.com',
       'Mail ' || n || '.', 'Hi', now(),
       now() - interval '1 day' + interval '1 minute' * n
     from application, generate_series(1, 60) n
     where id = $1`,
    [id],
  )
  await page.reload()
  return id
}

/** Holds each answer with the data of a page, as the server gave it, until all
 * are let go. */
async function holdReloads(page: Page, pageId: string) {
  const held = Promise.withResolvers<void>()
  const answered = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    const url = decodeURIComponent(route.request().url())
    if (!url.includes(`"${pageId}"`) || !url.includes('"known"'))
      return route.fallback()
    const response = await route.fetch()
    answered.resolve()
    await held.promise
    await route.fulfill({ response })
  })
  return {
    /** The server has read the data by then. */
    answered: answered.promise,
    letGo: async () => {
      held.resolve()
      await page.unrouteAll({ behavior: 'wait' })
    },
  }
}

test('an application left while it reloads starts with its newest emails again', async ({
  page,
}) => {
  const id = await openAnn(page, 'Reloaded Applications')
  await openTab(page, 'Activity')
  const entries = page
    .getByRole('tabpanel', { name: 'Activity' })
    .getByRole('listitem')
  for (const to of [41, 21, 1]) {
    await expect(entries).toHaveText(mails(to))
    if (to > 1) await older(page).click()
  }

  const reload = await holdReloads(page, id)
  await button(page, 'Mark withdrawn').click()
  await reload.answered
  await button(page, 'Next candidate').click()
  await expect(heading(page, 'Ben Two')).toBeVisible()
  await reload.letGo()
  await button(page, 'Previous candidate').click()
  await expect(heading(page, 'Ann One')).toBeVisible()

  // What was saved is there, so this is not the list from before.
  await expect(entries).toHaveText([/withdrawn/, ...mails(41)])
  const missing = page.getByText('Older emails are not in this list yet.')
  await expect(missing).toBeVisible()
  for (const to of [21, 1]) {
    await older(page).click()
    await expect(entries).toHaveText([/withdrawn/, ...mails(to)])
  }
  await expect(missing).toHaveCount(0)
  await expect(older(page)).toHaveCount(0)
})

test('a candidate left while their page reloads starts with the newest emails again', async ({
  page,
}) => {
  const id = await openAnn(page, 'Reloaded Candidates')
  await page.getByRole('link', { name: /see all applications$/ }).click()
  await expect(button(page, 'Edit details')).toBeVisible()
  const candidateId = new URL(page.url()).pathname.split('/').at(-1)!
  const conversation = page.getByRole('group').filter({ hasText: /\d emails/ })
  const shown = conversation.locator('ol > li[id]')
  const showAll = async () => {
    await conversation.locator('summary').click()
    for (const to of [56, 41, 21, 1]) {
      // The newest is the last one here.
      await expect(shown).toHaveText(mails(to).reverse())
      if (to > 1) await older(page).click()
    }
    await expect(older(page)).toHaveCount(0)
  }
  await showAll()

  // Comes with the reload, and is not in what the browser remembers.
  await queryDatabase(
    'open',
    `update application set status = 'withdrawn' where id = $1`,
    [id],
  )
  const withdrawn = page.getByText('Withdrawn', { exact: true })
  await expect(withdrawn).toHaveCount(0)
  const reload = await holdReloads(page, candidateId)
  await button(page, 'Edit details').click()
  await page.getByRole('dialog').getByLabel('Phone').fill('0123 456')
  await button(page, 'Save').click()
  await reload.answered
  await page.keyboard.press('Escape')
  await page.getByRole('link', { name: 'All candidates' }).click()
  await expect(heading(page, 'Candidates')).toBeVisible()
  await reload.letGo()
  await page.goBack()
  await expect(heading(page, 'Ann One')).toBeVisible()

  await expect(withdrawn).toBeVisible()
  await showAll()
  await button(page, 'Edit details').click()
  await expect(page.getByLabel('Phone')).toHaveValue('0123 456')
})
