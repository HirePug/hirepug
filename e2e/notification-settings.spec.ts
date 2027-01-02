import AxeBuilder from '@axe-core/playwright'
import type { Page, Request, Route } from '@playwright/test'
import {
  addTeammate,
  createBoard,
  expect,
  holdScripts,
  openTab,
  queryDatabase,
  shareJobs,
  signIn,
  signUpWithCompany,
  test,
  withoutSample,
} from './fixtures.ts'

const path = '/dashboard/notifications'
const switches = [
  'New applications In app',
  'Answers from candidates In app',
  'Answers from candidates Email',
  'Mentions In app',
  'Mentions Email',
  'Accepted or declined interviews In app',
  'Accepted or declined interviews Email',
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

/** Whether a reload would ask, found out in the way the menu does. */
const isUnsaved = (page: Page) =>
  page.evaluate(
    () =>
      !window.dispatchEvent(new Event('beforeunload', { cancelable: true })),
  )

/** Holds back each save, until the function that it returns lets the next one
 * go on or fail. */
async function holdSaves(page: Page) {
  const held: Route[] = []
  await page.route('**/_serverFn/**', (route) =>
    isSave(route.request()) ? void held.push(route) : route.fallback(),
  )
  return async (how: 'continue' | 'abort' = 'continue') => {
    await expect.poll(() => held.length).toBe(1)
    await held.shift()![how]()
  }
}

/** Notes each question, and stays on the page unless `leave` is true. */
function answerQuestions(page: Page) {
  const asked: string[] = []
  const answer = { leave: false }
  page.on('dialog', (dialog) => {
    asked.push(dialog.type() === 'confirm' ? dialog.message() : dialog.type())
    return answer.leave ? dialog.accept() : dialog.dismiss()
  })
  const expectQuestions = async (...questions: string[]) => {
    await expect.poll(() => asked).toEqual(questions)
    asked.length = 0
  }
  return { answer, expectQuestions }
}
const reload = (page: Page) => page.evaluate(() => window.location.reload())
async function signOut(page: Page) {
  await page.getByRole('button', { name: /account menu$/ }).click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
}

/** Opens another page of HirePug without a new load, so the saves go on. */
async function openJobs(page: Page) {
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Jobs' })
    .click()
  await expect(
    page.getByRole('heading', { name: 'Jobs', exact: true }),
  ).toBeVisible()
}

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
      'These settings are only for you, and only for this organization. Invitations and changes to interviews you take part in always come by email, at once.',
    ),
  ).toBeVisible()
  await expect(page.getByRole('rowheader')).toHaveText([
    'New applicationsFor the jobs whose hiring team you are on, if you can see their candidates.',
    'Answers from candidatesFor the jobs you lead, and the candidates you wrote to.',
    'MentionsWhen a teammate mentions you in a note, by name or in a group.',
    'Accepted or declined interviewsWhen a candidate answers the invitation to an interview you added.',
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
  let failures = 0
  page.on('requestfailed', (request) => {
    if (request.method() === 'POST') failures++
  })
  await toggle(page, 'Mentions In app').dblclick()
  // The second one is only sent after the first. Or it would be saved below.
  await expect.poll(() => failures).toBe(2)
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
  // Back to how it was, as fast as two presses can follow each other.
  await toggle(page, 'New applications In app').evaluate(
    async (element: HTMLElement) => {
      element.click()
      await Promise.resolve()
      element.click()
    },
  )
  await expect(toggle(page, 'Mentions In app')).not.toBeChecked()
  await expect(toggle(page, 'New applications In app')).toBeChecked()
  // One after the other, so that the last choice is the last one saved.
  expect(sent).toBe(1)
  held.resolve()
  await expect.poll(() => sent).toBe(4)
  await expect(saved(page).first()).toBeVisible()
  // Or the reload below asks.
  await expect.poll(() => isUnsaved(page)).toBe(false)

  // The other tab still shows what was there before.
  await expect(toggle(other, 'Mentions In app')).toBeChecked()
  await change(other, 'Mentions Email')
  for (const tab of [page, other]) {
    await tab.reload()
    for (const name of switches) {
      const isOn = [
        'New applications In app',
        'Answers from candidates In app',
        ...switches.slice(-2),
      ]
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

const [first, second] = ['Mentions In app', 'Mentions Email'] as const

test('a reload asks while a change is not saved yet, and not after that', async ({
  page,
}) => {
  test.slow()
  const email = await signUpWithCompany(page, 'Olga Owner', 'Asking Settings')
  await page.goto(path, { waitUntil: 'networkidle' })
  const next = await holdSaves(page)
  const { expectQuestions } = answerQuestions(page)
  const expectBoth = async (checked: boolean) => {
    for (const name of [first, second])
      await expect(toggle(page, name)).toBeChecked({ checked })
  }

  await toggle(page, first).click()
  await toggle(page, second).click()
  await expectBoth(false)
  await reload(page)
  await expectQuestions('beforeunload')
  await next()
  await expect(saved(page)).toHaveCount(1)
  // The second one is still on its way.
  await reload(page)
  await expectQuestions('beforeunload')
  await expectBoth(false)
  await next()
  await expect(saved(page)).toHaveCount(2)
  await page.reload({ waitUntil: 'networkidle' })
  await expectBoth(false)
  await signOut(page)
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await expectQuestions()

  await signIn(page, email)
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
  for (const leave of [
    () => page.reload({ waitUntil: 'networkidle' }),
    () => signOut(page),
  ]) {
    await page.goto(path, { waitUntil: 'networkidle' })
    await toggle(page, first).click()
    await expect(toggle(page, first)).toBeChecked()
    await next('abort')
    await expect(toasts(page)).toHaveText(/could not be reached/)
    await expect(toggle(page, first)).not.toBeChecked()
    await leave()
  }
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await expectQuestions()
})

test('a reload asks on another page too while a change is not saved yet', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Distant Settings')
  await page.goto(path, { waitUntil: 'networkidle' })
  const next = await holdSaves(page)
  const { expectQuestions } = answerQuestions(page)

  await toggle(page, first).click()
  await toggle(page, second).click()
  await openJobs(page)
  await expectQuestions()
  await reload(page)
  await expectQuestions('beforeunload')
  await next()
  await expect(saved(page)).toBeVisible()
  // The second one is still on its way.
  await reload(page)
  await expectQuestions('beforeunload')
  await next()
  await expect.poll(() => isUnsaved(page)).toBe(false)
  await page.reload({ waitUntil: 'networkidle' })
  await page.goto(path, { waitUntil: 'networkidle' })
  for (const name of [first, second])
    await expect(toggle(page, name)).not.toBeChecked()

  await toggle(page, first).click()
  await openJobs(page)
  await expect.poll(() => isUnsaved(page)).toBe(true)
  await next('abort')
  await expect(toasts(page)).toHaveText(/could not be reached/)
  await page.reload({ waitUntil: 'networkidle' })
  await page.goto(path)
  await expect(toggle(page, first)).not.toBeChecked()
  await expectQuestions()
})

for (const { way, company, leave, arrived } of [
  {
    way: 'signing out',
    company: 'Parting Settings',
    leave: signOut,
    arrived: (page: Page) =>
      expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible(),
  },
  {
    way: 'switching company',
    company: 'Swapped Settings',
    leave: async (page: Page) => {
      await page.getByRole('button', { name: /Switch organization/ }).click()
      await page.getByRole('menuitem', { name: 'Before Swapped' }).click()
    },
    arrived: async (page: Page) => {
      await expect(page).toHaveURL('/dashboard')
      await expect(
        page.getByRole('button', { name: /Switch organization/ }),
      ).toContainText('Before Swapped')
    },
  },
]) {
  test(`${way} asks once while a change is not saved yet`, async ({ page }) => {
    test.slow()
    if (way === 'signing out') {
      await signUpWithCompany(page, 'Olga Owner', company)
    } else {
      await signUpWithCompany(page, 'Olga Owner', 'Before Swapped')
      await page.goto('/create-organization')
      const create = page.getByRole('button', { name: 'Continue', exact: true })
      await expect(create).toBeEnabled()
      await page.getByLabel('Company name').fill(company)
      await expect(page.getByText(/is available\./)).toBeVisible()
      await withoutSample(page, company)
      await create.click()
      await expect(
        page.getByRole('button', { name: /Switch organization/ }),
      ).toContainText(company)
    }
    await page.goto(path, { waitUntil: 'networkidle' })
    const next = await holdSaves(page)
    const { answer, expectQuestions } = answerQuestions(page)
    const question = 'You have unsaved changes. Leave without saving?'

    await toggle(page, first).click()
    await toggle(page, second).click()
    await leave(page)
    await expectQuestions(question)
    await next()
    await next()
    await expect(saved(page)).toHaveCount(2)
    await expect(page).toHaveURL(path)
    await page.reload({ waitUntil: 'networkidle' })
    for (const name of [first, second])
      await expect(toggle(page, name)).not.toBeChecked()

    await toggle(page, first).click()
    await toggle(page, second).click()
    await openJobs(page)
    await leave(page)
    await expectQuestions(question)
    await expect(page).toHaveURL('/dashboard/jobs')
    // Once, also when the page has something unsaved of its own.
    await page.getByRole('button', { name: /account menu$/ }).click()
    await page.getByRole('menuitem', { name: 'My profile' }).click()
    const signature = page.getByLabel('Signature', { exact: true })
    await signature.fill('Olga')
    await leave(page)
    await expectQuestions(question)
    await signature.fill('')
    await next()
    await next()
    await expect.poll(() => isUnsaved(page)).toBe(false)
    await page.goto(path, { waitUntil: 'networkidle' })
    for (const name of [first, second])
      await expect(toggle(page, name)).toBeChecked()

    await toggle(page, first).click()
    await toggle(page, second).click()
    answer.leave = true
    await leave(page)
    await arrived(page)
    await expectQuestions(question)
  })
}

test('the saves go on elsewhere in HirePug, and coming back shows them at once', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Wandering Settings')
  await page.goto(path, { waitUntil: 'networkidle' })
  const next = await holdSaves(page)
  const { expectQuestions } = answerQuestions(page)
  const comeBack = async () => {
    await page.goBack()
    await expect(toggle(page, first)).toBeVisible()
  }
  const checked = () =>
    Promise.all([first, second].map((name) => toggle(page, name).isChecked()))

  await toggle(page, first).click()
  await toggle(page, second).click()
  await openJobs(page)
  await expectQuestions()
  await comeBack()
  expect(await checked()).toEqual([false, false])
  await reload(page)
  await expectQuestions('beforeunload')
  // The first one is saved, and the second one fails.
  await next()
  await expect(saved(page)).toHaveCount(1)
  expect(await checked()).toEqual([false, false])
  await next('abort')
  await expect(toasts(page).getByText(/could not be reached/)).toBeVisible()
  await expect(toggle(page, second)).toBeChecked()
  await expect(toggle(page, first)).not.toBeChecked()

  await toggle(page, first).click()
  await toggle(page, second).click()
  await openJobs(page)
  await next()
  await next()
  // Not the notes, which can be those of before.
  await expect.poll(() => isUnsaved(page)).toBe(false)
  await page.goto(path)
  await expect(toggle(page, first)).toBeChecked()
  await expect(toggle(page, second)).not.toBeChecked()
  await expectQuestions()
})

test('an old answer that comes after they left does not show on the way back', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Stale Settings')
  await page.clock.install()
  await page.goto(path, { waitUntil: 'networkidle' })
  const next = await holdSaves(page)
  const reads: (() => Promise<void>)[] = []
  await page.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'POST') return route.fallback()
    const response = await route.fetch()
    if (!(await response.text()).includes('mentionsInApp'))
      return route.fulfill({ response })
    // The page may have given up on it.
    reads.push(() => route.fulfill({ response }).catch(() => {}))
  })

  await toggle(page, first).click()
  await openJobs(page)
  // Coming back asks for the settings, before the save. Not within a second.
  await page.clock.fastForward(2000)
  await page.goBack()
  await expect.poll(() => reads.length).toBe(1)
  await openJobs(page)
  await next()
  await expect(saved(page)).toBeVisible()
  await reads[0]!()
  await page.goBack()
  // What is asked for now does not arrive.
  await expect.poll(() => reads.length).toBe(2)
  await expect(toggle(page, first)).not.toBeChecked()
})

test('Tab works right after a choice in a select, and after Escape', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Tabbing Settings')
  await page.goto(path, { waitUntil: 'networkidle' })
  for (const close of ['Enter', 'Escape']) {
    for (const [key, name] of [
      ['Tab', 'Answers from candidates In app'],
      ['Shift+Tab', 'New applications In app'],
    ] as const) {
      await choice(page).focus()
      await page.keyboard.press('Enter')
      const options = page.getByRole('option')
      await expect(options.and(page.locator(':focus'))).toHaveCount(1)
      await page.keyboard.press('Home')
      await expect(options.first()).toBeFocused()
      await page.keyboard.press('ArrowDown')
      await expect(options.nth(1)).toBeFocused()
      await page.keyboard.press(close)
      // As fast as someone who knows the way.
      await page.waitForTimeout(50)
      await page.keyboard.press(key)
      await expect(toggle(page, name)).toBeFocused()
    }
  }
})

test('the controls wait for the scripts, and fit on a phone', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Narrow Settings')
  // At once, so that no colour is measured while it changes.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 375, height: 1300 })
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
  const controls = [choice(page), ...switches.map((name) => toggle(page, name))]
  for (const one of controls) await expect(one).toBeInViewport({ ratio: 1 })
  // Each has its column beside it: on its own line, and right before it.
  const places = await page.getByRole('cell').evaluateAll((cells) =>
    cells.map((cell) => {
      const name = cell.querySelector('[aria-hidden]')!
      const text = name.getBoundingClientRect()
      const control = cell
        .querySelector('[role=switch], [role=combobox]')!
        .getBoundingClientRect()
      return {
        name: name.textContent,
        gap: Math.round(control.left - text.right),
        isBeside:
          text.top >= control.top - 5 && text.bottom <= control.bottom + 5,
      }
    }),
  )
  expect(places).toEqual(
    Array.from({ length: 4 }, () => ['In app', 'Email'])
      .flat()
      .map((name) => ({ name, gap: 8, isBeside: true })),
  )
  const widths = await page
    .getByRole('rowheader')
    .evaluateAll((types) =>
      types.map((type) => type.lastElementChild!.getBoundingClientRect().width),
    )
  expect(widths).toHaveLength(4)
  expect(Math.min(...widths)).toBeGreaterThanOrEqual(250)
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([])

  // The words beside a switch turn it too.
  await page
    .getByRole('row', { name: /^Mentions/ })
    .getByText('In app', { exact: true })
    .click()
  await expect(toggle(page, 'Mentions In app')).not.toBeChecked()

  await page.setViewportSize({ width: 1280, height: 720 })
  for (const name of ['In app', 'Email']) {
    await expect(
      page.getByRole('columnheader', { name, exact: true }),
    ).toBeInViewport({ ratio: 1 })
    // Only there.
    await expect(
      page
        .getByRole('table')
        .getByText(name, { exact: true })
        .filter({ visible: true }),
    ).toHaveCount(1)
  }
  for (const one of controls) await expect(one).toBeVisible()
})

test.describe('with billing on', () => {
  test.use({ baseURL: 'http://localhost:3105' })

  const button = (page: Page, name: string) =>
    page.getByRole('button', { name, exact: true })
  const choosePlans = (page: Page) =>
    page.getByRole('button', { name: /^Choose / })

  async function expectPlansOn(page: Page, count: number) {
    await expect(choosePlans(page)).toHaveCount(count)
    for (const one of await choosePlans(page).all())
      await expect(one).toBeEnabled({ timeout: 1000 })
  }

  /** Changes a setting, and opens Billing without a new load. */
  async function openBillingWhileSaving(page: Page) {
    await toggle(page, first).click()
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Settings', exact: true })
      .click()
    await page.getByRole('link', { name: 'Billing', exact: true }).click()
    await expect(button(page, 'Yearly: 2 months free')).toBeVisible()
  }

  test('the buttons on Billing work again after staying on the page', async ({
    page,
  }) => {
    test.slow()
    await signUpWithCompany(page, 'Olga Owner', 'Staying Payer')
    await page.goto(path, { waitUntil: 'networkidle' })
    const next = await holdSaves(page)
    const { expectQuestions } = answerQuestions(page)
    let loads = 0
    page.on('load', () => loads++)

    await openBillingWhileSaving(page)
    await button(page, 'Yearly: 2 months free').click()
    // The save still runs the second time, so the browser asks again.
    for (let press = 0; press < 2; press++) {
      await button(page, 'Choose Growth').click()
      await expectQuestions('beforeunload')
      await expectPlansOn(page, 4)
      await expect(page.getByRole('listitem', { name: 'Growth' })).toBeFocused()
    }
    await expect(button(page, 'Yearly: 2 months free')).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(loads).toBe(0)

    await next()
    await expect(saved(page)).toBeVisible()
    await expect.poll(() => isUnsaved(page)).toBe(false)
    await button(page, 'Choose Growth').click()
    await expect(page.getByText('Growth, paid yearly')).toBeVisible()
    await expectQuestions()

    await page.goto(path, { waitUntil: 'networkidle' })
    loads = 0
    await openBillingWhileSaving(page)
    const manage = button(page, 'Manage subscription')
    await manage.click()
    await expectQuestions('beforeunload')
    await expect(manage).toBeEnabled({ timeout: 1000 })
    await expect(manage).toBeFocused()
    await expectPlansOn(page, 3)
    await expect(button(page, 'Your plan')).toBeDisabled()
    expect(loads).toBe(0)
    await next()
  })

  test('the buttons work again after staying on a page that waits for a late payment, and stay off without a question', async ({
    page,
  }) => {
    test.slow()
    await signUpWithCompany(page, 'Olga Owner', 'Staying Waiter')
    // Back from the checkout without paying.
    await page.goto('/settings/billing?checkout=done')
    await page.goto('/dashboard')
    await page.goBack({ waitUntil: 'networkidle' })
    const late = page.getByText(/^Your payment has not arrived yet\./)
    await expect(late).toBeVisible()
    const next = await holdSaves(page)
    const { expectQuestions } = answerQuestions(page)
    let checkouts = 0
    await page.route('**/api/billing/fake-checkout*', async (route) => {
      checkouts++
      // Longer than the buttons need to come back after a question.
      await new Promise((resolve) => setTimeout(resolve, 1500))
      // The browser stays on the page. Until then, Playwright cannot look at it.
      await route.fulfill({ status: 204 })
    })
    let loads = 0
    page.on('load', () => loads++)

    await page.getByRole('button', { name: /account menu$/ }).click()
    await page.getByRole('menuitem', { name: 'Notification settings' }).click()
    await toggle(page, first).click()
    await page.goBack()
    const proceed = async () => {
      await button(page, 'Choose Growth').click()
      await button(page, 'Continue to checkout').click()
    }
    await proceed()
    await expectQuestions('beforeunload')
    await expectPlansOn(page, 4)
    await expect(page.getByRole('listitem', { name: 'Growth' })).toBeFocused()
    await expect(late).toBeVisible()
    expect(loads).toBe(0)
    expect(checkouts).toBe(0)

    await next()
    await expect.poll(() => isUnsaved(page)).toBe(false)
    const answer = page.waitForResponse('**/api/billing/fake-checkout*')
    await proceed()
    await answer
    expect(checkouts).toBe(1)
    await expect(choosePlans(page)).toHaveCount(4)
    for (const one of await choosePlans(page).all())
      await expect(one).toBeDisabled()
    await expectQuestions()
  })
})
