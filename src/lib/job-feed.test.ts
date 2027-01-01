import { expect, it } from 'vitest'
import { newJob } from '#/components/job-form.tsx'
import { jobFeed } from './job-feed.ts'

// e2e/job-feed.spec.ts reads the feed with a real XML parser.

const company = { name: 'Acme', url: 'https://x.com/jobs/acme', email: null }
const job = {
  ...newJob,
  id: '1',
  title: 'Cook',
  url: 'https://x.com/jobs/acme/cook',
  publishedAt: new Date(0),
  location: 'Head office',
  address: {
    address: 'Main Street 1',
    postalCode: '10115',
    city: 'Berlin',
    region: 'BE',
    countryCode: 'DE',
  },
}
const feed = (change: Partial<Parameters<typeof jobFeed>[1][number]> = {}) =>
  jobFeed(company, [{ ...job, ...change }])

it('says where a job is, without its street', () => {
  expect(feed()).toContain(
    '<city>Berlin</city>\n<state>BE</state>\n<country>DE</country>\n<postalcode>10115</postalcode>\n<salary />\n<jobtype>fulltime</jobtype>\n<remotetype />\n<experience />',
  )
  expect(feed()).not.toContain('Main Street')
  expect(feed({ workplaceType: 'remote' })).toContain(
    '<city>Remote</city>\n<state />\n<country>DE</country>\n<postalcode />',
  )
  expect(feed({ workplaceType: 'hybrid' })).toContain(
    '<remotetype>Hybrid remote</remotetype>',
  )
  // The name of the location stands in for its city.
  expect(feed({ address: { ...job.address, city: '' } })).toContain(
    '<city>Head office</city>',
  )
  const nowhere = { location: '', address: null }
  expect(feed(nowhere)).toContain(
    '<city />\n<state />\n<country />\n<postalcode />',
  )
  expect(feed({ ...nowhere, workplaceType: 'remote' })).toContain(
    '<city>Remote</city>\n<state />\n<country />\n<postalcode />',
  )
})

it('drops what XML does not allow, before it looks for the end of CDATA', () => {
  const text = 'a]]\u0001>b\ud800c\uffff & <d> \u{1f415}\t\n'
  const xml = feed({ title: text, description: text })
  expect(xml).toContain(
    '<title>a]]&gt;bc &amp; &lt;d&gt; \u{1f415}\t\n</title>',
  )
  expect(xml).toContain(
    '<description><![CDATA[a]]]]><![CDATA[>bc & <d> \u{1f415}\t\n]]></description>',
  )
})

it('has an email only when the company gave one', () => {
  const withEmail = (email: string | null) =>
    jobFeed({ ...company, email }, [job, job])
  expect(withEmail('a&b@example.com').split('\n')).toEqual(
    withEmail(null)
      .split('\n')
      .flatMap((line) =>
        line === '<company>Acme</company>'
          ? [line, '<email>a&amp;b@example.com</email>']
          : line,
      ),
  )
  expect(withEmail(null)).not.toContain('email')
  expect(withEmail('')).not.toContain('email')
})
