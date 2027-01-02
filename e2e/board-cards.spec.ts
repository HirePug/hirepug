import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { describeDay } from '../src/lib/schedule.ts'
import {
  agreeBox,
  addCandidate,
  addTeammate,
  createBoard,
  drag,
  expect,
  newVisitor,
  publishJob,
  queryDatabase,
  shareJobs,
  signUpWithCompany,
  test,
  uniqueEmail,
} from './fixtures.ts'

const DAY = 86_400_000
const column = (page: Page, name: string) => page.getByRole('region', { name })
const card = (page: Page, name: string) =>
  page.getByRole('main').getByRole('listitem').filter({ hasText: name })
const video = (page: Page, name: string) =>
  card(page, name).getByRole('img', { name: 'Video call' })
const isoDay = (days: number) =>
  new Date(Date.now() + days * DAY).toISOString().slice(0, 10)
/** Such as "29 Dec". */
const shownDay = (days: number) => describeDay(isoDay(days), isoDay(0)).brief

/** Plans an interview behind the page's back. */
const planInterview = (
  board: string,
  name: string,
  startsAt: string,
  location = '',
) =>
  queryDatabase(
    'open',
    `insert into interview (organization_id, application_id, starts_at,
       duration_minutes, time_zone, location_or_link)
     select a.organization_id, a.id, $3::timestamptz, 60, 'UTC', $4
     from application a join candidate c on c.id = a.candidate_id
     where a.job_id = $1 and c.full_name = $2`,
    [board.split('/')[3]!, name, startsAt, location],
  )

/** React reports a difference with the server's page here. */
function watchErrors(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  return errors
}

test('cards tell people who applied from those the team added', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Card Words')
  const address = await publishJob(page, 'Plumber')
  await addCandidate(page, 'Ada Added')
  await page.getByRole('main').getByRole('link', { name: 'Plumber' }).click()
  await page.getByRole('button', { name: 'Add candidate' }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Full name').fill('Lin Linked')
  await dialog.getByLabel('Email').fill(uniqueEmail('candidate'))
  await dialog.getByLabel('Source', { exact: true }).selectOption('LinkedIn')
  await dialog.getByRole('button', { name: 'Add candidate' }).click()
  await expect(page.getByRole('heading', { name: 'Lin Linked' })).toBeVisible()

  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto(address)
  await visitor.getByLabel('Full name').fill('Cara Careers')
  await visitor.getByLabel('Email').fill(uniqueEmail('applicant'))
  await visitor.getByLabel(/Resume/).setInputFiles({
    name: 'cv.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7'),
  })
  await agreeBox(visitor).check()
  // Faster than any person, the form counts as spam.
  await visitor.waitForTimeout(3000)
  await visitor.getByRole('button', { name: 'Send application' }).click()
  await expect(
    visitor.getByRole('heading', { name: 'Thank you for applying' }),
  ).toBeVisible()

  await page.getByRole('main').getByRole('link', { name: 'Plumber' }).click()
  await page.reload()
  await expect(card(page, 'Ada Added')).toContainText('Added today')
  await expect(card(page, 'Lin Linked')).toContainText('Added today')
  await expect(card(page, 'Cara Careers')).toContainText('Applied today')
  await expect(page.getByRole('main')).not.toContainText(/Interview (to|\d)/)
})

test.describe('interviews on the cards', () => {
  test.use({ timezoneId: 'UTC' })

  test('follow what is planned, moved, completed and canceled', async ({
    page,
  }) => {
    test.slow()
    await signUpWithCompany(page, 'Olga Owner', 'Card Dates')
    await createBoard(page, 'Judge', { Applied: ['Ann One', 'Ben Two'] })
    const save = async (date: string, location: string) => {
      const dialog = page.getByRole('dialog')
      await dialog.getByLabel('Date', { exact: true }).fill(date)
      await dialog.getByLabel('Start time').fill('10:00')
      await dialog.getByLabel(/Meeting link/).fill(location)
      await dialog.getByRole('button', { name: 'Save' }).click()
      await expect(dialog).toHaveCount(0)
    }
    const press = (name: string) =>
      page.getByRole('button', { name, exact: true }).click()
    const open = () => page.getByRole('link', { name: 'Ann One' }).click()
    const back = () => page.getByRole('link', { name: 'Judge' }).click()

    await open()
    await press('Add interview')
    await save(isoDay(1), 'https://meet.example/court')
    await back()
    const line = card(page, 'Ann One').getByText(/^Interview/)
    await expect(line).toHaveText('Interview tomorrow')
    await expect(line).toHaveAttribute('title', /^\d+ \w+ \d{4}, 10:00$/)
    await expect(video(page, 'Ann One')).toBeVisible()
    await expect(card(page, 'Ben Two')).not.toContainText('Interview')
    await expect(column(page, 'Applied 2')).toBeVisible()

    // To another day, and to a place instead of a call.
    await open()
    await press('Edit')
    await save(isoDay(9), 'Office, 2nd floor')
    await back()
    await expect(line).toHaveText(`Interview ${shownDay(9)}`)
    await expect(video(page, 'Ann One')).toHaveCount(0)

    // The next one takes its place, without any location.
    await open()
    await press('Add interview')
    await save(isoDay(5), '')
    await back()
    await expect(line).toHaveText(`Interview ${shownDay(5)}`)
    await expect(video(page, 'Ann One')).toHaveCount(0)
    await expect(column(page, 'Applied 2')).toBeVisible()

    // The page lists the soonest one last.
    await open()
    await page.getByRole('button', { name: 'Mark completed' }).last().click()
    await expect(page.getByText('Interview completed').first()).toBeVisible()
    await back()
    await expect(line).toHaveText(`Interview ${shownDay(9)}`)
    await open()
    await press('Cancel interview')
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Cancel interview' })
      .click()
    await expect(page.getByText('Interview canceled').first()).toBeVisible()
    await back()
    await expect(card(page, 'Ann One')).toContainText('Added 9d ago')
    await expect(line).toHaveCount(0)
  })

  test('end in the answer, on one line in the card', async ({ page }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Card Answers')
    const board = await createBoard(page, 'Judge', { Applied: ['Ann One'] })
    await planInterview(
      board,
      'Ann One',
      `${isoDay(1)}T10:00Z`,
      'https://meet.example/court',
    )
    const line = card(page, 'Ann One').getByText(/^Interview/)
    /** How high the card is, and the room between its text and its edge. */
    const measure = async (text: string) => {
      await page.reload()
      await expect(line).toHaveText(text)
      return line.evaluate((element) => {
        const words = document.createRange()
        words.selectNodeContents(element)
        const box = element.closest('li')!.getBoundingClientRect()
        const ends = [...words.getClientRects()].map(({ right }) => right)
        return { height: box.height, room: box.right - ends[0]! }
      })
    }
    const before = await measure('Interview tomorrow')
    for (const answer of ['accepted', 'declined']) {
      await queryDatabase(
        'open',
        `update interview set candidate_rsvp = $2 where application_id in
           (select id from application where job_id = $1)`,
        [board.split('/')[3]!, answer],
      )
      for (const width of [1280, 375]) {
        await page.setViewportSize({ width, height: 720 })
        const after = await measure(`Interview tomorrow, ${answer}`)
        expect(after.height).toBe(before.height)
        expect(after.room).toBeGreaterThan(1)
      }
    }
  })

  test('stay while cards move, leave and come back', async ({ page }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Card Moves')
    const board = await createBoard(page, 'Judge', { Applied: ['Ann One'] })
    await planInterview(
      board,
      'Ann One',
      `${isoDay(1)}T10:00Z`,
      'https://meet.example/court',
    )
    await page.reload()
    const expectAll = async (stage: string) => {
      const place = column(page, `${stage} 1`)
      await expect(place).toContainText('Added 9d ago')
      await expect(place).toContainText('Interview tomorrow')
      await expect(video(page, 'Ann One')).toBeVisible()
    }
    const choose = async (name: string) => {
      await page.getByRole('button', { name: 'Move Ann One' }).click()
      await page.getByRole('menuitem', { name }).click()
    }
    await expectAll('Applied')
    await drag(page, card(page, 'Ann One'), column(page, 'Interview'))
    await expectAll('Interview')
    await expect(page.getByText('Ann One moved to Interview')).toBeVisible()
    await choose('Offer')
    await expectAll('Offer')
    await expect(page.getByText('Ann One moved to Offer')).toBeVisible()

    // Refused, without a connection to load the board again either.
    await page.route('**/_serverFn/**', (route) => route.abort())
    await choose('Reject')
    await expect(
      page.locator('[data-sonner-toast][data-type="error"]').first(),
    ).toBeVisible()
    await expectAll('Offer')
    await page.unroute('**/_serverFn/**')

    await choose('Reject')
    await expect(page.getByText('Ann One rejected')).toBeVisible()
    await expect(card(page, 'Ann One')).toHaveCount(0)
    await page.getByRole('button', { name: 'Undo' }).click()
    await expectAll('Offer')
  })

  test('fit in the narrowest columns', async ({ page, browser, baseURL }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Card Widths')
    const long = 'Wolfeschlegelsteinhausenbergerdorff'
    const board = await createBoard(page, 'Judge', {
      Applied: [long, 'Ann One', 'Ben Two'],
    })
    await queryDatabase(
      'open',
      `update application set origin = 'applied',
         applied_at = now() - interval '365 days' where job_id = $1`,
      [board.split('/')[3]!],
    )
    const link = 'https://meet.example/court'
    await planInterview(board, long, `${isoDay(1)}T10:00Z`, link)
    await planInterview(board, 'Ann One', `${isoDay(1)}T10:00Z`, link)
    await page.setViewportSize({ width: 375, height: 800 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const errors = watchErrors(page)
    await page.reload()
    await expect(card(page, long)).toContainText('Interview tomorrow')
    await expect(card(page, long)).toContainText('Applied 365d ago')

    const place = (await column(page, 'Applied 3').boundingBox())!
    expect(place.width).toBe(196)
    const right = place.x + place.width - 8
    for (const name of [long, 'Ann One', 'Ben Two']) {
      const box = (await card(page, name).boundingBox())!
      expect(box.x + box.width).toBeLessThanOrEqual(right)
      expect(
        await card(page, name).evaluate((e) => e.scrollWidth - e.clientWidth),
      ).toBeLessThanOrEqual(0)
      for (const label of [`Move ${name}`, `Tags of ${name}`]) {
        const control = card(page, name).getByRole('button', { name: label })
        const button = (await control.boundingBox())!
        expect(button.x + button.width).toBeLessThanOrEqual(box.x + box.width)
        expect(button.y + button.height).toBeLessThanOrEqual(box.y + box.height)
        expect(button.width).toBeGreaterThanOrEqual(44)
      }
    }
    // The date fits on one line, beside the button.
    const date = card(page, 'Ben Two').getByText('Applied 365d ago')
    expect((await date.boundingBox())!.height).toBeLessThan(25)
    expect(
      await date.evaluate((e) => {
        const text = document.createRange()
        text.selectNodeContents(e)
        return (
          text.getBoundingClientRect().right <= e.getBoundingClientRect().right
        )
      }),
    ).toBe(true)
    // The icon is no link.
    const colour = (e: Element) => getComputedStyle(e).color
    expect(await video(page, 'Ann One').evaluate(colour)).toBe(
      await card(page, 'Ann One')
        .getByText(/^Interview/)
        .evaluate(colour),
    )
    // Nothing is left empty on the card without an interview.
    const height = async (on: Page, name: string) =>
      (await card(on, name).boundingBox())!.height
    expect(await height(page, 'Ben Two')).toBeLessThan(63)
    expect(await height(page, 'Ben Two')).toBeLessThan(
      await height(page, 'Ann One'),
    )
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375)
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([])
    expect(errors).toEqual([])

    // The page from the server, which does not know the day, is as high.
    const context = await browser.newContext({
      baseURL,
      javaScriptEnabled: false,
      storageState: await page.context().storageState(),
      viewport: { width: 375, height: 800 },
    })
    const plain = await context.newPage()
    await plain.goto(board)
    await expect(card(plain, 'Ann One')).not.toContainText('tomorrow')
    for (const name of [long, 'Ann One', 'Ben Two']) {
      expect(await height(plain, name)).toBe(await height(page, name))
    }
    await context.close()
  })
})

test.describe('two time zones', () => {
  test.use({ timezoneId: 'Pacific/Kiritimati' })

  test('everyone sees the day of an interview where they are', async ({
    page,
    browser,
  }) => {
    await signUpWithCompany(page, 'Olga Owner', 'Card Zones')
    // Not an interviewer.
    const mate = await addTeammate(page, browser, 'Mia Mate', 'Pacific/Niue')
    const board = await createBoard(page, 'Judge', { Applied: ['Ann One'] })
    await shareJobs('Card Zones')
    await planInterview(board, 'Ann One', '2099-01-01T20:00Z')
    for (const [viewer, day, time] of [
      [page, '2 Jan', '2 Jan 2099, 10:00'],
      [mate, '1 Jan', '1 Jan 2099, 09:00'],
    ] as const) {
      const errors = watchErrors(viewer)
      await viewer.goto(board)
      const line = card(viewer, 'Ann One').getByText(/^Interview/)
      await expect(line).toHaveText(`Interview ${day}`)
      await expect(line).toHaveAttribute('title', time)
      expect(errors).toEqual([])
    }
  })
})
