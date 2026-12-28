import type { Locator, Page } from '@playwright/test'
import {
  addTeammate,
  createBoard,
  expect,
  holdReload,
  holdSending,
  openTab,
  queryDatabase,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const button = (at: Page | Locator, name: string) =>
  at.getByRole('button', { name, exact: true })
const stage = (page: Page, name: string) =>
  page.getByRole('group', { name, exact: true })
const verdict = (at: Page | Locator, name: string) =>
  at.getByRole('radio', { name, exact: true })
const takeaways = (at: Page | Locator) => at.getByLabel('Takeaways (optional)')
const stages = (page: Page) =>
  page
    .locator('section', {
      has: page.getByRole('heading', { name: 'Reviews', exact: true }),
    })
    .getByRole('heading', { level: 3 })
const question = 'You have unsaved changes. Leave without saving?'
const gone =
  'This stage does not exist any more. Copy your text before you leave.'

/** Opens a page once React is ready. */
const open = (page: Page, path: string) =>
  page.goto(path, { waitUntil: 'networkidle' })

/** Counts the questions about unsaved changes, and stays. */
function watchQuestions(page: Page) {
  const asked: string[] = []
  page.on('dialog', (dialog) => {
    asked.push(dialog.type() === 'confirm' ? dialog.message() : dialog.type())
    return dialog.dismiss()
  })
  return asked
}

/** A company with one candidate, open on the page. Returns the address. */
async function openCandidate(page: Page, company: string, at = 'Screening') {
  await signUpWithCompany(page, 'Olga Owner', company)
  await createBoard(page, 'Cook', { [at]: ['Ann One'] })
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  return page.url()
}

/** Adds a teammate who can only review, and opens the candidate for them. */
async function addReviewer(
  page: Page,
  company: string,
  address: string,
  addMate: () => Promise<Page>,
) {
  const mate = await addMate()
  await shareJobs(company)
  await queryDatabase(
    'open',
    `update job_member set role = 'can_review' from organization
     where organization.id = organization_id and organization.name = $1
       and role <> 'lead'`,
    [company],
  )
  await open(page, address)
  await open(mate, address)
  return mate
}

async function submit(page: Page, at: string, choice: string, text = '') {
  await verdict(stage(page, at), choice).check()
  if (text) await takeaways(stage(page, at)).fill(text)
  await button(stage(page, at), 'Submit review').click()
  await expect(button(stage(page, at), 'Edit')).toBeVisible()
}

async function moveTo(page: Page, name: string) {
  await page.getByRole('combobox', { name: 'Stage' }).click()
  await page.getByRole('option', { name }).click()
  await expect(page.getByText(`Moved to ${name}`)).toBeVisible()
}

test('a draft saves by itself, and only its author ever sees it', async ({
  page,
  browser,
}) => {
  const address = await openCandidate(page, 'Quiet Drafts')
  const mate = await addReviewer(page, 'Quiet Drafts', address, () =>
    addTeammate(page, browser, 'Mia Mate'),
  )
  const here = stage(page, 'Screening')
  await expect(here.getByRole('status')).toHaveText('')
  await takeaways(here).fill('Half a thought')
  await expect(here.getByRole('status')).toHaveText('Saving draft…')
  await expect(here.getByRole('status')).toHaveText('Draft saved')
  await page.reload()
  await expect(takeaways(here)).toHaveValue('Half a thought')
  await expect(here.getByRole('status')).toHaveText('Draft saved')
  // Also on the way back, from what the browser remembers.
  await takeaways(here).fill('A whole thought')
  await expect(here.getByRole('status')).toHaveText('Saving draft…')
  await expect(here.getByRole('status')).toHaveText('Draft saved')
  await page.getByRole('link', { name: 'Reports' }).click()
  await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible()
  const release = await holdReload(page)
  await page.goBack()
  await expect(takeaways(here)).toHaveValue('A whole thought')
  release()

  const answer = await mate.request.get(address)
  expect(await answer.text()).not.toContain('whole thought')
  await mate.reload()
  await expect(mate.getByText('Takeaways')).toBeVisible()
  await expect(mate.getByText(/hidden until|thought/)).toHaveCount(0)
  await expect(mate.getByRole('tabpanel', { name: 'Activity' })).toHaveText('')
})

test('says when a draft is not saved, and asks before leaving', async ({
  page,
}) => {
  await openCandidate(page, 'Broken Lines')
  await page.waitForLoadState('networkidle')
  const asked = watchQuestions(page)
  const status = stage(page, 'Screening').getByRole('status')
  const home = page.getByRole('link', { name: 'Home' })
  await page.route('**/_serverFn/**', (route) => route.abort())
  await takeaways(page).fill('Good')
  await expect(status).toHaveText('Draft not saved. Check your connection.')
  await home.click()
  await expect.poll(() => asked).toEqual([question])
  await expect(takeaways(page)).toHaveValue('Good')

  // The next change tries again.
  await page.unroute('**/_serverFn/**')
  await takeaways(page).fill('Good cook')
  await expect(status).toHaveText('Draft saved')

  // Also after a text that is too long.
  await takeaways(page).fill('x'.repeat(5001))
  await expect(status).toHaveText(
    'Draft not saved. Use at most 5,000 characters.',
  )
  await takeaways(page).fill('Good chef')
  await expect(status).toHaveText('Draft saved')
  await home.click()
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
  expect(asked).toEqual([question])
})

test('saves what is typed while an earlier draft is on its way', async ({
  page,
}) => {
  const address = await openCandidate(page, 'Fast Fingers')
  const here = stage(page, 'Screening')
  const status = here.getByRole('status')
  const saving = await holdSending(page)
  const first = page.waitForRequest((request) => request.method() === 'POST')
  await takeaways(here).fill('One')
  await first
  await takeaways(here).fill('One two')
  saving.release()
  await expect(status).toHaveText('Draft saved')
  await expect(takeaways(here)).toHaveValue('One two')
  await page.goto(address)
  await expect(takeaways(here)).toHaveValue('One two')

  // Back to what was saved before the one on its way.
  const again = await holdSending(page)
  const second = page.waitForRequest((request) => request.method() === 'POST')
  await takeaways(here).fill('Three')
  await second
  await takeaways(here).fill('One two')
  again.release()
  await expect(status).toHaveText('Draft saved')
  await page.goto(address)
  await expect(takeaways(here)).toHaveValue('One two')
})

test('keeps what is typed before the scripts of the page have run', async ({
  page,
}) => {
  const address = await openCandidate(page, 'Early Words')
  const held = Promise.withResolvers<void>()
  await page.route('**/*.js', async (route) => {
    await held.promise
    await route.continue()
  })
  await page.goto(address, { waitUntil: 'commit' })
  await takeaways(page).fill('Early')
  await verdict(page, 'Yes').check()
  held.resolve()
  await expect(page.getByText('Draft saved')).toBeVisible()
  await page.reload()
  await expect(takeaways(page)).toHaveValue('Early')
  await expect(verdict(page, 'Yes')).toBeChecked()
})

test('nobody reads the reviews of others before they submit their own', async ({
  page,
  browser,
}) => {
  const address = await openCandidate(page, 'Blind Tasting')
  const mate = await addReviewer(page, 'Blind Tasting', address, () =>
    addTeammate(page, browser, 'Mia Mate'),
  )
  await button(mate, 'Submit review').click()
  await expect(mate.getByText('Choose a verdict.')).toBeVisible()
  await expect(verdict(mate, 'Strong no')).toBeFocused()
  await verdict(mate, 'Strong yes').check()
  await expect(mate.getByText('Choose a verdict.')).toHaveCount(0)
  await takeaways(mate).fill('Knows knives')
  await button(mate, 'Submit review').click()
  await expect(mate.getByText('Review submitted')).toBeVisible()
  await expect(button(mate, 'Edit')).toBeFocused()
  await expect(
    mate.getByText('Mia Mate submitted a review for Screening'),
  ).toBeVisible()

  // The owner is no exception, also not in the source of the page.
  const answer = await (await page.request.get(address)).text()
  expect(answer).not.toContain('Knows knives')
  await page.reload()
  const here = stage(page, 'Screening')
  await expect(
    here.getByText('1 review is hidden until you submit yours.'),
  ).toBeVisible()
  await expect(here.getByText(/Knows knives|Mia Mate|×/)).toHaveCount(0)
  await expect(
    page.getByText('Mia Mate submitted a review for Screening'),
  ).toBeVisible()
  await submit(page, 'Screening', 'No')
  await expect(here.getByText('1 × No, 1 × Strong yes')).toBeVisible()
  await expect(here.getByText('Mia Mate: Strong yes')).toBeVisible()
  await expect(here.getByText('Knows knives')).toBeVisible()
  await expect(here.getByText('Olga Owner: No')).toBeVisible()
  await mate.reload()
  await expect(mate.getByText('1 × No, 1 × Strong yes')).toBeVisible()

  // Only a change says "Edited". Cancel brings back the old text.
  await expect(mate.getByText('Edited', { exact: true })).toHaveCount(0)
  await button(mate, 'Edit').click()
  await expect(verdict(mate, 'Strong yes')).toBeFocused()
  await expect(mate.getByText('Olga Owner: No')).toBeVisible()
  await takeaways(mate).fill('Dropped')
  await button(mate, 'Cancel').click()
  await expect(mate.getByText('Knows knives')).toBeVisible()
  await expect(button(mate, 'Edit')).toBeFocused()
  await button(mate, 'Edit').click()
  await expect(takeaways(mate)).toHaveValue('Knows knives')
  await button(mate, 'Save changes').click()
  await expect(mate.getByText('Review saved')).toBeVisible()
  await expect(button(mate, 'Edit')).toBeFocused()
  await expect(mate.getByText('Edited', { exact: true })).toHaveCount(0)
  await button(mate, 'Edit').click()
  await takeaways(mate).fill('Knows pans')
  await button(mate, 'Save changes').click()
  for (const viewer of [mate, page]) {
    if (viewer === page) await page.reload()
    await expect(viewer.getByText('Knows pans')).toBeVisible()
    await expect(viewer.getByText('Edited', { exact: true })).toBeVisible()
  }
})

test('someone who can only review skips, and moves nobody', async ({
  page,
  browser,
}) => {
  const address = await openCandidate(page, 'Skipping Along')
  const mate = await addReviewer(page, 'Skipping Along', address, () =>
    addTeammate(page, browser, 'Mia Mate'),
  )
  await submit(page, 'Screening', 'Yes', 'Fine')
  await mate.reload()
  await takeaways(mate).fill('Not sure yet')
  await expect(
    mate.getByText('The timeline will say that you did.'),
  ).toBeVisible()
  const skip = button(mate, 'Skip and show reviews')
  await expect(skip).toBeEnabled()
  await skip.press('Enter')
  await expect(mate.getByText('Olga Owner: Yes')).toBeVisible()
  await expect(skip).toHaveCount(0)
  await expect(
    mate.locator('[tabindex="-1"]').filter({ hasText: '1 × Yes' }).last(),
  ).toBeFocused()
  await expect(
    mate.getByText(
      'Mia Mate skipped their own review and opened the reviews for Screening',
    ),
  ).toBeVisible()
  await expect(takeaways(mate)).toHaveValue('Not sure yet')
  await expect(mate.getByRole('combobox', { name: 'Stage' })).toHaveCount(0)
  await expect(button(mate, 'Reject…')).toHaveCount(0)
  await submit(mate, 'Screening', 'No')
  await expect(mate.getByText('1 × No, 1 × Yes')).toBeVisible()
})

test('each stage has its own reviews, and a form keeps its stage', async ({
  page,
  browser,
}) => {
  const address = await openCandidate(page, 'Stage By Stage')
  const mate = await addReviewer(page, 'Stage By Stage', address, () =>
    addTeammate(page, browser, 'Mia Mate'),
  )
  await submit(mate, 'Screening', 'Yes', 'First talk')
  // Nothing of this is saved before the move is.
  await takeaways(page).fill('Still writing')
  await moveTo(page, 'Interview')
  await expect(stages(page)).toHaveText(['Interview', 'Screening'])
  await expect(takeaways(stage(page, 'Interview'))).toHaveValue('')
  await expect(takeaways(stage(page, 'Screening'))).toHaveValue('Still writing')
  await expect(stage(page, 'Screening').getByText('Draft saved')).toBeVisible()
  await page.reload()
  await expect(takeaways(stage(page, 'Screening'))).toHaveValue('Still writing')
  await expect(
    stage(page, 'Screening').getByText(
      '1 review is hidden until you submit yours.',
    ),
  ).toBeVisible()

  await mate.reload()
  await expect(stages(mate)).toHaveText(['Interview', 'Screening'])
  await expect(verdict(mate, 'Yes')).not.toBeChecked()
  await expect(stage(mate, 'Screening').getByText('First talk')).toBeVisible()
  await submit(mate, 'Interview', 'Strong no')
  await expect(stage(mate, 'Screening').getByText('1 × Yes')).toBeVisible()

  // For a stage they were not asked about. The latest comes first.
  await moveTo(page, 'Offer')
  await expect(stages(page)).toHaveText(['Offer', 'Interview', 'Screening'])
  const interview = stage(page, 'Interview')
  await expect(takeaways(interview)).toHaveCount(0)
  await button(interview, 'Add review').click()
  await expect(verdict(interview, 'Strong no')).toBeFocused()
  await submit(page, 'Interview', 'No')
  await expect(interview.getByText('1 × Strong no, 1 × No')).toBeVisible()
  await expect(button(interview, 'Edit')).toBeFocused()
})

test('the text stays when the stage is deleted meanwhile', async ({ page }) => {
  await openCandidate(page, 'Lost Stages')
  await page.waitForLoadState('networkidle')
  const asked = watchQuestions(page)
  await verdict(page, 'Yes').check()
  await takeaways(page).fill('Worth keeping')
  await expect(page.getByText('Draft saved')).toBeVisible()
  await queryDatabase(
    'open',
    `with place as (
       select application.id, application.job_id from application
       join candidate on candidate.id = candidate_id
       join organization on organization.id = application.organization_id
       where organization.name = $1
     ), moved as (
       update application set stage_id = stage.id from place, stage
       where application.id = place.id and stage.job_id = place.job_id
         and stage.name = 'Offer'
     )
     delete from review using place where application_id = place.id`,
    ['Lost Stages'],
  )
  await queryDatabase(
    'open',
    `delete from stage using organization
     where organization.id = organization_id and organization.name = $1
       and stage.name = 'Screening'`,
    ['Lost Stages'],
  )
  await button(page, 'Submit review').click()
  await expect(page.getByText(gone)).toBeVisible()
  const lost = stage(page, 'Screening (deleted stage)')
  await expect(takeaways(lost)).toHaveValue('Worth keeping')
  await expect(takeaways(lost)).toBeFocused()
  await expect(verdict(lost, 'Yes')).toBeChecked()
  await expect(takeaways(stage(page, 'Offer'))).toHaveValue('')
  await page.getByRole('link', { name: 'Home' }).click()
  await expect.poll(() => asked).toEqual([question])
})

test('an answer from before a save does not bring back the old text', async ({
  page,
}) => {
  const address = await openCandidate(page, 'Crossed Answers')
  const here = stage(page, 'Screening')
  await takeaways(here).fill('Old')
  await expect(here.getByText('Draft saved')).toBeVisible()
  await open(page, address)
  // Read now, and shown after the next save.
  const held = Promise.withResolvers<void>()
  const read = Promise.withResolvers<void>()
  let caught = false
  await page.route('**/_serverFn/**', async (route) => {
    if (caught || route.request().method() !== 'GET') return route.fallback()
    caught = true
    const answer = await route.fetch()
    read.resolve()
    await held.promise
    await route.fulfill({ response: answer })
  })
  await page.clock.setFixedTime(
    (await page.evaluate(() => Date.now())) + 60_000,
  )
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
  await read.promise
  await takeaways(here).fill('New')
  await expect(here.getByText('Saving draft…')).toBeVisible()
  await expect(here.getByText('Draft saved')).toBeVisible()
  held.resolve()
  await page.waitForLoadState('networkidle')
  await expect(takeaways(here)).toHaveValue('New')
  await page.goto(address)
  await expect(takeaways(here)).toHaveValue('New')
})

test('a draft that another tab changed is not written back', async ({
  page,
}) => {
  const address = await openCandidate(page, 'Double Drafts')
  await verdict(page, 'Yes').check()
  await takeaways(page).fill('Old')
  await expect(page.getByText('Draft saved')).toBeVisible()
  const other = await page.context().newPage()
  await open(other, address)
  await takeaways(other).fill('New')
  await expect(other.getByText('Saving draft…')).toBeVisible()
  await expect(other.getByText('Draft saved')).toBeVisible()
  await page.clock.setFixedTime(
    (await page.evaluate(() => Date.now())) + 60_000,
  )
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
  await expect(takeaways(page)).toHaveValue('New')

  // Submitted there, while there is something new here.
  await button(other, 'Submit review').click()
  await expect(other.getByText('Review submitted')).toBeVisible()
  await takeaways(page).fill('Newest')
  await expect(button(page, 'Save changes')).toBeVisible()
  await expect(takeaways(page)).toHaveValue('Newest')
  await button(page, 'Cancel').click()
  await expect(page.getByText('Olga Owner: Yes')).toBeVisible()
  await expect(page.getByText('New', { exact: true })).toBeVisible()
})

test('long names and words fit a phone', async ({ page, browser }) => {
  const long = 'Interview with everyone who works in the kitchen every night'
  const address = await openCandidate(page, 'Tiny Kitchens', 'Interview')
  await queryDatabase(
    'open',
    `update stage set name = $2 from organization
     where organization.id = organization_id and organization.name = $1
       and stage.name = 'Interview'`,
    ['Tiny Kitchens', long],
  )
  const name = 'Wolfeschlegelsteinhausenbergerdorffsch'
  expect(name).toHaveLength(38)
  const mate = await addReviewer(page, 'Tiny Kitchens', address, () =>
    addTeammate(page, browser, name),
  )
  const word = 'Donaudampfschifffahrtselektrizitätenhauptbetriebswerk'.repeat(3)
  await submit(mate, long, 'Strong yes', word)
  await mate.setViewportSize({ width: 375, height: 700 })
  const fits = async (viewer: Page) => {
    expect(
      await viewer.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true)
    expect(
      await stage(viewer, long).evaluate((part) =>
        [part, ...part.querySelectorAll('*')].every(
          (box) =>
            !box.clientWidth ||
            box.matches('.sr-only') ||
            box.scrollWidth <= box.clientWidth,
        ),
      ),
    ).toBe(true)
  }
  await fits(mate)
  await button(mate, 'Edit').scrollIntoViewIfNeeded()
  await expect(button(mate, 'Edit')).toBeInViewport({ ratio: 0.99 })
  await button(mate, 'Edit').click()
  await fits(mate)
  await page.reload()
  await page.setViewportSize({ width: 375, height: 700 })
  await expect(button(page, 'Skip and show reviews')).toBeVisible()
  await fits(page)
  await submit(page, long, 'No', word)
  await fits(page)
  await openTab(page, 'Activity')
  await expect(
    page.getByText(`${name} submitted a review for ${long}`),
  ).toBeVisible()
})
