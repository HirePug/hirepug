import type { Page } from '@playwright/test'
import {
  createBoard,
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
