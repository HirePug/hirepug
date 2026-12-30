import type * as Nodemailer from 'nodemailer'
import { beforeEach, expect, it, vi } from 'vitest'
import { smtpDriver } from './smtp.ts'

const env = vi.hoisted(() => ({ EMAIL_FROM: '' }))
vi.mock('#/server/env.ts', () => ({ getEnv: () => env }))

// The real one, but it returns the email instead of sending it.
const sendMail = vi.hoisted(() => vi.fn())
vi.mock('nodemailer', async (original) => ({
  ...(await original<typeof Nodemailer>()),
  createTransport: () => ({ sendMail }),
}))
const { createTransport: create } =
  await vi.importActual<typeof Nodemailer>('nodemailer')
const composer = create({ streamTransport: true, buffer: true })

beforeEach(() => {
  env.EMAIL_FROM = 'HirePug <hiring@example.com>'
  sendMail.mockReset()
})

/** The headers of the email, and who the mail server is told it is from. */
async function send(extra: Partial<Parameters<typeof smtpDriver.send>[0]>) {
  await smtpDriver.send(
    { to: 'b@x.com', subject: 'Hi', text: 'Hi', html: 'Hi', ...extra },
    '1',
  )
  const { message, envelope } = await composer.sendMail(
    sendMail.mock.calls.at(-1)![0],
  )
  const head = String(message).split('\r\n\r\n')[0]!
  const lines = head.replace(/\r\n[ \t]+/g, ' ').split('\r\n')
  return { lines, envelope, message: String(message) }
}

it('passes on the headers of a thread', async () => {
  const { lines } = await send({
    fromName: 'Ada Boss',
    replyTo: 'reply+x@reply.example.com',
    messageId: '<3@reply.example.com>',
    inReplyTo: '<2@reply.example.com>',
    references: ['<1@reply.example.com>', '<2@reply.example.com>'],
  })
  expect(lines).toEqual(
    expect.arrayContaining([
      'From: Ada Boss <hiring@example.com>',
      'Reply-To: reply+x@reply.example.com',
      'Message-ID: <3@reply.example.com>',
      'In-Reply-To: <2@reply.example.com>',
      'References: <1@reply.example.com> <2@reply.example.com>',
    ]),
  )
})

it('uses EMAIL_FROM as it is without a name', async () => {
  const { lines } = await send({})
  expect(lines).toContain('From: HirePug <hiring@example.com>')
  expect(lines.join('\n')).not.toMatch(/^(Reply-To|In-Reply-To|References):/m)
})

it('takes the address of EMAIL_FROM without a name too', async () => {
  env.EMAIL_FROM = 'hiring@example.com'
  const { lines } = await send({ fromName: 'Ada Boss' })
  expect(lines).toContain('From: Ada Boss <hiring@example.com>')
})

it.each([
  'Boss, Ada',
  'Ada "The" Boss',
  'Ada <evil@x.com>',
  'evil@x.com',
  'evil@x.com, more@x.com',
  'Ada\\',
  'Ada\r\nBcc: evil@x.com',
  'Team: evil@x.com;',
  'Zoë 李 (HR)',
])('has one sender, with the name %j', async (fromName) => {
  const { lines, envelope } = await send({ fromName })
  const senders = lines.filter((line) => line.startsWith('From:'))
  expect(senders).toHaveLength(1)
  expect(senders[0]).toMatch(/^From: [^<>]+ <hiring@example\.com>$/)
  expect(lines.filter((line) => /^b?cc:/i.test(line))).toEqual([])
  expect(envelope).toEqual({ from: 'hiring@example.com', to: ['b@x.com'] })
})

it('attaches files next to a calendar file', async () => {
  const content = Buffer.from([0x25, 0x50, 0xff, 0x00])
  const { message } = await send({
    calendar: { method: 'REQUEST', content: 'BEGIN:VCALENDAR' },
    files: [
      { name: 'offer.pdf', type: 'application/pdf', content },
      { name: 'Zoë 李.docx', type: 'application/x-docx', content },
    ],
  })
  expect(message).toMatch(
    /Content-Type: application\/pdf; name=offer\.pdf[^]*?Content-Disposition: attachment; filename=offer\.pdf/,
  )
  expect(message).toContain('Content-Type: application/x-docx')
  expect(message.split(content.toString('base64'))).toHaveLength(3)
  expect(message).toContain('interview.ics')
})
