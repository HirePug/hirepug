const escapes: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => escapes[char]!)

export type EmailAction = { label: string; url: string }

/** Builds the plain-text and HTML versions of an email. */
export function renderEmail(content: {
  /** May have several paragraphs. */
  body: string
  /** One button, or several beside each other. */
  action?: EmailAction | EmailAction[]
  footer: string
}): { text: string; html: string } {
  const { body, action, footer } = content
  const actions = [action ?? []].flat()
  const buttons = actions.map(
    ({ label, url }) =>
      `<a href="${escapeHtml(url)}" style="display:inline-block;margin:0 8px 8px 0;padding:10px 18px;background:#2f170e;color:#fdfbf8;border-radius:8px;text-decoration:none">${escapeHtml(label)}</a>`,
  )
  return {
    text: [
      body,
      actions.map(({ label, url }) => `${label}: ${url}`).join('\n'),
      footer,
    ]
      .filter(Boolean)
      .join('\n\n'),
    html: `<!doctype html>
<html lang="en">
<body style="margin:0;padding:32px 16px;background:#fdfbf8;color:#2f170e;font-family:system-ui,sans-serif;font-size:16px;line-height:1.5">
<div style="max-width:560px;margin:0 auto;padding:32px;background:#ffffff;border:1px solid #e8ded4;border-radius:10px">
<p style="margin:0 0 24px">${escapeHtml(body).replace(/\r?\n/g, '<br>\n')}</p>
${buttons.length > 0 ? `<p style="margin:0 0 16px">${buttons.join('\n')}</p>\n` : ''}<p style="margin:0;color:#75594d;font-size:14px">${escapeHtml(footer)}</p>
</div>
</body>
</html>`,
  }
}
