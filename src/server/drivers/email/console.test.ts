import { expect, it, vi } from 'vitest'
import { consoleDriver } from './console.ts'

const message = { to: 'b@x.com', subject: 'Hi', text: 'Text', html: '' }

it('prints the names of the files', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const file = { type: 'application/pdf', content: Buffer.from('%PDF') }
  await consoleDriver.send(
    {
      ...message,
      files: [
        { ...file, name: 'a.pdf' },
        { ...file, name: 'b.pdf' },
      ],
    },
    '1',
  )
  expect(log).toHaveBeenCalledWith(
    '[email] To: b@x.com\nSubject: Hi\n\nText\n\nFiles: a.pdf, b.pdf\n',
  )
  log.mockReset()
})

it('prints the headers that are set', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  await consoleDriver.send(message, '1')
  await consoleDriver.send({ ...message, replyTo: 'c@x.com' }, '1')
  await consoleDriver.send(
    {
      ...message,
      fromName: 'Ada Boss',
      replyTo: 'c@x.com',
      messageId: '<3@x>',
      inReplyTo: '<2@x>',
      references: ['<1@x>', '<2@x>'],
    },
    '1',
  )
  expect(log.mock.calls.flat()).toEqual([
    '[email] To: b@x.com\nSubject: Hi\n\nText\n',
    '[email] To: b@x.com\nReply-To: c@x.com\nSubject: Hi\n\nText\n',
    `[email] To: b@x.com
From: "Ada Boss" <hirepug@localhost>
Reply-To: c@x.com
Message-ID: <3@x>
In-Reply-To: <2@x>
References: <1@x> <2@x>
Subject: Hi

Text
`,
  ])
})
