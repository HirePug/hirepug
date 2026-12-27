import sanitizeHtml from 'sanitize-html'

/** Keeps only what the job description editor can produce. */
export function sanitizeDescription(html: string): string {
  const clean = sanitizeHtml(html, {
    allowedTags: ['h2', 'h3', 'p', 'br', 'strong', 'em', 'ul', 'ol', 'li', 'a'],
    allowedAttributes: { a: ['href', 'rel'] },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowProtocolRelative: false,
    transformTags: {
      a: sanitizeHtml.simpleTransform('a', { rel: 'noopener nofollow' }),
    },
  })
  // An empty editor still produces `<p></p>`.
  const text = sanitizeHtml(clean, { allowedTags: [] })
  return text.replace(/&nbsp;|\s/g, '') ? clean : ''
}

/** Tags that start a new line. */
const blocks = [
  ...['p', 'div', 'li', 'tr', 'td', 'th', 'blockquote', 'pre', 'hr'],
  ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
  ...['section', 'article', 'header', 'footer', 'address', 'center'],
  ...['dt', 'dd'],
]
// shortcut: text after the first million characters is lost, more if a real
// email ever needs it. Anyone can send one, and cleaning blocks the server.
const MAX_HTML = 1_000_000

/** The text of an email that has no text part. Not HTML: `<` stays `<`. */
export function htmlToText(html: string): string {
  return (
    sanitizeHtml(html.slice(0, MAX_HTML), {
      allowedTags: ['br', ...blocks],
      allowedAttributes: {},
      // Nothing else in a `head` has text. Without `head` itself, which would
      // take the whole email along when its end is missing.
      nonTextTags: ['script', 'style', 'title', 'textarea', 'option', 'xmp'],
    })
      .replace(/\s+/g, ' ')
      .replace(/ ?<br \/> ?/g, '\n')
      // One new line, however many of these tags are next to each other.
      .replace(/(?: ?<[^>]*>)+ ?/g, '\r')
      .replace(/\n?\r/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&quot;', '"')
      .replaceAll('&amp;', '&')
  )
}
