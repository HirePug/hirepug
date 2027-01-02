import type { Page, Request } from '@playwright/test'
import {
  createBoard,
  expect,
  holdSending,
  openStage,
  openTab,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

// What a page shows when someone comes back to it after it was left while it was
// loading its data: what was saved, and of a long conversation the newest emails.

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
  const reading: Promise<unknown>[] = []
  await page.route('**/_serverFn/**', async (route) => {
    const url = decodeURIComponent(route.request().url())
    if (!url.includes(`"${pageId}"`) || !url.includes('"known"'))
      return route.fallback()
    const answer = route.fetch()
    reading.push(answer)
    const response = await answer
    answered.resolve()
    await held.promise
    await route.fulfill({ response })
  })
  return {
    /** The server has read the data by then. */
    answered: answered.promise,
    /** The same for all that was asked for until now. */
    allRead: () => Promise.all(reading),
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

/** Makes an open page load its data again. From then on its clock stands still,
 * so whoever comes back does that within a second. */
async function reloadData(page: Page) {
  const now = await page.evaluate(() => Date.now())
  await page.clock.setFixedTime(now + 60_000)
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
}

for (const [when, company] of [
  ['after', 'Outrun Notes'],
  ['before', 'Overtaken Notes'],
] as const) {
  test(`an application opened again ${when} an answer from before a save shows what was saved`, async ({
    page,
  }) => {
    page.on('dialog', (dialog) => dialog.accept())
    await signUpWithCompany(page, 'Olga Owner', company)
    await createBoard(page, 'Baker', { Applied: ['Ann One', 'Ben Two'] })
    await page.getByRole('link', { name: 'Ann One' }).click()
    await expect(heading(page, 'Ann One')).toBeVisible()
    const id = new URL(page.url()).pathname.split('/').at(-1)!
    await page.reload({ waitUntil: 'networkidle' })
    await openTab(page, 'Notes')

    const save = await holdSending(page)
    await page.getByLabel('Add a note').fill('Bakes well')
    await button(page, 'Add note').click()
    const reload = await holdReloads(page, id)
    await reloadData(page)
    await reload.answered
    await button(page, 'Next candidate').click()
    await expect(heading(page, 'Ben Two')).toBeVisible()
    await reload.allRead()
    save.release()
    await expect(page.getByText('Note saved')).toBeVisible()
    if (when === 'after') await reload.letGo()
    await button(page, 'Previous candidate').click()
    await expect(heading(page, 'Ann One')).toBeVisible()
    if (when === 'before') await reload.letGo()
    await openTab(page, 'Notes')
    await expect(
      page.getByRole('listitem').getByText('Bakes well'),
    ).toBeVisible()
  })
}

test('a draft that is saved last does not hide another save', async ({ page }, {
  repeatEachIndex,
}) => {
  page.on('dialog', (dialog) => dialog.accept())
  // Another company each time with --repeat-each.
  const company = `Outrun Drafts ${repeatEachIndex}`
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Baker', { Screening: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(heading(page, 'Ann One')).toBeVisible()
  await page.reload({ waitUntil: 'networkidle' })
  await openTab(page, 'Notes')

  const draft = await holdSending(page)
  const note = Promise.withResolvers<void>()
  await page.route('**/_serverFn/**', async (route) => {
    if (!route.request().postData()?.includes('Bakes well'))
      return route.fallback()
    await note.promise
    await route.continue()
  })
  await page.getByLabel('Add a note').fill('Bakes well')
  await button(page, 'Add note').click()
  const stage = await openStage(page, 'Screening')
  const sent = (text: string) => (request: Request) =>
    request.postData()?.includes(text) === true
  const sending = page.waitForRequest(sent('Half a thought'))
  await stage.getByLabel('Takeaways (optional)').fill('Half a thought')
  await sending
  // To the board, as from the browser's list of pages. One Back would only close
  // the drawer, which stays with the candidate until the draft is saved.
  await page.evaluate(() => window.history.go(-2))
  await expect(heading(page, 'Baker')).toBeVisible()
  // Whoever comes back does that within a second.
  await page.clock.setFixedTime(await page.evaluate(() => Date.now()))
  note.resolve()
  await expect(page.getByText('Note saved')).toBeVisible()
  const saved = page.waitForEvent('requestfinished', sent('Half a thought'))
  draft.release()
  await saved
  await page.goForward()
  await expect(heading(page, 'Ann One')).toBeVisible()
  await openTab(page, 'Notes')
  await expect(page.getByRole('listitem').getByText('Bakes well')).toBeVisible()
})

test('a candidate opened again after an answer from before a save shows what was saved', async ({
  page,
}) => {
  page.on('dialog', (dialog) => dialog.accept())
  await signUpWithCompany(page, 'Olga Owner', 'Outrun Details')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await page.getByRole('link', { name: /see all applications$/ }).click()
  await expect(button(page, 'Edit details')).toBeVisible()
  const id = new URL(page.url()).pathname.split('/').at(-1)!
  await page.reload({ waitUntil: 'networkidle' })

  const save = await holdSending(page)
  await button(page, 'Edit details').click()
  await page.getByRole('dialog').getByLabel('Phone').fill('0123 456')
  await button(page, 'Save').click()
  await page.keyboard.press('Escape')
  const reload = await holdReloads(page, id)
  await reloadData(page)
  await reload.answered
  await page.getByRole('link', { name: 'All candidates' }).click()
  await expect(heading(page, 'Candidates')).toBeVisible()
  await reload.allRead()
  save.release()
  await expect(page.getByText('Details saved')).toBeVisible()
  await reload.letGo()
  await page.goBack()
  await expect(heading(page, 'Ann One')).toBeVisible()
  await expect(
    page.getByRole('main').getByText('0123 456', { exact: true }),
  ).toBeVisible()
})

// A page that the browser has no data for asks for it while a save is on its
// way, and the answer from before the save comes after it.

test('a candidate opened for the first time during a save shows what was saved', async ({
  page,
}) => {
  page.on('dialog', (dialog) => dialog.accept())
  await signUpWithCompany(page, 'Olga Owner', 'Unopened Candidates')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(heading(page, 'Ann One')).toBeVisible()
  await page.reload({ waitUntil: 'networkidle' })
  const candidate = page.getByRole('link', { name: /see all applications$/ })
  const id = (await candidate.getAttribute('href'))!.split('/').at(-1)!

  const save = await holdSending(page)
  await button(page, 'Mark withdrawn').click()
  const opening = await holdReloads(page, id)
  await candidate.click()
  await opening.answered
  await opening.allRead()
  save.release()
  await expect(page.getByText('Marked as withdrawn')).toBeVisible()
  await opening.letGo()
  await expect(button(page, 'Edit details')).toBeVisible()
  await expect(page.getByText('Withdrawn', { exact: true })).toBeVisible()
})

test('an application opened for the first time during a save shows what was saved', async ({
  page,
}) => {
  page.on('dialog', (dialog) => dialog.accept())
  await signUpWithCompany(page, 'Olga Owner', 'Unopened Applications')
  await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await page.getByRole('link', { name: /see all applications$/ }).click()
  await expect(button(page, 'Edit details')).toBeVisible()
  // The browser forgets the application.
  await page.reload({ waitUntil: 'networkidle' })
  const application = page
    .getByRole('main')
    .getByRole('link', { name: 'Baker' })
  const id = (await application.getAttribute('href'))!.split('/').at(-1)!

  const save = await holdSending(page)
  await button(page, 'Edit details').click()
  await page.getByRole('dialog').getByLabel('Phone').fill('0123 456')
  await button(page, 'Save').click()
  await page.keyboard.press('Escape')
  const opening = await holdReloads(page, id)
  await application.click()
  await opening.answered
  await opening.allRead()
  save.release()
  await expect(page.getByText('Details saved')).toBeVisible()
  await opening.letGo()
  await expect(button(page, 'Mark withdrawn')).toBeVisible()
  await expect(
    page.getByRole('main').getByText('0123 456', { exact: true }),
  ).toBeVisible()
})
