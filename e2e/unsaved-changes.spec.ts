import type { Locator, Page } from '@playwright/test'
import {
  comeBack,
  createBoard,
  createCompany,
  createDraft,
  expect,
  openTab,
  signIn,
  signUpWithCompany,
  test,
  withoutSample,
} from './fixtures.ts'

const question = 'You have unsaved changes. Leave without saving?'
const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const note = (page: Page) => page.getByLabel('Add a note')
const title = (page: Page) => page.getByLabel('Job title')

/** Opens a page once React is ready. */
const open = (page: Page, path: string) =>
  page.goto(path, { waitUntil: 'networkidle' })

/** The pages that ask, each with something to change and to save. */
const places = [
  {
    place: 'a note',
    prepare: async (page: Page) => {
      await createBoard(page, 'Baker', { Applied: ['Ann One'] })
      await page.getByRole('link', { name: 'Ann One' }).click()
      await expect(page.getByRole('heading', { name: 'Ann One' })).toBeVisible()
    },
    field: note,
    save: async (page: Page) => {
      await button(page, 'Add note').click()
      await expect(note(page)).toHaveValue('')
      await expect(page.getByText('Good questions')).toBeVisible()
    },
  },
  {
    place: 'a job',
    prepare: (page: Page) => createDraft(page, 'Baker', 'Bread'),
    field: title,
    save: async (page: Page) => {
      await button(page, 'Save changes').click()
      await expect(page.getByText('Changes saved')).toBeVisible()
    },
  },
  {
    place: 'a new job',
    prepare: (page: Page) => open(page, '/dashboard/jobs/new'),
    field: title,
    save: async (page: Page) => {
      await button(page, 'Save draft').click()
      await expect(
        page.getByRole('heading', { name: 'Good questions' }),
      ).toBeVisible()
    },
  },
]

const unreachable =
  'HirePug could not be reached. Check your connection and try again.'
const switcher = (page: Page) =>
  page.getByRole('button', { name: /Switch organization/ })
async function switchTo(page: Page, company: string) {
  await switcher(page).click()
  await page.getByRole('menuitem', { name: company }).click()
  await expect(switcher(page)).toContainText(company)
}

const ways = [
  {
    way: 'signing out',
    endpoint: '**/api/auth/sign-out',
    menu: (page: Page) => page.getByRole('button', { name: /account menu$/ }),
    item: () => 'Sign out',
    failure: `You are not signed out yet. ${unreachable}`,
    prepare: async () => {},
    arrived: async (page: Page) => {
      await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
      await expect(page).toHaveURL('/sign-in')
    },
    comeBack: async (page: Page, email: string) => {
      await signIn(page, email)
      await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
    },
  },
  {
    way: 'switching company',
    endpoint: '**/api/auth/organization/set-active',
    menu: switcher,
    item: (place: string) => `Second with ${place}`,
    failure: unreachable,
    prepare: async (page: Page, place: string) => {
      await page.goto('/create-organization')
      await expect(button(page, 'Continue')).toBeEnabled()
      await page.getByLabel('Company name').fill(`Second with ${place}`)
      await expect(page.getByText(/is available\./)).toBeVisible()
      await withoutSample(page, `Second with ${place}`)
      await button(page, 'Continue').click()
      await expect(switcher(page)).toContainText(`Second with ${place}`)
      await switchTo(page, `switching company with ${place}`)
    },
    arrived: async (page: Page, place: string) => {
      await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
      await expect(page).toHaveURL('/dashboard')
      await expect(switcher(page)).toContainText(`Second with ${place}`)
    },
    comeBack: (page: Page, _: string, place: string) =>
      switchTo(page, `switching company with ${place}`),
  },
]

for (const { way, endpoint, menu, item, failure, ...at } of ways) {
  for (const { place, field, save, ...on } of places) {
    test(`${way} asks first about ${place} that is not saved`, async ({
      page,
    }) => {
      test.slow()
      const email = await signUpWithCompany(
        page,
        'Olga Owner',
        `${way} with ${place}`,
      )
      await at.prepare(page, place)
      await on.prepare(page)
      const address = page.url()
      let text = 'Good questions'
      const change = async () => {
        if (place === 'a note') await openTab(page, 'Notes')
        await field(page).fill(text)
      }
      const leave = async () => {
        await menu(page).click()
        await page.getByRole('menuitem', { name: item(place) }).click()
      }

      const asked: string[] = []
      let answer = false
      page.on('dialog', (dialog) => {
        asked.push(
          dialog.type() === 'confirm' ? dialog.message() : dialog.type(),
        )
        return answer ? dialog.accept() : dialog.dismiss()
      })
      const expectQuestions = async (...questions: string[]) => {
        await expect.poll(() => asked).toEqual(questions)
        asked.length = 0
      }
      const expectStillThere = async () => {
        expect(page.url()).toBe(address)
        await expect(field(page)).toHaveValue(text)
      }
      let requests = 0
      await page.route(endpoint, (route) => {
        requests++
        return route.continue()
      })

      await change()
      await leave()
      await expectQuestions(question)
      await expect(menu(page)).toBeFocused()
      await expectStillThere()
      expect(requests).toBe(0)
      // Still signed in, in the same company.
      await save(page)
      await leave()
      await at.arrived(page, place)
      await expectQuestions()

      await at.comeBack(page, email, place)
      await open(page, address)
      text = 'Better questions'
      await change()
      answer = true
      await page.route(endpoint, (route) => route.abort(), { times: 1 })
      await leave()
      await expect(page.locator('[data-sonner-toast]')).toHaveText([failure])
      await expectQuestions(question)
      await expectStillThere()
      answer = false
      await page.evaluate(() => window.location.reload())
      await expectQuestions('beforeunload')
      await expectStillThere()
      requests = 0
      await leave()
      await expectQuestions(question)
      await expectStillThere()
      expect(requests).toBe(0)

      answer = true
      await leave()
      await at.arrived(page, place)
      await expectQuestions(question)
      expect(requests).toBe(1)
    })
  }
}

/** The entry of a page in the menu of Settings. */
const settings = (page: Page, name: string) =>
  page
    .getByRole('navigation', { name: 'Settings', exact: true })
    .getByRole('link', { name, exact: true })

/** Answers what the browser asks, with "Cancel" until `leave`. */
function watchQuestions(page: Page) {
  const asked: string[] = []
  const answer = { leave: false }
  page.on('dialog', (dialog) => {
    asked.push(dialog.type() === 'confirm' ? dialog.message() : dialog.type())
    return answer.leave ? dialog.accept() : dialog.dismiss()
  })
  const expectAsked = async (...questions: string[]) => {
    await expect.poll(() => asked).toEqual(questions)
    asked.length = 0
  }
  return { asked, answer, expectAsked }
}

/** Something to type in Settings. */
type Part = {
  what: string
  /** The entry in the menu of Settings. */
  menu: string
  /** What shows the field, if it is not there from the start. */
  start?: (page: Page) => Promise<void>
  field: (page: Page) => Locator
  typed: string
}
const box = (label: string) => (page: Page) =>
  page.getByLabel(label, { exact: true })
const press = (name: string) => (page: Page) => button(page, name).click()
const openLink = (name: string) => (page: Page) =>
  page.getByRole('main').getByRole('link', { name, exact: true }).click()

const settingsParts: Part[] = [
  {
    what: 'the company name',
    menu: 'Organization',
    field: box('Company name'),
    typed: 'Typed by me',
  },
  {
    what: 'the intro of the careers page',
    menu: 'Careers page',
    // Its label is around it, and so holds what is typed.
    field: (page) => page.getByRole('textbox', { name: 'Intro text' }),
    typed: 'Typed by me',
  },
  {
    what: 'the email at the job board',
    menu: 'Careers page',
    field: box('Email of your account at the job board'),
    typed: 'boards@example.com',
  },
  {
    what: 'the text beside the box for consent',
    menu: 'Privacy',
    field: box('Text next to the box'),
    typed: 'Typed by me',
  },
  {
    what: 'an email template',
    menu: 'Email templates',
    start: openLink('Interview invitation'),
    field: box('Subject'),
    typed: 'Typed by me',
  },
  {
    what: 'a new email template',
    menu: 'Email templates',
    start: openLink('Add template'),
    field: box('Message'),
    typed: 'Typed by me',
  },
  {
    what: 'the email of a teammate',
    menu: 'Team',
    field: box('Email'),
    typed: 'tom@example.com',
  },
  {
    what: 'a new webhook',
    menu: 'Webhooks',
    start: press('Add webhook'),
    field: box('Address'),
    typed: 'https://example.com/hook',
  },
  {
    what: 'the name of a new department',
    menu: 'Departments',
    start: press('Add department'),
    field: box('Name of the new department'),
    typed: 'Typed by me',
  },
  {
    what: 'a new name of a rejection reason',
    menu: 'Rejection reasons',
    start: press('Rename Other'),
    field: box('New name for Other'),
    typed: 'Typed by me',
  },
  {
    what: 'a new name of a default stage',
    menu: 'Default stages',
    start: press('Rename Screening'),
    field: box('Stage name'),
    typed: 'Typed by me',
  },
]

for (const { what, menu, start, field, typed } of settingsParts) {
  test(`Settings asks before it drops ${what}`, async ({ page }) => {
    test.slow()
    // Less than the 48 letters that an address can have.
    const company = `Drops ${what}`.slice(0, 40).trim()
    await signUpWithCompany(page, 'Olga Owner', company)
    await createCompany(page, `${company} two`)
    await open(page, '/settings/audit')
    const openPart = async () => {
      await settings(page, menu).click()
      await start?.(page)
      await expect(field(page)).toBeVisible()
    }
    await openPart()
    const address = page.url()
    const saved = await field(page).inputValue()
    const { asked, answer, expectAsked } = watchQuestions(page)
    const menuItem = async (opener: RegExp, item: string) => {
      await page.getByRole('button', { name: opener }).click()
      await page.getByRole('menuitem', { name: item, exact: true }).click()
    }
    const leave = () => settings(page, 'Audit log').click()
    const arrived = () => expect(page).toHaveURL('/settings/audit')

    for (const [way, kind] of [
      [leave, question],
      [
        () =>
          page
            .getByRole('navigation', { name: 'Main' })
            .getByRole('link', { name: 'Candidates' })
            .click(),
        question,
      ],
      [() => page.evaluate(() => window.history.back()), question],
      [() => menuItem(/account menu$/, 'Sign out'), question],
      [() => menuItem(/Switch organization/, company), question],
      [() => page.evaluate(() => window.location.reload()), 'beforeunload'],
    ] as const) {
      await field(page).fill(typed)
      await way()
      await expectAsked(kind)
      await expect(page).toHaveURL(address)
      await expect(field(page)).toHaveValue(typed)
    }

    // Put back, with only a space more.
    await field(page).fill(`${saved} `)
    await leave()
    await arrived()
    await openPart()
    await field(page).fill(typed)
    answer.leave = true
    await leave()
    await arrived()
    await expectAsked(question)
    await openPart()
    await expect(field(page)).toHaveValue(saved)
    await page.reload()
    await expect(page).toHaveURL(address)
    expect(asked).toEqual([])
  })
}

const fill = (label: string, text: string) => (page: Page) =>
  page.getByLabel(label, { exact: true }).fill(text)
const addOne =
  (noun: string, text = 'Typed by me') =>
  async (page: Page) => {
    await button(page, `Add ${noun}`).click()
    await page.getByLabel(`Name of the new ${noun}`).fill(text)
  }
const choice = (name: RegExp) => (page: Page) =>
  page.getByRole('radio', { name }).check()

/** What else can be changed: where, how, and how it is put back. */
const otherChanges = [
  ['Organization', fill('Website', 'example.com'), fill('Website', '')],
  [
    'Careers page',
    fill('Brand colour', '#112233'),
    (page: Page) => button(page, 'Discard').click(),
  ],
  [
    'Careers page',
    fill('Privacy policy', 'example.com/privacy'),
    fill('Privacy policy', ''),
  ],
  [
    'Careers page',
    fill('LinkedIn', 'example.com/us'),
    (page: Page) => button(page, 'Discard').click(),
  ],
  [
    'Privacy',
    choice(/^Delete them automatically/),
    choice(/^Keep them until I delete them/),
  ],
  [
    'Privacy',
    (page: Page) => page.getByLabel('Applicants must tick it').check(),
    (page: Page) => page.getByLabel('Applicants must tick it').uncheck(),
  ],
  [
    'Email templates',
    async (page: Page) => {
      await openLink('Interview invitation')(page)
      await expect(button(page, 'Add files')).toBeEnabled()
      await page.locator('input[type=file]').setInputFiles({
        name: 'map.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-1.4'),
      })
    },
    (page: Page) => button(page, 'Discard').click(),
  ],
  [
    'Webhooks',
    async (page: Page) => {
      await button(page, 'Add webhook').click()
      await page.getByRole('checkbox').first().uncheck()
    },
    (page: Page) => page.getByRole('checkbox').first().check(),
  ],
  ...(
    [
      ['Locations', 'location'],
      ['Sources', 'source'],
      ['Tags', 'tag'],
      ['Scorecards', 'scorecard'],
      ['Event templates', 'event template'],
      ['Default stages', 'stage'],
    ] as const
  ).map(
    ([name, noun]) =>
      [
        name,
        addOne(noun),
        (page: Page) => button(page, 'Cancel').click(),
      ] as const,
  ),
] as const

test('Settings asks about everything else that can be changed', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Everything Else')
  await open(page, '/settings/audit')
  const { answer, expectAsked } = watchQuestions(page)
  for (const [menu, change, putBack] of otherChanges) {
    await settings(page, menu).click()
    await change(page)
    await settings(page, 'Audit log').click()
    await expectAsked(question)
    await expect(page).not.toHaveURL('/settings/audit')
    await putBack(page)
    await settings(page, 'Audit log').click()
    await expect(page).toHaveURL('/settings/audit')
    await expectAsked()

    await settings(page, menu).click()
    await change(page)
    answer.leave = true
    await settings(page, 'Audit log').click()
    await expect(page).toHaveURL('/settings/audit')
    await expectAsked(question)
    answer.leave = false
  }
})

/** Each form of Settings with a save of its own. */
const settingsSaves = [
  {
    menu: 'Organization',
    label: 'Company name',
    texts: ['First Save', 'Second Save', 'Third Save'],
    save: 'Save changes',
    lost: 'The company details were not saved.',
  },
  {
    menu: 'Careers page',
    label: 'Intro text',
    texts: ['First intro', 'Second intro', 'Third intro'],
    save: 'Save changes',
    lost: 'The careers page was not saved.',
  },
  {
    menu: 'Careers page',
    label: 'Email of your account at the job board',
    texts: ['one@example.com', 'two@example.com', 'three@example.com'],
    save: 'Save email',
    lost: 'The email of your account at the job board was not saved.',
  },
  {
    menu: 'Privacy',
    label: 'Text next to the box',
    texts: ['First text', 'Second text', 'Third text'],
    save: 'Save checkbox',
    lost: 'The checkbox was not saved.',
  },
  {
    menu: 'Team',
    label: 'Email',
    texts: ['one@example.com', 'two@example.com', 'three@example.com'],
    save: 'Send invitation',
    lost: 'The invitation was not sent.',
  },
  {
    menu: 'Tags',
    start: 'Add tag',
    label: 'Name of the new tag',
    texts: ['First tag', 'Second tag', 'Third tag'],
    save: 'Add tag',
    lost: 'Third tag was not saved.',
  },
  {
    menu: 'Default stages',
    start: 'Add stage',
    label: 'Name of the new stage',
    texts: ['First stage', 'Second stage', 'Third stage'],
    save: 'Add stage',
    lost: 'Third stage was not saved.',
  },
] as const

for (const { menu, label, texts, save, lost, ...on } of settingsSaves) {
  test(`"${save}" under ${menu} decides whether leaving asks`, async ({
    page,
  }) => {
    test.slow()
    await signUpWithCompany(
      page,
      'Olga Owner',
      `${save} under ${menu}`.slice(0, 40).trim(),
    )
    await open(page, '/settings/audit')
    const { asked, answer, expectAsked } = watchQuestions(page)
    const field = page.getByRole('textbox', { name: label, exact: true })
    const type = async (text: string) => {
      await settings(page, menu).click()
      if ('start' in on) await button(page, on.start).click()
      await field.fill(text)
    }
    const leave = () => settings(page, 'Audit log').click()
    const arrived = () => expect(page).toHaveURL('/settings/audit')
    /** Every save, by what was typed: nothing else has that in it. */
    const isSave = (text: string) => (data: string | null) =>
      data?.includes(text) ?? false
    /** Holds a save until the function it returns runs. */
    const hold = async (text: string, fails: boolean) => {
      const held = Promise.withResolvers<void>()
      const sent = Promise.withResolvers<void>()
      await page.route('**', async (route) => {
        if (!isSave(text)(route.request().postData())) return route.fallback()
        sent.resolve()
        await held.promise
        return fails ? route.abort() : route.continue()
      })
      return { sent: sent.promise, release: () => held.resolve() }
    }

    // One that works.
    await type(texts[0])
    await button(page, save).click()
    await expect(page.getByText('You have unsaved changes.')).toHaveCount(0)
    if ('start' in on || menu === 'Team') {
      await expect(page.getByText(texts[0]).first()).toBeVisible()
      if (menu === 'Team') await expect(field).toHaveValue('')
      else await expect(field).toHaveCount(0)
    } else await expect(page.getByText(/^Saved/).first()).toBeVisible()
    await leave()
    await arrived()
    expect(asked).toEqual([])

    // One that is still on its way.
    const slow = await hold(texts[1], false)
    await type(texts[1])
    await button(page, save).click()
    await slow.sent
    await page.evaluate(() => window.location.reload())
    await expectAsked('beforeunload')
    await leave()
    await arrived()
    expect(asked).toEqual([])
    await page.evaluate(() => window.location.reload())
    await expectAsked('beforeunload')
    slow.release()
    const mayReload = () =>
      page.evaluate(() =>
        window.dispatchEvent(new Event('beforeunload', { cancelable: true })),
      )
    await expect.poll(mayReload).toBe(true)
    await expect(
      page.locator('[data-sonner-toast][data-type=error]'),
    ).toHaveCount(0)
    await settings(page, menu).click()
    if ('start' in on || menu === 'Team')
      await expect(page.getByText(texts[1]).first()).toBeVisible()
    else await expect(field).toHaveValue(texts[1])

    // One that fails, with the page open and after it was left.
    await page.unrouteAll()
    await page.route('**', (route) =>
      isSave(texts[2])(route.request().postData())
        ? route.abort()
        : route.fallback(),
    )
    await type(texts[2])
    await button(page, save).click()
    await expect(page.getByText(unreachable).first()).toBeVisible()
    await leave()
    await expectAsked(question)
    await expect(field).toHaveValue(texts[2])
    await page.unrouteAll()
    const failing = await hold(texts[2], true)
    await button(page, save).click()
    await failing.sent
    await leave()
    await arrived()
    failing.release()
    await expect(
      page.locator('[data-sonner-toast]').filter({ hasText: lost }),
    ).toBeVisible()
    expect(asked).toEqual([])
    answer.leave = true
  })
}

test('the careers page asks once about its intro and its sections', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'One Question')
  await open(page, '/settings/audit')
  const { answer, expectAsked } = watchQuestions(page)
  await settings(page, 'Careers page').click()
  await page.getByLabel('Intro text').fill('Typed by me')
  await button(page, 'Add perk').click()
  const section = page.locator('#page-sections form').getByRole('textbox')
  await section.first().fill('Typed by me too')
  await settings(page, 'Audit log').click()
  await expectAsked(question)
  await expect(section.first()).toHaveValue('Typed by me too')
  answer.leave = true
  await settings(page, 'Audit log').click()
  await expect(page).toHaveURL('/settings/audit')
  await expectAsked(question)
})

test('what HirePug does itself in Settings asks nothing', async ({ page }) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Quiet Settings')
  await open(page, '/settings/templates')
  const { asked } = watchQuestions(page)
  const list = '/settings/templates'
  await openLink('Interview invitation')(page)
  await page.getByLabel('Subject').fill('Typed by me')
  // Its own link tells it on the page instead.
  await button(page, 'All templates').click()
  await expect(
    page.getByText('Save your changes or discard them first.'),
  ).toBeVisible()
  await button(page, 'Save template').click()
  await expect(page).toHaveURL(list)
  await openLink('Add template')(page)
  await page.getByLabel('Subject').fill('Typed by me')
  await button(page, 'Discard').click()
  await expect(page).toHaveURL(list)

  // Not saved anywhere, so they do not count.
  await settings(page, 'Organization').click()
  await button(page, 'Delete organization').click()
  const confirm = page.getByLabel('Type "Quiet Settings" to confirm')
  await confirm.fill('Quiet Settings')
  await settings(page, 'Team').click()
  await page.getByLabel('Role', { exact: true }).click()
  await page.getByRole('option', { name: 'Admin' }).click()
  await settings(page, 'Careers page').click()
  await page.getByLabel('Accent colour').last().fill('#112233')
  await settings(page, 'Organization').click()

  await page.getByLabel('Company name').fill('Typed by me')
  await button(page, 'Delete organization').click()
  await confirm.fill('Quiet Settings')
  await button(page, 'Delete for good').click()
  await expect(page).toHaveURL('/create-organization')
  expect(asked).toEqual([])
})

test('a company name that changes elsewhere is no change of this page', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Renamed Here')
  await open(page, '/settings/organization')
  const { asked } = watchQuestions(page)
  const name = page.getByLabel('Company name')
  const other = await page.context().newPage()
  await open(other, '/settings/organization')
  await other.getByLabel('Company name').fill('Renamed There')
  await button(other, 'Save changes').click()
  await expect(other.getByText('Saved', { exact: true })).toBeVisible()
  await page.getByLabel('Website').fill('example.com')
  await comeBack(page)
  await expect(name).toHaveValue('Renamed There')
  await expect(page.getByLabel('Website')).toHaveValue('example.com')
  await button(page, 'Discard').click()
  await settings(page, 'Team').click()
  await expect(page).toHaveURL('/settings/team')
  expect(asked).toEqual([])
})

test('a space more in a template is no change that keeps a newer text out', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Spaced Template')
  await open(page, '/settings/templates')
  await openLink('Interview invitation')(page)
  const subject = page.getByLabel('Subject')
  await subject.fill(`${await subject.inputValue()} `)
  const other = await page.context().newPage()
  await open(other, page.url())
  await other.getByLabel('Subject').fill('Written There')
  await button(other, 'Save template').click()
  await expect(other).toHaveURL('/settings/templates')
  await comeBack(page)
  await expect(subject).toHaveValue('Written There')
})
