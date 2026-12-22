import { expect, it } from 'vitest'
import { sanitizeDescription } from './sanitize.ts'

it('keeps the formatting the editor offers', () => {
  const html =
    '<h2>Role</h2><p><strong>Bold</strong> and <em>italic</em><br />next</p><ul><li><p>One</p></li></ul><ol><li><p>Two</p></li></ol>'
  expect(sanitizeDescription(html)).toBe(html)
  expect(sanitizeDescription('<a href="https://x.com">x</a>')).toBe(
    '<a href="https://x.com" rel="noopener nofollow">x</a>',
  )
})

it.each([
  ['<p>Hi</p><script>alert(1)</script>', '<p>Hi</p>'],
  ['<p onclick="alert(1)" style="color:red">Hi</p>', '<p>Hi</p>'],
  ['<img src=x onerror=alert(1)><p>Hi</p>', '<p>Hi</p>'],
  ['<svg><script>alert(1)</script></svg>Hi', 'Hi'],
])('strips scripts, handlers and unknown tags from %s', (dirty, clean) => {
  expect(sanitizeDescription(dirty)).toBe(clean)
})

it.each([
  'javascript:alert(1)',
  'JaVa\tScript:alert(1)',
  '//evil.com',
  'data:text/html,x',
])('drops the link target %s', (href) => {
  expect(sanitizeDescription(`<a href="${href}">x</a>`)).not.toContain('href')
})

it('treats a description without text as empty', () => {
  expect(sanitizeDescription('<p></p><p> &nbsp;</p>')).toBe('')
})
