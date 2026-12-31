import { expect, test } from 'vitest'
import { jobFacts } from '#/lib/job-facts.ts'

test('lists department, place and hours in one line', () => {
  expect(
    jobFacts({
      department: 'Design',
      location: 'Lisbon',
      workplaceType: 'onsite',
      employmentType: 'internship',
    }),
  ).toBe('Design, Lisbon, on-site, internship')
})

test('does not say remote twice', () => {
  expect(
    jobFacts({
      department: 'Support',
      location: 'Remote, Europe',
      workplaceType: 'remote',
      employmentType: 'part_time',
    }),
  ).toBe('Support, Remote, Europe, part-time')
})

test('leaves out what the heading above says', () => {
  const job = {
    department: 'Support',
    location: 'Remote, Europe',
    workplaceType: 'remote',
    employmentType: 'part_time',
  } as const
  expect(jobFacts(job, 'department')).toBe('Remote, Europe, part-time')
  expect(jobFacts(job, 'location')).toBe('Support, part-time')
})

test('starts with a capital when only the type is known', () => {
  expect(
    jobFacts({
      department: '',
      location: '',
      workplaceType: 'hybrid',
      employmentType: 'full_time',
    }),
  ).toBe('Hybrid, full-time')
})
