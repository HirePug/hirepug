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
