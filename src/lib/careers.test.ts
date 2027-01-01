import { expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { noAddress } from '#/lib/address.ts'
import type { Address } from '#/lib/address.ts'
import {
  embedSearch,
  embedSnippet,
  groupJobs,
  jobPosting,
  ringOn,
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

it('ringOn keeps the brand colour only where it can be seen', () => {
  const [pale, navy, text] = ['#fed294', '#14213d', 'var(--foreground)']
  expect(ringOn('#ffffff', navy)).toBe(navy)
  expect(ringOn('#ffffff', pale)).toBe(text)
  expect(ringOn('#1e2329', pale)).toBe(pale)
  expect(ringOn('#1e2329', navy)).toBe(text)
  // Just above and just below 3:1.
  expect(ringOn('#ffffff', '#949494')).toBe('#949494')
  expect(ringOn('#ffffff', '#959595')).toBe(text)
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
  expect(jobPosting(job, company)).not.toHaveProperty('experienceRequirements')
  expect(
    jobPosting({ ...job, experienceLevel: 'mid' }, company),
  ).toHaveProperty('experienceRequirements', 'Mid level')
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

it('jobPosting has the address, and only the country of a remote job', () => {
  const place = (
    workplaceType: 'onsite' | 'hybrid' | 'remote',
    location: string,
    address?: Partial<Address>,
  ) => {
    const { jobLocationType, jobLocation, applicantLocationRequirements } =
      jobPosting(
        {
          ...newJob,
          id: '1',
          title: 'Engineer',
          publishedAt: new Date(0),
          closesAt: null,
          workplaceType,
          location,
          address: address && { ...noAddress, ...address },
        },
        { name: 'Acme', website: null, logoUrl: null },
      ) as Record<string, unknown>
    // As in the page, where nothing is left of what is undefined.
    return JSON.parse(
      JSON.stringify({
        jobLocationType,
        jobLocation,
        applicantLocationRequirements,
      }),
    ) as unknown
  }
  const at = (address: object) => ({
    jobLocation: {
      '@type': 'Place',
      address: { '@type': 'PostalAddress', ...address },
    },
  })
  const from = (type: string, name: string) => ({
    jobLocationType: 'TELECOMMUTE',
    applicantLocationRequirements: { '@type': type, name },
  })
  const full = {
    address: 'Main Street 1',
    postalCode: '10115',
    city: 'Berlin',
    region: 'BE',
    countryCode: 'DE',
  }
  for (const type of ['onsite', 'hybrid'] as const) {
    expect(place(type, 'Head office', full)).toEqual(
      at({
        streetAddress: 'Main Street 1',
        postalCode: '10115',
        addressLocality: 'Berlin',
        addressRegion: 'BE',
        addressCountry: 'DE',
      }),
    )
    expect(place(type, 'Bonn', { countryCode: 'DE' })).toEqual(
      at({ addressLocality: 'Bonn', addressCountry: 'DE' }),
    )
    expect(place(type, 'Bonn', {})).toEqual(at({ addressLocality: 'Bonn' }))
    expect(place(type, 'Bonn')).toEqual(at({ addressLocality: 'Bonn' }))
    expect(place(type, '')).toEqual({})
  }
  expect(place('remote', 'Head office', full)).toEqual(
    from('Country', 'Germany'),
  )
  expect(place('remote', 'Europe', { city: 'Berlin' })).toEqual(
    from('AdministrativeArea', 'Europe'),
  )
  expect(place('remote', '')).toEqual({ jobLocationType: 'TELECOMMUTE' })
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

it('embedSnippet names the options as the widget reads them', () => {
  const options = {
    accent: '#2C715F',
    'link-color': '#AABBCC',
    'group-by': 'department',
    layout: 'compact',
  } as const
  expect(
    embedSnippet('https://x.com/embed.js', { org: 'acme', ...options }),
  ).toBe(
    '<script src="https://x.com/embed.js" data-org="acme" data-accent="#2C715F" data-link-color="#AABBCC" data-group-by="department" data-layout="compact" async></script>',
  )
  expect(embedSearch.parse(options)).toEqual(options)
})

it('embedSearch ignores options that it does not know', () => {
  expect(embedSearch.parse({ accent: '#abc' })).toEqual({ accent: '#abc' })
  for (const accent of ['red;x', '#12', '2c715f', 123456, '', null])
    expect(embedSearch.parse({ accent, 'link-color': accent })).toEqual({})
  expect(embedSearch.parse({ 'group-by': 'salary', layout: 'wide' })).toEqual(
    {},
  )
})

it('groupJobs keeps the order of the names and of the jobs', () => {
  const job = (title: string, department: string, location = '') => ({
    title,
    department,
    location,
  })
  const jobs = [
    job('Porter', ''),
    job('Cook', 'Kitchen', 'Berlin'),
    job('Host', 'Other'),
    job('Waiter', 'Service'),
    job('Baker', 'Kitchen'),
  ]
  const titles = (...args: Parameters<typeof groupJobs<(typeof jobs)[0]>>) =>
    groupJobs(...args).map(({ name, jobs: group }) => [
      name,
      ...group.map(({ title }) => title),
    ])
  const names = ['Other', 'Service', 'Empty', 'Kitchen']
  expect(titles(jobs, names, 'department')).toEqual([
    ['Service', 'Waiter'],
    ['Kitchen', 'Cook', 'Baker'],
    ['Other', 'Porter', 'Host'],
  ])
  expect(titles(jobs, ['Berlin'], 'location')).toEqual([
    ['Berlin', 'Cook'],
    ['Other', 'Porter', 'Host', 'Waiter', 'Baker'],
  ])
  // One that moved after the names were read.
  expect(titles(jobs, ['Service'], 'department')).toEqual([
    ['Service', 'Waiter'],
    ['Other', 'Porter', 'Cook', 'Host', 'Baker'],
  ])
  const all = [['', 'Porter', 'Cook', 'Host', 'Waiter', 'Baker']]
  expect(titles(jobs, names, undefined)).toEqual(all)
  expect(titles(jobs, [], 'department')).toEqual(all)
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
