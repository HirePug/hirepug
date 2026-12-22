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
  action?: EmailAction
  footer: string
}): { text: string; html: string } {
  const { body, action, footer } = content
  const button =
    action &&
    `<p style="margin:0 0 24px"><a href="${escapeHtml(action.url)}" style="display:inline-block;padding:10px 18px;background:#2f170e;color:#fdfbf8;border-radius:8px;text-decoration:none">${escapeHtml(action.label)}</a></p>\n`
  return {
    text: [body, action && `${action.label}: ${action.url}`, footer]
      .filter(Boolean)
      .join('\n\n'),
    html: `<!doctype html>
<html lang="en">
<body style="margin:0;padding:32px 16px;background:#fdfbf8;color:#2f170e;font-family:system-ui,sans-serif;font-size:16px;line-height:1.5">
<div style="max-width:560px;margin:0 auto;padding:32px;background:#ffffff;border:1px solid #e8ded4;border-radius:10px">
<p style="margin:0 0 24px">${escapeHtml(body).replace(/\r?\n/g, '<br>\n')}</p>
${button ?? ''}<p style="margin:0;color:#75594d;font-size:14px">${escapeHtml(footer)}</p>
</div>
</body>
</html>`,
  }
}
