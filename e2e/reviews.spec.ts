import type { Locator, Page, Request } from '@playwright/test'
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

/** Deletes a stage like a teammate does, whose candidate goes to another one. */
async function deleteStage(company: string, name: string, next: string) {
  const change = (query: string) =>
    queryDatabase(
      'open',
      `with place as (
         select stage.id, stage.job_id from stage
         join organization on organization.id = organization_id
         where organization.name = $1 and stage.name = $2
       ) ${query}`,
      query.includes('$3') ? [company, name, next] : [company, name],
    )
  await change(
    `update application set stage_id = stage.id from place, stage
     where application.stage_id = place.id and stage.job_id = place.job_id
       and stage.name = $3`,
  )
  await change(
    `delete from review using place
     where stage_id = place.id and status = 'draft'`,
  )
  await change('delete from stage using place where stage.id = place.id')
}

/** Lets the page load its data again, as when someone comes back to the tab. */
async function comeBack(page: Page) {
  await page.clock.setFixedTime(
    (await page.evaluate(() => Date.now())) + 60_000,
  )
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
}

/** Loads something new, but not for a review. What the page got before that has
 * done its work by then. */
async function loadOther(page: Page, company: string) {
  await queryDatabase(
    'open',
    `update candidate set full_name = 'Ann Two' from organization
     where organization.id = organization_id and organization.name = $1`,
    [company],
  )
  await comeBack(page)
  await expect(page.getByRole('heading', { name: 'Ann Two' })).toBeVisible()
}

/** Cuts the connection of one tab. Returns what brings it back. */
async function cutLine(page: Page) {
  await page.route('**/*', (route) => route.abort())
  return () => page.unroute('**/*')
}

const reviewsOf = (company: string) =>
  queryDatabase<{ takeaways: string; status: string }>(
    'open',
    `select takeaways, status from review
     join organization on organization.id = organization_id
     where organization.name = $1`,
    [company],
  )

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

test('Back and a reload bring no older draft back', async ({
  page,
  context,
}) => {
  const address = await openCandidate(page, 'Newer Drafts')
  const other = await context.newPage()
  const save = async (text: string, choice: string) => {
    await open(other, address)
    await takeaways(other).fill(text)
    await verdict(other, choice).check()
    const status = stage(other, 'Screening').getByRole('status')
    await expect(status).toHaveText('Saving draft…')
    await expect(status).toHaveText('Draft saved')
  }
  const asked = watchQuestions(page)
  // Which tabs save a draft. Opening the page also sends other things.
  const saves = new Set<string>()
  context.on('request', (request) => {
    if (!request.postData()?.includes('takeaways')) return
    saves.add(request.frame().page() === page ? 'this tab' : 'the other tab')
  })
  const expectDraft = async (text: string, choice: string) => {
    // React is ready, and has looked for changes.
    await expect(button(page, 'Submit review')).toBeEnabled()
    await expect(stage(page, 'Screening').getByRole('status')).toHaveText(
      'Draft saved',
    )
    await expect(takeaways(page)).toHaveValue(text)
    await expect(verdict(page, choice)).toBeChecked()
  }

  await save('Old', 'No')
  await open(page, address)
  await expectDraft('Old', 'No')
  await save('New', 'Yes')
  await page.goto('/settings/team')
  await page.goBack()
  await expectDraft('New', 'Yes')
  await save('Newest', 'Strong yes')
  await page.reload()
  await expectDraft('Newest', 'Strong yes')

  await page.goto('/settings/team')
  expect(asked).toEqual([])
  expect([...saves]).toEqual(['the other tab'])
  expect(await reviewsOf('Newer Drafts')).toEqual([
    { takeaways: 'Newest', status: 'draft' },
  ])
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
  const first = page.waitForRequest((request) => sends(request, 'One'))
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
  const second = page.waitForRequest((request) => sends(request, 'Three'))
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
  await deleteStage('Lost Stages', 'Screening', 'Offer')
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

const elsewhere =
  'You submitted this review in another tab. Your changes here are not saved yet.'

test('text stays when the review is submitted in another tab', async ({
  page,
}) => {
  const address = await openCandidate(page, 'Split Tabs')
  await open(page, address)
  const asked = watchQuestions(page)
  const here = stage(page, 'Screening')
  const reconnect = await cutLine(page)
  await takeaways(here).fill('From the first tab')
  await expect(here.getByRole('status')).toHaveText(/^Draft not saved\./)
  const other = await page.context().newPage()
  await open(other, address)
  await submit(other, 'Screening', 'No', 'From the second tab')

  await reconnect()
  await takeaways(here).press('ArrowLeft')
  await comeBack(page)
  await expect(here.getByRole('status')).toHaveText(elsewhere)
  await expect(takeaways(here)).toHaveValue('From the first tab')
  await expect(takeaways(here)).toBeFocused()
  expect(
    await takeaways(here).evaluate((field) =>
      field instanceof HTMLTextAreaElement ? field.selectionStart : -1,
    ),
  ).toBe('From the first tab'.length - 1)
  // Nobody chose one here.
  await expect(verdict(here, 'No')).toBeChecked()
  await expect(button(here, 'Submit review')).toHaveCount(0)
  await page.getByRole('link', { name: 'Home' }).click()
  await expect.poll(() => asked).toEqual([question])

  await button(here, 'Cancel').click()
  await expect(here.getByText('From the second tab')).toBeVisible()
  await expect(button(here, 'Edit')).toBeFocused()
  expect(await reviewsOf('Split Tabs')).toEqual([
    { takeaways: 'From the second tab', status: 'submitted' },
  ])
})

test('a review that another tab submitted can still be changed', async ({
  page,
}) => {
  const address = await openCandidate(page, 'Later Tabs')
  await open(page, address)
  const here = stage(page, 'Screening')
  const reconnect = await cutLine(page)
  await verdict(here, 'Yes').check()
  await takeaways(here).fill('First')
  await expect(here.getByRole('status')).toHaveText(/^Draft not saved\./)
  const other = await page.context().newPage()
  await open(other, address)
  await submit(other, 'Screening', 'No', 'Second')
  await reconnect()
  // Finds out by saving its draft.
  await takeaways(here).fill('First again')
  await expect(here.getByRole('status')).toHaveText(elsewhere)
  await expect(verdict(here, 'Yes')).toBeChecked()
  await button(here, 'Save changes').click()
  await expect(page.getByText('Review saved')).toBeVisible()
  await expect(button(here, 'Edit')).toBeFocused()
  await expect(here.getByText('Olga Owner: Yes')).toBeVisible()
  await expect(here.getByText('First again')).toBeVisible()
  await page.reload()
  await expect(here.getByText('First again')).toBeVisible()
})

test('a form without changes closes when another tab submits', async ({
  page,
}) => {
  const address = await openCandidate(page, 'Quiet Tabs')
  await open(page, address)
  await takeaways(page).fill('Draft')
  await expect(page.getByText('Draft saved')).toBeVisible()
  const other = await page.context().newPage()
  await open(other, address)
  await submit(other, 'Screening', 'No', 'Final')
  await comeBack(page)
  await expect(page.getByText('Olga Owner: No')).toBeVisible()
  await expect(page.getByText('Final')).toBeVisible()
  await expect(takeaways(page)).toHaveCount(0)
  await expect(button(page, 'Edit')).toBeFocused()
})

test('an emptied draft is deleted, and its form closes', async ({
  page,
  browser,
}) => {
  const address = await openCandidate(page, 'Empty Pages')
  await open(page, address)
  const here = stage(page, 'Screening')
  // Always open at the current stage.
  await expect(button(here, 'Submit review')).toBeVisible()
  await expect(button(here, 'Cancel')).toHaveCount(0)
  const status = here.getByRole('status')
  const drafts = () => reviewsOf('Empty Pages')
  await takeaways(here).fill('Oops')
  await expect(status).toHaveText('Draft saved')
  await takeaways(here).fill('  ')
  await expect(status).toHaveText('')
  await expect.poll(drafts).toEqual([])
  await takeaways(here).fill('Again')
  await expect(status).toHaveText('Draft saved')
  await moveTo(page, 'Offer')
  await expect(button(here, 'Cancel')).toBeVisible()
  await takeaways(here).fill('')
  await expect(status).toHaveText('')
  await expect.poll(drafts).toEqual([])
  await expect(takeaways(here)).toBeFocused()
  await page.reload()
  await expect(stages(page)).toHaveText(['Offer'])

  // "Add review" is for a stage that has a review.
  const mate = await addReviewer(page, 'Empty Pages', address, () =>
    addTeammate(page, browser, 'Mia Mate'),
  )
  await submit(mate, 'Offer', 'Yes')
  await moveTo(page, 'Interview')
  const offer = stage(page, 'Offer')
  await button(offer, 'Add review').click()
  await button(offer, 'Cancel').click()
  await expect(takeaways(offer)).toHaveCount(0)
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await expect(button(offer, 'Add review')).toBeFocused()
})

test('a draft is deleted after a question', async ({ page }) => {
  const address = await openCandidate(page, 'Dropped Drafts')
  await open(page, address)
  const here = stage(page, 'Screening')
  await verdict(here, 'Yes').check()
  await takeaways(here).fill('Half')
  await expect(here.getByText('Draft saved')).toBeVisible()
  await moveTo(page, 'Offer')
  const cancel = button(here, 'Cancel')
  const dialog = page.getByRole('alertdialog', { name: 'Delete this draft?' })
  await cancel.click()
  await expect(
    dialog.getByText('Everything you filled in for Screening will be deleted.'),
  ).toBeVisible()
  await button(dialog, 'Cancel').click()
  await expect(dialog).toHaveCount(0)
  await expect(cancel).toBeFocused()
  await expect(takeaways(here)).toHaveValue('Half')
  await expect(verdict(here, 'Yes')).toBeChecked()

  // Without a connection.
  const reconnect = await cutLine(page)
  await cancel.click()
  await button(dialog, 'Delete draft').click()
  await expect(here.getByRole('alert')).toHaveText(
    'Your draft was not deleted. HirePug could not be reached. Check your connection and try again.',
  )
  await expect(takeaways(here)).toHaveValue('Half')
  await expect(dialog).toHaveCount(0)
  await expect(cancel).toBeFocused()
  await reconnect()
  await takeaways(here).fill('Half a')
  await expect(here.getByRole('alert')).toHaveCount(0)
  await expect(here.getByRole('status')).toHaveText('Draft saved')

  // While a draft is on its way.
  const saving = await holdSending(page)
  const sent = page.waitForRequest((request) =>
    sends(request, 'Half a thought'),
  )
  await takeaways(here).fill('Half a thought')
  await sent
  await cancel.click()
  await button(dialog, 'Delete draft').click()
  await expect(takeaways(here)).toBeDisabled()
  saving.release()
  await expect(here).toHaveCount(0)
  await expect(
    page.getByRole('group', { name: 'Reviews', exact: true }),
  ).toBeFocused()
  await page.reload()
  await expect(stages(page)).toHaveText(['Offer'])
  expect(await reviewsOf('Dropped Drafts')).toEqual([])
})

test('nothing is deleted when another tab submitted the draft', async ({
  page,
}) => {
  const address = await openCandidate(page, 'Kept Reviews')
  await verdict(page, 'Yes').check()
  await expect(page.getByText('Draft saved')).toBeVisible()
  await moveTo(page, 'Offer')
  await open(page, address)
  const other = await page.context().newPage()
  await open(other, address)
  await button(stage(other, 'Screening'), 'Submit review').click()
  await expect(other.getByText('Review submitted')).toBeVisible()
  const here = stage(page, 'Screening')
  await button(here, 'Cancel').click()
  await button(page.getByRole('alertdialog'), 'Delete draft').click()
  await expect(here.getByText('Olga Owner: Yes')).toBeVisible()
  await expect(button(here, 'Edit')).toBeFocused()
  await expect(takeaways(here)).toHaveCount(0)
})

for (const width of [1280, 375]) {
  test(`the form stays first when its stage is deleted, at ${width}px`, async ({
    page,
    browser,
  }) => {
    const company = `First Forms ${width}`
    const address = await openCandidate(page, company, 'Interview')
    const mate = await addReviewer(page, company, address, () =>
      addTeammate(page, browser, 'Mia Mate'),
    )
    await submit(mate, 'Interview', 'No', 'Rather not')
    await page.setViewportSize({ width, height: 700 })
    await open(page, address)
    const mine = stage(page, 'Interview (deleted stage)')
    await takeaways(page).pressSequentially('Mine')
    await expect(page.getByText('Draft saved')).toBeVisible()
    // At the very top, so that anything that goes away above it pushes it out.
    await takeaways(page).evaluate((field) => field.scrollIntoView())
    await deleteStage(company, 'Interview', 'Offer')
    await comeBack(page)
    await expect(mine.getByText(gone)).toBeVisible()
    await expect(stages(page)).toHaveText([
      'Interview (deleted stage)',
      'Offer',
    ])
    await expect(takeaways(mine)).toHaveValue('Mine')
    await expect(takeaways(mine)).toBeFocused()
    await expect(takeaways(mine)).toBeInViewport({ ratio: 0.99 })
    await expect(takeaways(stage(page, 'Offer'))).toHaveValue('')
    await expect(mine.getByText('1 × No')).toBeVisible()
    const text = (await mine.getByText(gone).boundingBox())!
    const review = (await mine.getByText('Rather not').boundingBox())!
    expect(review.y).toBeGreaterThan(text.y)
  })
}

test('a draft that nobody touched stays when its stage is deleted', async ({
  page,
}) => {
  const address = await openCandidate(page, 'Untouched Drafts')
  await takeaways(page).fill('Yesterday')
  await expect(page.getByText('Draft saved')).toBeVisible()
  await moveTo(page, 'Offer')
  await open(page, address)
  await deleteStage('Untouched Drafts', 'Screening', 'Offer')
  // The answer to a save has the reviews only, not the stages.
  await takeaways(stage(page, 'Offer')).fill('Today')
  const lost = stage(page, 'Screening (deleted stage)')
  await expect(lost.getByText(gone)).toBeVisible()
  await expect(takeaways(lost)).toHaveValue('Yesterday')
  await expect(takeaways(stage(page, 'Offer'))).toBeFocused()
  await expect(stages(page)).toHaveText(['Offer', 'Screening (deleted stage)'])
  // Nothing is left to copy.
  await takeaways(lost).fill('')
  await expect(lost).toHaveCount(0)
})

test('skipping at a deleted stage does not speak of a text', async ({
  page,
  browser,
}) => {
  const address = await openCandidate(page, 'Skipped Stages', 'Interview')
  const mate = await addReviewer(page, 'Skipped Stages', address, () =>
    addTeammate(page, browser, 'Mia Mate'),
  )
  await submit(mate, 'Interview', 'No', 'Rather not')
  await open(page, address)
  await deleteStage('Skipped Stages', 'Interview', 'Offer')
  await button(page, 'Skip and show reviews').click()
  await expect(
    page.getByText('This stage does not exist any more.', { exact: true }),
  ).toBeVisible()
  await expect(page.getByText('Rather not')).toBeVisible()
  await expect(stages(page)).toHaveText(['Offer', 'Interview (deleted stage)'])
  await expect(page.getByText('Copy your text')).toHaveCount(0)
  await expect(
    page.getByRole('group', { name: 'Reviews', exact: true }),
  ).toBeFocused()
})

/** Puts "Add interview" under the pointer right after the first click, as when
 * the section gets shorter. */
const swapAfterClick = (page: Page, { x, y }: { x: number; y: number }) =>
  button(page, 'Add interview').evaluate(
    (element, at) => {
      window.addEventListener(
        'click',
        () => {
          const { width, height } = element.getBoundingClientRect()
          Object.assign(element.style, {
            position: 'fixed',
            left: `${at.x - width / 2}px`,
            top: `${at.y - height / 2}px`,
          })
          for (
            let box: Element | null = element;
            box && box !== document.body;
            box = box.parentElement
          )
            if (box instanceof HTMLElement) box.style.zIndex = '40'
        },
        { once: true },
      )
    },
    { x, y },
  )

test('the rest of a double click presses nothing else', async ({
  page,
  browser,
}) => {
  const address = await openCandidate(page, 'Twice Reviewed')
  const mate = await addReviewer(page, 'Twice Reviewed', address, () =>
    addTeammate(page, browser, 'Mia Mate'),
  )
  await submit(mate, 'Screening', 'Yes')
  const dialog = page.getByRole('dialog')
  for (const [name, done] of [
    ['Skip and show reviews', 'Reviews shown'],
    ['Submit review', 'Review submitted'],
  ] as const) {
    // One that only the settings of the computer make a double click, and a
    // quick one that the browser does not count.
    for (const counted of [true, false]) {
      await queryDatabase(
        'open',
        `with mine as (
           delete from review using organization, "user"
           where organization.id = organization_id and organization.name = $1
             and "user".id = author_id and "user".name = 'Olga Owner'
         )
         delete from review_skip using organization
         where organization.id = organization_id and organization.name = $1`,
        ['Twice Reviewed'],
      )
      await open(page, address)
      if (name === 'Submit review') await verdict(page, 'No').check()
      await button(page, name).scrollIntoViewIfNeeded()
      const box = (await button(page, name).boundingBox())!
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      await swapAfterClick(page, at)
      await page.mouse.click(at.x, at.y)
      await page.waitForTimeout(counted ? 700 : 150)
      const clickCount = counted ? 2 : 1
      await page.mouse.down({ clickCount })
      await page.mouse.up({ clickCount })
      await expect(page.getByText(done)).toBeVisible()
      await page.waitForTimeout(600)
      await expect(dialog).toHaveCount(0)
      await page.mouse.click(at.x, at.y)
      await expect(dialog).toBeVisible()
    }
  }
})

test('submitting without a connection says so once', async ({ page }) => {
  const address = await openCandidate(page, 'One Message')
  await open(page, address)
  const here = stage(page, 'Screening')
  const reconnect = await cutLine(page)
  await verdict(here, 'Yes').check()
  const status = here.getByRole('status')
  await expect(status).toHaveText('Draft not saved. Check your connection.')
  const { height } = (await status.boundingBox())!
  await button(here, 'Submit review').click()
  await expect(here.getByRole('alert')).toHaveText(
    'HirePug could not be reached. Check your connection and try again.',
  )
  await expect(status).toHaveText('')
  expect((await status.boundingBox())!.height).toBe(height)
  // The draft tries again by itself, and says nothing either.
  await page.waitForTimeout(1500)
  await expect(status).toHaveText('')
  await reconnect()
  await takeaways(here).fill('Good')
  await expect(here.getByRole('alert')).toHaveCount(0)
  await expect(status).toHaveText('Draft saved')
})

test('the focus ring after a skip has room', async ({ page, browser }) => {
  const address = await openCandidate(page, 'Roomy Rings')
  const mate = await addReviewer(page, 'Roomy Rings', address, () =>
    addTeammate(page, browser, 'Mia Mate'),
  )
  await submit(mate, 'Screening', 'Yes', 'Fine')
  await page.setViewportSize({ width: 375, height: 700 })
  await page.reload()
  await expect(button(page, 'Skip and show reviews')).toBeEnabled()
  await button(page, 'Skip and show reviews').press('Enter')
  const list = page
    .locator('[tabindex="-1"]')
    .filter({ hasText: '1 × Yes' })
    .last()
  await expect(list).toBeFocused()
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 700 })
    const {
      offset,
      left,
      right,
      page: wide,
    } = await list.evaluate((box) => {
      const { outlineOffset, outlineWidth } = getComputedStyle(box)
      const { left: start, right: end } = box.getBoundingClientRect()
      const ring = parseFloat(outlineOffset) + parseFloat(outlineWidth)
      return {
        offset: parseFloat(outlineOffset),
        left: start - ring,
        right: end + ring,
        page: document.documentElement.scrollWidth,
      }
    })
    expect(offset).toBeGreaterThanOrEqual(6)
    expect(left).toBeGreaterThanOrEqual(0)
    expect(right).toBeLessThanOrEqual(width)
    expect(wide).toBeLessThanOrEqual(width)
  }
})

/** Every text that the line under a form has from now on, one after the other. */
async function watchLine(here: Locator) {
  // Of the whole part: the line can be replaced by a new one.
  const texts = await here.evaluateHandle((part) => {
    const read = () => part.querySelector('[role=status]')?.textContent
    const seen = [read()]
    new MutationObserver(() => {
      if (seen.at(-1) !== read()) seen.push(read())
    }).observe(part, { childList: true, characterData: true, subtree: true })
    return seen
  })
  return () => texts.jsonValue()
}

/** What the page sends to save a review has the text of its takeaways in it. */
const sends = (request: Request, text: string) =>
  request.method() === 'POST' && request.postData()?.includes(text) === true

const deleteQuestion = (page: Page) =>
  page.getByRole('alertdialog', { name: 'Delete this draft?' })

/** Deletes a draft in the tab that is given. */
async function deleteDraft(page: Page, at: string) {
  await button(stage(page, at), 'Cancel').click()
  await button(deleteQuestion(page), 'Delete draft').click()
  // Until then, nothing else on the page has a role.
  await expect(deleteQuestion(page)).toHaveCount(0)
}

/** The same page in a second tab. */
async function openOther(page: Page) {
  const other = await page.context().newPage()
  await open(other, page.url())
  return other
}

/** A saved draft at Screening, where the candidate is no more, on a fresh page. */
async function openEarlierDraft(page: Page, company: string) {
  const address = await openCandidate(page, company)
  const here = stage(page, 'Screening')
  await verdict(here, 'Yes').check()
  await takeaways(here).fill('Half')
  await expect(here.getByRole('status')).toHaveText('Draft saved')
  await moveTo(page, 'Offer')
  await open(page, address)
  return { address, here }
}

test('an error stays until another tab turns out to have submitted', async ({
  page,
}) => {
  const address = await openCandidate(page, 'Old Errors')
  await open(page, address)
  const here = stage(page, 'Screening')
  const reconnect = await cutLine(page)
  await verdict(here, 'Yes').check()
  await takeaways(here).fill('From here')
  await expect(here.getByRole('status')).toHaveText(/^Draft not saved\./)
  await button(here, 'Submit review').click()
  const error = here.getByRole('alert')
  await expect(error).toHaveText(/^HirePug could not be reached\./)
  // The draft tries once more by itself.
  await page.waitForEvent('requestfailed', (sent) => sends(sent, 'From here'))
  await reconnect()

  await loadOther(page, 'Old Errors')
  await expect(error).toHaveText(/^HirePug could not be reached\./)

  const other = await openOther(page)
  await submit(other, 'Screening', 'No', 'From there')
  await comeBack(page)
  await expect(here.getByRole('status')).toHaveText(elsewhere)
  await expect(error).toHaveCount(0)
  await expect(takeaways(here)).toHaveValue('From here')
})

test('"not deleted" goes once another tab has deleted the draft', async ({
  page,
}) => {
  const { here } = await openEarlierDraft(page, 'Late Endings')
  const reconnect = await cutLine(page)
  await takeaways(here).fill('Half a thought')
  await expect(here.getByRole('status')).toHaveText(/^Draft not saved\./)
  // The draft tries once more by itself after the deletion has failed.
  const retried = page.waitForEvent('requestfailed', (sent) =>
    sends(sent, 'Half a thought'),
  )
  await deleteDraft(page, 'Screening')
  const error = here.getByRole('alert')
  await expect(error).toHaveText(/^Your draft was not deleted\./)
  await retried
  await expect(error).toHaveText(/^Your draft was not deleted\./)

  const other = await openOther(page)
  await deleteDraft(other, 'Screening')
  await expect(stage(other, 'Screening')).toHaveCount(0)
  await reconnect()
  await comeBack(page)
  await expect(error).toHaveCount(0)
  await expect(here.getByRole('status')).toHaveText(/^Draft not saved\./)
  await expect(takeaways(here)).toHaveValue('Half a thought')
})

test('the question about a draft closes when another tab submits it', async ({
  page,
}) => {
  const { address, here } = await openEarlierDraft(page, 'Late Questions')
  const reconnect = await cutLine(page)
  await takeaways(here).fill('Half a thought')
  await expect(here.getByRole('status')).toHaveText(/^Draft not saved\./)
  await button(here, 'Cancel').click()
  await expect(deleteQuestion(page)).toBeVisible()
  const other = await page.context().newPage()
  await open(other, address)
  await button(stage(other, 'Screening'), 'Submit review').click()
  await expect(other.getByText('Review submitted')).toBeVisible()
  await reconnect()
  await comeBack(page)
  await expect(deleteQuestion(page)).toHaveCount(0)
  await expect(here.getByRole('status')).toHaveText(elsewhere)
  await expect(takeaways(here)).toHaveValue('Half a thought')
  await expect(button(here, 'Cancel')).toBeFocused()
  expect(await reviewsOf('Late Questions')).toEqual([
    { takeaways: 'Half', status: 'submitted' },
  ])
})

test('the focus goes to Edit when the question goes with its form', async ({
  page,
}) => {
  const { here } = await openEarlierDraft(page, 'Closed Questions')
  const other = await openOther(page)
  await button(here, 'Cancel').click()
  await expect(deleteQuestion(page)).toBeVisible()
  await button(stage(other, 'Screening'), 'Submit review').click()
  await expect(other.getByText('Review submitted')).toBeVisible()
  await comeBack(page)
  await expect(here.getByText('Olga Owner: Yes')).toBeVisible()
  await expect(deleteQuestion(page)).toHaveCount(0)
  await expect(button(here, 'Edit')).toBeFocused()
})

test('the focus stays near a draft that another tab deletes', async ({
  page,
  browser,
}) => {
  const company = 'Vanished Drafts'
  const { address, here } = await openEarlierDraft(page, company)
  const other = await openOther(page)
  const section = page.getByRole('group', { name: 'Reviews', exact: true })
  /** Saves the draft again, and opens both tabs afresh. */
  const again = async () => {
    await queryDatabase(
      'open',
      `insert into review
         (organization_id, author_id, application_id, stage_id, stage_name, takeaways)
       select organization.id, member.user_id, application.id, stage.id, stage.name, 'Half'
       from organization
       join member on member.organization_id = organization.id and member.role = 'owner'
       join application on application.organization_id = organization.id
       join stage on stage.job_id = application.job_id and stage.name = 'Screening'
       where organization.name = $1`,
      [company],
    )
    for (const tab of [page, other]) await open(tab, address)
  }

  await takeaways(here).focus()
  await deleteDraft(other, 'Screening')
  await expect(stage(other, 'Screening')).toHaveCount(0)
  await comeBack(page)
  await expect(here).toHaveCount(0)
  await expect(section).toBeFocused()

  // While its question is open.
  await again()
  await button(here, 'Cancel').click()
  await expect(deleteQuestion(page)).toBeVisible()
  await deleteDraft(other, 'Screening')
  await expect(stage(other, 'Screening')).toHaveCount(0)
  await comeBack(page)
  await expect(here).toHaveCount(0)
  await expect(section).toBeFocused()

  // Someone who is somewhere else by then.
  await again()
  await openTab(page, 'Notes')
  const note = page.getByLabel('Add a note')
  await note.focus()
  await deleteDraft(other, 'Screening')
  await expect(stage(other, 'Screening')).toHaveCount(0)
  await comeBack(page)
  await expect(here).toHaveCount(0)
  await expect(note).toBeFocused()

  // The stage stays when it has a review of someone else.
  await again()
  const mate = await addReviewer(page, company, address, () =>
    addTeammate(page, browser, 'Mia Mate'),
  )
  await moveTo(page, 'Screening')
  await open(mate, address)
  await submit(mate, 'Screening', 'Yes')
  await moveTo(page, 'Offer')
  for (const tab of [page, other]) await open(tab, address)
  await takeaways(here).focus()
  await deleteDraft(other, 'Screening')
  await expect(button(stage(other, 'Screening'), 'Add review')).toBeVisible()
  await comeBack(page)
  await expect(takeaways(here)).toHaveCount(0)
  await expect(button(here, 'Add review')).toBeFocused()
})

/** Drafts at two earlier stages. The one at Screening is deleted in another tab,
 * which this page does not know. It can load nothing until `reconnect`. `failed`
 * waits until it gives up. */
async function openStaleDrafts(page: Page, company: string) {
  const address = await openCandidate(page, company)
  for (const [at, next] of [
    ['Screening', 'Interview'],
    ['Interview', 'Offer'],
  ] as const) {
    await verdict(stage(page, at), 'Yes').check()
    await takeaways(stage(page, at)).fill(`About ${at}`)
    await expect(stage(page, at).getByRole('status')).toHaveText('Draft saved')
    await moveTo(page, next)
  }
  await open(page, address)
  const other = await openOther(page)
  await deleteDraft(other, 'Screening')
  await expect(stage(other, 'Screening')).toHaveCount(0)
  let failures = 0
  const isReload = (request: Request) =>
    request.method() === 'GET' &&
    request.url().includes(new URL(address).pathname.split('/').at(-1)!)
  await page.route('**/_serverFn/**', (route) => {
    if (!isReload(route.request())) return route.fallback()
    failures++
    return route.abort()
  })
  return {
    other,
    here: stage(page, 'Interview'),
    stale: stage(page, 'Screening'),
    // It tries four times, over seven seconds.
    failed: () =>
      expect
        .poll(() => failures, { timeout: 15_000 })
        .toBeGreaterThanOrEqual(4),
    reconnect: () => page.unroute('**/_serverFn/**'),
  }
}

test('a deleted draft stays away when the page cannot load again', async ({
  page,
}) => {
  const { here, stale, failed, reconnect } = await openStaleDrafts(
    page,
    'Stale Deletions',
  )
  await deleteDraft(page, 'Interview')
  await expect(here).toHaveCount(0)
  await expect(
    page.getByRole('group', { name: 'Reviews', exact: true }),
  ).toBeFocused()
  await failed()
  await expect(here).toHaveCount(0)
  await expect(takeaways(stale)).toHaveValue('About Screening')
  await reconnect()
  await comeBack(page)
  await expect(stages(page)).toHaveText(['Offer'])
})

test('a draft of a deleted stage stays away when the page cannot load again', async ({
  page,
}) => {
  const { here, stale, failed } = await openStaleDrafts(page, 'Stale Stages')
  await deleteStage('Stale Stages', 'Interview', 'Offer')
  await deleteDraft(page, 'Interview')
  await failed()
  await expect(here).toHaveCount(0)
  await expect(takeaways(stale)).toHaveValue('About Screening')
})

test('a submitted review shows when the page cannot load again', async ({
  page,
}) => {
  const { here, stale, failed } = await openStaleDrafts(page, 'Stale Reviews')
  await button(here, 'Submit review').click()
  await expect(button(here, 'Edit')).toBeFocused()
  await failed()
  await expect(here.getByText('Olga Owner: Yes')).toBeVisible()
  await expect(here.getByText('About Interview')).toBeVisible()
  await expect(button(here, 'Edit')).toBeVisible()
  await expect(takeaways(here)).toHaveCount(0)
  await expect(takeaways(stale)).toHaveValue('About Screening')
})

test('a text that is not saved never says so when the page cannot load', async ({
  page,
}) => {
  const { other, here, stale, failed } = await openStaleDrafts(
    page,
    'Stale Lines',
  )
  await takeaways(stage(other, 'Interview')).fill('From there')
  await button(stage(other, 'Interview'), 'Submit review').click()
  await expect(other.getByText('Review submitted')).toBeVisible()
  const line = await watchLine(here)
  await takeaways(here).fill('From here')
  await expect(here.getByRole('status')).toHaveText(elsewhere)
  await failed()
  await expect(here.getByRole('status')).toHaveText(elsewhere)
  expect(await line()).toEqual(['Draft saved', 'Saving draft…', elsewhere])
  await expect(takeaways(here)).toHaveValue('From here')
  await expect(takeaways(stale)).toHaveValue('About Screening')
})

for (const width of [1280, 375]) {
  test(`says that a draft is being deleted, at ${width}px`, async ({
    page,
  }) => {
    const { address, here } = await openEarlierDraft(page, `Slow Ends ${width}`)
    await page.setViewportSize({ width, height: 700 })
    const status = here.getByRole('status')
    /** How far below the top of the form its buttons are. */
    const place = async () => {
      const top = (await here.boundingBox())!.y
      return (await button(here, 'Submit review').boundingBox())!.y - top
    }
    const before = await place()

    // Without a connection, the line goes back to what it said.
    const reconnect = await cutLine(page)
    const line = await watchLine(here)
    await deleteDraft(page, 'Screening')
    await expect(here.getByRole('alert')).toHaveText(
      /^Your draft was not deleted\./,
    )
    await expect(status).toHaveText('Draft saved')
    expect(await line()).toEqual([
      'Draft saved',
      'Deleting draft…',
      'Draft saved',
    ])
    await expect(takeaways(here)).toHaveValue('Half')
    await reconnect()
    await open(page, address)

    // While a save is on its way.
    const saving = await holdSending(page)
    const sent = page.waitForRequest((request) => sends(request, 'thought'))
    await takeaways(here).fill('Half a thought')
    const save = await sent
    await deleteDraft(page, 'Screening')
    await expect(status).toHaveText('Deleting draft…')
    expect(await place()).toBeCloseTo(before, 1)
    const then = await watchLine(here)
    const deleting = await holdSending(page)
    const asked = page.waitForRequest((request) => sends(request, 'takeaways'))
    saving.release()
    await save.response()
    await asked
    await expect(status).toHaveText('Deleting draft…')
    expect(await then()).toEqual(['Deleting draft…'])
    deleting.release()
    await expect(here).toHaveCount(0)
    expect(await reviewsOf(`Slow Ends ${width}`)).toEqual([])
  })
}

test('says that an emptied draft is being deleted', async ({ page }) => {
  const address = await openCandidate(page, 'Emptied Ends')
  const here = stage(page, 'Screening')
  await takeaways(here).fill('Half')
  await expect(here.getByRole('status')).toHaveText('Draft saved')
  await moveTo(page, 'Offer')
  await open(page, address)
  const deleting = await holdSending(page)
  await takeaways(here).fill('')
  await button(here, 'Cancel').click()
  await expect(here.getByRole('status')).toHaveText('Deleting draft…')
  deleting.release()
  await expect(here).toHaveCount(0)
})

/** Lets the server do what the next deletion asks, but holds back its answer. */
async function holdAnswer(page: Page) {
  const done = Promise.withResolvers<void>()
  const held = Promise.withResolvers<void>()
  let isNext = true
  await page.route('**/_serverFn/**', async (route) => {
    if (!isNext || !sends(route.request(), 'takeaways')) return route.fallback()
    isNext = false
    const response = await route.fetch()
    done.resolve()
    await held.promise
    await route.fulfill({ response })
  })
  return { done: done.promise, release: () => held.resolve() }
}

/** All that a part of the page says from now on, also for a moment: a floating
 * message goes when the clock is moved. */
async function watchText(part: Locator) {
  const texts = await part.evaluateHandle((element) => {
    const seen = [element.textContent]
    new MutationObserver(() => seen.push(element.textContent)).observe(
      element,
      { childList: true, characterData: true, subtree: true },
    )
    return seen
  })
  return async () => (await texts.jsonValue()).join('\n')
}

/** Submits the draft at Screening as it is. */
async function submitDraft(page: Page) {
  await button(stage(page, 'Screening'), 'Submit review').click()
  await expect(page.getByText('Review submitted')).toBeVisible()
}

for (const [when, company] of [
  ['before', 'Early Answers'],
  ['after', 'Late Answers'],
] as const) {
  test(`a late deletion leaves a new form alone, ${when} another tab submits`, async ({
    page,
  }) => {
    const { here } = await openEarlierDraft(page, company)
    const other = await openOther(page)
    const deletion = page.waitForRequest((sent) => sends(sent, 'takeaways'))
    let release: () => void
    if (when === 'before') {
      const answer = await holdAnswer(page)
      release = answer.release
      await deleteDraft(page, 'Screening')
      await answer.done
      expect(await reviewsOf(company)).toEqual([])
    } else {
      release = (await holdSending(page)).release
      await deleteDraft(page, 'Screening')
    }
    await submitDraft(other)
    await comeBack(page)
    await expect(here.getByText('Olga Owner: Yes')).toBeVisible()
    await button(here, 'Edit').click()
    await takeaways(here).fill('Half a thought')
    const line = await watchLine(here)
    const texts = await watchText(page.locator('body'))

    release()
    await (await (await deletion).response())?.finished()
    await loadOther(page, company)
    await expect(takeaways(here)).toHaveValue('Half a thought')
    await expect(takeaways(here)).toBeFocused()
    // Never a draft again, not even for a moment.
    expect(await line()).toEqual([undefined])
    expect(await texts()).not.toContain('not deleted')
    await button(here, 'Save changes').click()
    await expect(page.getByText('Review saved')).toBeVisible()
    await expect(button(here, 'Edit')).toBeFocused()
    expect(await reviewsOf(company)).toEqual([
      { takeaways: 'Half a thought', status: 'submitted' },
    ])
  })
}

test('a late deletion does not bring back a review from before a change', async ({
  page,
}) => {
  const { here } = await openEarlierDraft(page, 'Older Answers')
  const other = await openOther(page)
  await submitDraft(other)
  const deletion = page.waitForRequest((sent) => sends(sent, 'takeaways'))
  const answer = await holdAnswer(page)
  await deleteDraft(page, 'Screening')
  await answer.done
  await comeBack(page)
  await button(here, 'Edit').click()
  await takeaways(here).fill('Changed')
  await button(here, 'Save changes').click()
  await expect(here.getByText('Changed')).toBeVisible()
  await expect(page.getByText('Review saved')).toBeVisible()

  const texts = await watchText(here)
  answer.release()
  await (await (await deletion).response())?.finished()
  await loadOther(page, 'Older Answers')
  // Loading again would repair it, so also not for a moment.
  expect(await texts()).not.toContain('Half')
  await expect(here.getByText('Changed')).toBeVisible()
})

test('a deletion that fails says nothing once another tab has submitted', async ({
  page,
}) => {
  const { here } = await openEarlierDraft(page, 'Failed Endings')
  const other = await openOther(page)
  const reconnect = await cutLine(page)
  await takeaways(here).fill('Half a thought')
  await expect(here.getByRole('status')).toHaveText(/^Draft not saved\./)
  await reconnect()
  const deleting = await holdSending(page)
  await deleteDraft(page, 'Screening')
  await submitDraft(other)
  await comeBack(page)
  await expect(here.getByText('Save changes')).toBeVisible()
  await expect(takeaways(here)).toBeDisabled()

  const texts = await watchText(page.locator('body'))
  deleting.fail()
  await expect(here.getByRole('status')).toHaveText(elsewhere)
  await expect(takeaways(here)).toBeEnabled()
  await expect(takeaways(here)).toHaveValue('Half a thought')
  await expect(button(here, 'Cancel')).toBeFocused()
  await loadOther(page, 'Failed Endings')
  expect(await texts()).not.toContain('not deleted')
  await expect(here.getByRole('status')).toHaveText(elsewhere)
})

test('a deletion that fails says nothing once its form has closed', async ({
  page,
}) => {
  const { here } = await openEarlierDraft(page, 'Failed Closings')
  const other = await openOther(page)
  const deleting = await holdSending(page)
  const failed = page.waitForEvent('requestfailed', (sent) =>
    sends(sent, 'takeaways'),
  )
  await deleteDraft(page, 'Screening')
  await submitDraft(other)
  await comeBack(page)
  await expect(button(here, 'Edit')).toBeFocused()

  const texts = await watchText(page.locator('body'))
  deleting.fail()
  await failed
  await loadOther(page, 'Failed Closings')
  expect(await texts()).not.toContain('not deleted')
  await expect(here.getByText('Olga Owner: Yes')).toBeVisible()
  await expect(button(here, 'Edit')).toBeVisible()
})
