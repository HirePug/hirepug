import { expect, it } from 'vitest'
import { readHostname } from './custom-domain.ts'

const own = ['app.hirepug.test', 'sites.hirepug.test', 'localhost']
const notAHostname = 'Enter a hostname, such as jobs.acme.com.'

it.each([
  ['jobs.acme.com', 'jobs.acme.com'],
  [' https://Jobs.Acme.com/ ', 'jobs.acme.com'],
  ['HTTP://jobs.acme.com/open?a=b#c', 'jobs.acme.com'],
  ['jobs.acme.com.', 'jobs.acme.com'],
  ['acme.co.uk', 'acme.co.uk'],
  ['jobs.müller.de', 'jobs.xn--mller-kva.de'],
])('reads %j as %j', (text, hostname) => {
  expect(readHostname(text, own)).toEqual({ hostname })
})

it.each([
  ['', notAHostname],
  ['   ', notAHostname],
  ['https://', notAHostname],
  ['jobs', notAHostname],
  ['our careers page', notAHostname],
  ['192.0.2.1', notAHostname],
  ['[2001:db8::1]', notAHostname],
  ['0x7f.0.0.1', notAHostname],
  ['jobs.acme.com:443', notAHostname],
  ['jobs.acme.com:8080', notAHostname],
  ['ada@jobs.acme.com', notAHostname],
  ['ftp://jobs.acme.com', notAHostname],
  ['-jobs.acme.com', notAHostname],
  ['jobs_page.acme.com', notAHostname],
  ['jobs..acme.com', notAHostname],
  [`${'a'.repeat(64)}.acme.com`, notAHostname],
  // It fits in DNS, and the name of its TXT record does not.
  [`${'a.'.repeat(120)}acme.com`, notAHostname],
  [
    'acme.com',
    'Use a subdomain, such as jobs.acme.com. A bare domain is not supported.',
  ],
  ['https://App.HirePug.test', 'This address belongs to HirePug itself.'],
  ['sites.hirepug.test.', 'This address belongs to HirePug itself.'],
  ['localhost', 'This address belongs to HirePug itself.'],
])('refuses %j', (text, problem) => {
  expect(readHostname(text, own)).toEqual({ problem })
})
