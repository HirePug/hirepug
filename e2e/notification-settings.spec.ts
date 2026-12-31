import type { Page, Request } from '@playwright/test'
import {
  addTeammate,
  createBoard,
  expect,
  holdScripts,
  openTab,
  queryDatabase,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const path = '/dashboard/notifications'
const switches = [
  'New applications In app',
  'Answers from candidates In app',
  'Answers from candidates Email',
  'Mentions In app',
  'Mentions Email',
]
const toggle = (page: Page, name: string) =>
  page.getByRole('switch', { name, exact: true })
const choice = (page: Page) =>
  page.getByRole('combobox', { name: 'New applications Email', exact: true })
/** Without one that fades out. */
const toasts = (page: Page) =>
  page.locator('[data-sonner-toast][data-removed=false]')
const saved = (page: Page) => toasts(page).filter({ hasText: 'Changes saved' })
/** Not another change that the page may send. */
const isSave = (request: Request) =>
  /InApp|Emails/.test(request.postData() ?? '')

/** Turns something on or off, and waits until it is saved. */
async function change(page: Page, name: string) {
  await expect(saved(page)).toHaveCount(0, { timeout: 10_000 })
  await toggle(page, name).click()
  await expect(saved(page)).toBeVisible()
}

test('each control is saved at once, with the keyboard alone', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Keyed Settings')
  await page.goto(path)
  await expect(page).toHaveTitle('Notification settings · HirePug')
  await expect(
    page.getByRole('heading', { name: 'Notification settings', level: 1 }),
  ).toBeVisible()
  await expect(
    page.getByText(
      'These settings are only for you, and only for this organization. Emails about your interviews always come at once.',
    ),
  ).toBeVisible()
  await expect(page.getByRole('rowheader')).toHaveText([
    'New applicationsFor the jobs whose hiring team you are on, if you can see their candidates.',
    'Answers from candidatesFor the jobs you lead, and the candidates you wrote to.',
    'MentionsWhen a teammate mentions you in a note, by name or in a group.',
  ])
  await expect(page.getByRole('columnheader')).toHaveText([
    'Type',
    'In app',
    'Email',
  ])
  await expect(page.getByRole('switch')).toHaveCount(switches.length)
  for (const name of switches) await expect(toggle(page, name)).toBeChecked()
  await expect(choice(page)).toHaveText('At once')

  await toggle(page, switches[0]!).focus()
  await page.keyboard.press('Space')
  await expect(saved(page)).toBeVisible()
  await expect(toggle(page, switches[0]!)).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(choice(page)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('option', { name: 'At once' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  // The list moves the focus just after the key.
  await expect(page.getByRole('option', { name: 'Once a day' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(choice(page)).toHaveText('Once a day')
  await expect(choice(page)).toBeFocused()
  await expect(saved(page).first()).toBeVisible()
  for (const name of switches.slice(1)) {
    await expect(saved(page)).toHaveCount(0, { timeout: 10_000 })
    await page.keyboard.press('Tab')
    await expect(toggle(page, name)).toBeFocused()
    await page.keyboard.press('Space')
    await expect(saved(page)).toBeVisible()
    await expect(toggle(page, name)).toBeFocused()
  }
  await page.reload()
  for (const name of switches)
    await expect(toggle(page, name)).not.toBeChecked()
  await expect(choice(page)).toHaveText('Once a day')
})

test('a mention arrives only where it is wanted', async ({ page, browser }) => {
  test.slow()
  const company = 'Wanted Words'
  await signUpWithCompany(page, 'Olga Owner', company)
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const board = await createBoard(page, 'Baker', { Applied: ['Ann One'] })
  await shareJobs(company)
  await mia.goto(board)
  await mia.getByRole('link', { name: 'Ann One' }).click()
  await openTab(mia, 'Notes')
  const mention = async (words: string) => {
    await mia.getByLabel('Add a note').fill(`@Olga Owner ${words}`)
    await mia.getByRole('button', { name: 'Add note' }).click()
    await expect(
      mia.getByRole('tabpanel', { name: 'Notes' }).getByRole('listitem'),
    ).toContainText([words])
    await expect(mia.getByLabel('Add a note')).toHaveValue('')
  }
  const emailed = async () =>
    (
      await queryDatabase<{ body: string }>(
        'open',
        `select body from email_message
         join organization on organization.id = organization_id
         where organization.name = $1 and subject like 'Mia Mate mentioned you%'
         order by email_message.created_at`,
        [company],
      )
    ).map(({ body }) => body.replace('@Olga Owner ', ''))
  const expectShown = async (count: number) => {
    await page.goto('/dashboard/feed')
    await expect(
      page
        .getByRole('list', { name: 'Notifications' })
        .getByRole('listitem')
        .filter({ hasText: 'Mia Mate mentioned you' }),
    ).toHaveCount(count)
    await expect(page).toHaveTitle(`(${count}) Notifications · HirePug`)
    await expect(
      page
        .getByRole('navigation', { name: 'Main' })
        .getByRole('link', { name: `Notifications ${count} unread` }),
    ).toBeVisible()
    await page.goto(path)
  }

  await mention('before')
  await expectShown(1)
  await change(page, 'Mentions In app')
  await mention('by email')
  // The one from before stays, and still counts.
  await expectShown(1)
  expect(await emailed()).toEqual(['before', 'by email'])

  await change(page, 'Mentions In app')
  await change(page, 'Mentions Email')
  await mention('in the app')
  await expectShown(2)
  expect(await emailed()).toEqual(['before', 'by email'])
})

test('without a connection nothing changes, and it works again after that', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Unplugged Settings')
  await page.goto(path, { waitUntil: 'networkidle' })
  await page.context().setOffline(true)
  await toggle(page, 'Mentions Email').click()
  await expect(toasts(page)).toHaveText(/could not be reached/)
  await expect(toggle(page, 'Mentions Email')).toBeChecked()
  await choice(page).click()
  await page.getByRole('option', { name: 'Never' }).click()
  await expect(toasts(page)).toHaveCount(2)
  await expect(choice(page)).toHaveText('At once')
  // Pressed twice before the first answer.
  await toggle(page, 'Mentions In app').dblclick()
  await expect(toasts(page).first()).toHaveText(/could not be reached/)
  await expect(toggle(page, 'Mentions In app')).toBeChecked()

  await page.context().setOffline(false)
  await change(page, 'Mentions Email')
  await page.reload()
  await expect(toggle(page, 'Mentions Email')).not.toBeChecked()
  await expect(toggle(page, 'Mentions In app')).toBeChecked()
})

test('quick changes, and those of another tab, do not undo each other', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Quick Settings')
  await page.goto(path, { waitUntil: 'networkidle' })
  const other = await page.context().newPage()
  await other.goto(path, { waitUntil: 'networkidle' })

  // Each answer waits, so that all are pressed before the first one.
  const held = Promise.withResolvers<void>()
  let sent = 0
  await page.route('**/_serverFn/**', async (route) => {
    if (!isSave(route.request())) return route.fallback()
    sent++
    const response = await route.fetch()
    await held.promise
    await route.fulfill({ response })
  })
  await toggle(page, 'Mentions In app').click()
  await toggle(page, 'Answers from candidates Email').click()
  // Back to how it was.
  await toggle(page, 'New applications In app').click()
  await toggle(page, 'New applications In app').click()
  await expect(toggle(page, 'Mentions In app')).not.toBeChecked()
  await expect(toggle(page, 'New applications In app')).toBeChecked()
  // One after the other, so that the last choice is the last one saved.
  expect(sent).toBe(1)
  held.resolve()
  await expect.poll(() => sent).toBe(4)
  await expect(saved(page).first()).toBeVisible()

  // The other tab still shows what was there before.
  await expect(toggle(other, 'Mentions In app')).toBeChecked()
  await change(other, 'Mentions Email')
  for (const tab of [page, other]) {
    await tab.reload()
    for (const name of switches) {
      const isOn = ['New applications In app', 'Answers from candidates In app']
      await expect(toggle(tab, name)).toBeChecked({
        checked: isOn.includes(name),
      })
    }
  }
})

test('an answer from before a save does not bring the old choice back', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Late Settings')
  await page.goto(path, { waitUntil: 'networkidle' })
  // The settings are loaded again after the first save, before the second one.
  const read = Promise.withResolvers<void>()
  const held = Promise.withResolvers<void>()
  let saves = 0
  let found = false
  await page.route('**/_serverFn/**', async (route) => {
    if (isSave(route.request())) saves++
    if (saves !== 1 || found || route.request().method() === 'POST')
      return route.fallback()
    const response = await route.fetch()
    if (!(await response.text()).includes('mentionsInApp'))
      return route.fulfill({ response })
    found = true
    read.resolve()
    await held.promise
    // The page may have given up on it.
    await route.fulfill({ response }).catch(() => {})
  })
  await toggle(page, 'Mentions In app').click()
  await read.promise
  await toggle(page, 'Mentions Email').click()
  await expect(saved(page).first()).toBeVisible()
  held.resolve()
  await page.waitForLoadState('networkidle')
  await expect(toggle(page, 'Mentions In app')).not.toBeChecked()
  await expect(toggle(page, 'Mentions Email')).not.toBeChecked()
})

test('the controls wait for the scripts, and fit on a phone', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Narrow Settings')
  await page.setViewportSize({ width: 375, height: 1100 })
  const release = await holdScripts(page)
  await page.goto(path, { waitUntil: 'commit' })
  for (const name of switches) await expect(toggle(page, name)).toBeDisabled()
  await expect(choice(page)).toBeDisabled()
  await release()
  // The longest of the three.
  await choice(page).click()
  await page.getByRole('option', { name: 'Once a day' }).click()
  await expect(choice(page)).toHaveText('Once a day')

  expect(
    await page.evaluate(() =>
      [
        document.documentElement,
        document.querySelector('[data-slot=table-container]')!,
        document.querySelector('[data-slot=select-value]')!,
      ].map((box) => box.scrollWidth - box.clientWidth),
    ),
  ).toEqual([0, 0, 0])
  for (const one of [
    page.getByRole('columnheader', { name: 'In app' }),
    page.getByRole('columnheader', { name: 'Email' }),
    choice(page),
    ...switches.map((name) => toggle(page, name)),
  ])
    await expect(one).toBeInViewport({ ratio: 1 })
})
