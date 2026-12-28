import { expect, it } from 'vitest'
import { htmlToText, sanitizeDescription } from './sanitize.ts'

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

it.each([
  ['<p>One</p><p>Two<br>Three</p>', 'One\nTwo\nThree'],
  ['<div>One</div>\n<div><br></div>\n<div>Two</div>', 'One\n\nTwo'],
  ['Hi<ul><li>a</li><li><p>b</p></li></ul>bye', 'Hi\na\nb\nbye'],
  [
    '<table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>',
    'a\nb\nc',
  ],
  ['<section>a</section><section>b</section><center>c</center>', 'a\nb\nc'],
  ['a <b>bold</b>\n  word<br><br><br><br>end', 'a bold word\n\nend'],
  [
    '&lt;b&gt; &amp;lt; &quot;x&quot; &eacute;&nbsp;&#8364;',
    '<b> &lt; "x" é €',
  ],
  [
    '<head><title>T</title><style>p{}</style></head><body>Hi<script>x()</script><img src="https://x.com/a.png" onerror="x()"></body>',
    'Hi',
  ],
  ['<html><head><title>T</title><body>Hi', 'Hi'],
  ['<!-- no --> <a href="https://x.com">link</a>', 'link'],
  ['', ''],
  ['<p>Hi</p><p>&nbsp;</p><p>Bye</p>', 'Hi\n\nBye'],
  ['<div>Hi</div>\n<div>\n&nbsp; </div>\n<div>Bye</div>', 'Hi\n\nBye'],
  ['<p>Hi</p><p><o:p>&nbsp;</o:p></p><p>Bye</p>', 'Hi\n\nBye'],
  [`<p>Hi</p>${'<p>&nbsp;</p>'.repeat(3)}<p>Bye</p>`, 'Hi\n\nBye'],
  ['<p>Hi</p><p> </p><p>a&nbsp;b</p>', 'Hi\na b'],
  ['<pre>line one\nline two</pre>', 'line one\nline two'],
  ['a\nb<pre>\r\nc\r\n\r\nd\n</pre>e\nf', 'a b\nc\n\nd\ne f'],
  ['<pre>a<pre>b\nc</pre>d\ne</pre>f\ng', 'a\nb\nc\nd\ne\nf g'],
  ['a<pre>b\nc<p>d\ne', 'a\nb\nc\nd\ne'],
])('turns the HTML of an email into text: %s', (html, text) => {
  expect(htmlToText(html)).toBe(text)
})

it.each(['<pre>', '<pre>\n', '&nbsp;', '\n', '<p>&nbsp;', '<p>&nbsp;</p>'])(
  'is quick with a million characters of %j',
  (part) => {
    const html = part.repeat(1_000_000 / part.length)
    const start = performance.now()
    htmlToText(html)
    htmlToText(`<pre>${html}`)
    htmlToText(`<p>${html}`)
    expect(performance.now() - start).toBeLessThan(3000)
  },
)
