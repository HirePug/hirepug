import { expect, it } from 'vitest'
import { resumeTypes } from '#/lib/application.ts'
import { checkResume } from './resume-type.ts'

const pdf = Buffer.from('%PDF-1.7\n...')
const docx = Buffer.from('PK\x03\x04....word/document.xml', 'latin1')
const ole = Buffer.from('d0cf11e0a1b11ae1', 'hex')
const doc = Buffer.concat([ole, Buffer.from('WordDocument', 'utf16le')])

const check = (name: string, data: Buffer, type = '') =>
  checkResume({ name, type }, data)?.extension

it('accepts documents whose name, type and content agree', () => {
  expect(check('cv.pdf', pdf, resumeTypes.pdf)).toBe('pdf')
  expect(check('My CV.PDF', pdf)).toBe('pdf')
  expect(check('cv.doc', doc, resumeTypes.doc)).toBe('doc')
  expect(check('cv.docx', docx, 'application/octet-stream')).toBe('docx')
})

it('rejects everything else', () => {
  expect(check('cv.pdf', Buffer.from('<html>'))).toBeUndefined()
  expect(check('cv.pdf', Buffer.alloc(0))).toBeUndefined()
  expect(check('cv.pdf', docx)).toBeUndefined()
  expect(check('cv.pdf', pdf, 'text/html')).toBeUndefined()
  // A spreadsheet and a plain ZIP file.
  expect(check('cv.doc', ole)).toBeUndefined()
  expect(check('cv.docx', Buffer.from('PK\x03\x04xl/'))).toBeUndefined()
})
