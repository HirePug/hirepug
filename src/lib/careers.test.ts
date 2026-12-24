import { expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import {
  embedSnippet,
  jobPosting,
  shareLinks,
  summarize,
  textOn,
} from './careers.ts'

it('textOn picks the readable text colour', () => {
  expect(textOn('#2f170e')).toBe('#ffffff')
  expect(textOn('#fed294')).toBe('#000000')
  expect(textOn('#0000ff')).toBe('#ffffff')
  expect(textOn('#00ff00')).toBe('#000000')
})

it('summarize returns plain text of a limited length', () => {
  expect(summarize('<h2>You &amp; us</h2><p>a &lt; b</p>')).toBe(
    'You & us a < b',
  )
  expect(summarize(`<p>${'word '.repeat(100)}</p>`).length).toBeLessThan(161)
})

it('jobPosting describes the location and salary', () => {
  const company = { name: 'Acme', website: null, logoUrl: null }
  const job = {
    ...newJob,
    id: '1',
    title: 'Engineer',
    location: 'Berlin',
    publishedAt: new Date(0),
    closesAt: null,
  }
  expect(jobPosting(job, company)).toMatchObject({
    datePosted: '1970-01-01T00:00:00.000Z',
    jobLocation: { address: { addressLocality: 'Berlin' } },
  })
  expect(jobPosting(job, company)).not.toHaveProperty('baseSalary')
  expect(jobPosting(job, company)).not.toHaveProperty('validThrough')
  const closesAt = new Date('2027-01-31T18:29Z')
  expect(jobPosting({ ...job, closesAt }, company)).toHaveProperty(
    'validThrough',
    '2027-01-31T18:29:00.000Z',
  )

  const remote = jobPosting(
    { ...job, workplaceType: 'remote', salaryMin: 10, salaryPeriod: 'hour' },
    company,
  )
  expect(remote).toMatchObject({
    jobLocationType: 'TELECOMMUTE',
    applicantLocationRequirements: { name: 'Berlin' },
    baseSalary: { value: { minValue: 10, unitText: 'HOUR' } },
  })
  expect(remote).not.toHaveProperty('jobLocation')
})

it('embedSnippet lists only the chosen options, escaped', () => {
  const url = 'https://x.com/embed.js?v=1'
  expect(embedSnippet(url, { org: 'acme' })).toBe(
    '<script src="https://x.com/embed.js?v=1" data-org="acme" async></script>',
  )
  expect(
    embedSnippet(url, { org: 'acme', department: 'R&D "X"', theme: 'dark' }),
  ).toBe(
    '<script src="https://x.com/embed.js?v=1" data-org="acme" data-department="R&amp;D &quot;X&quot;" data-theme="dark" async></script>',
  )
})

it('shareLinks passes any title and address on unchanged', () => {
  const title = `R&D "Chef" #1 100% C++ d'été 🍳`
  const url = 'https://x.test/jobs/acme/chef?a=1&b=2'
  const links = shareLinks(title, url)
  const x = new URL(links.x)
  expect(x.host).toBe('x.com')
  expect(x.hash).toBe('')
  expect(Object.fromEntries(x.searchParams)).toEqual({
    text: `We're hiring: ${title}`,
    url,
  })
  const linkedin = new URL(links.linkedin)
  expect(linkedin.host).toBe('www.linkedin.com')
  expect(Object.fromEntries(linkedin.searchParams)).toEqual({ url })
})
