import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { FailedPage } from '#/components/problem-page.tsx'
import { buttonVariants } from '#/components/ui/button.tsx'
import { isUuid } from '#/lib/schemas.ts'
import appCss from '#/styles.css?url'

/** A page that works without the rest of the app. Goes out as it is: `title` and
 * `body` are HTML. */
function plainPage(
  status: number,
  title: string,
  body: string,
  headers?: Record<string, string>,
) {
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="stylesheet" href="${appCss}">
<link rel="icon" type="image/svg+xml" href="/icon.svg">
</head>
<body>
${body}
</body>
</html>`,
    {
      status,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'private, no-store',
        ...headers,
      },
    },
  )
}

/** What stands in the place of a file that is not sent, in the frame on the
 * application page or on its own. `text` and `link` are HTML. */
const filePage = (
  status: number,
  text: string,
  link = '',
  headers?: Record<string, string>,
) =>
  plainPage(
    status,
    'File · HirePug',
    `<main class="flex min-h-svh flex-col items-center justify-center gap-4 bg-tint p-6 text-center">
<h1 class="max-w-[440px] text-lg leading-normal font-semibold text-balance">${text}</h1>
${link}
</main>`,
    headers,
  )

/** For a company's own domain while nobody knows whose it is. As careers pages
 * look when they fail. */
export const failedCareersPage = () =>
  plainPage(
    503,
    'This page could not be loaded',
    renderToStaticMarkup(createElement(FailedPage, { error: undefined })),
  )

const button = `class="${buttonVariants({ variant: 'outline' })}"`

/** Always to the address that shows the file: one that downloads it would leave
 * this page standing, as if it failed again. */
export const failedPage = () =>
  filePage(
    500,
    'This file could not be loaded.',
    `<a href="?inline" ${button}>Try again</a>`,
  )

/** The same for a file of someone else, so that it does not tell which exist. */
export const missingPage = () =>
  filePage(404, 'This file is no longer here, or you do not have access to it.')

export const notShownPage = () =>
  filePage(
    200,
    'This file cannot be shown here.',
    `<a href="?" ${button}>Download</a>`,
  )

/** The application page that shows the file in its frame, if the browser names
 * it. Only its path: the header can say anything. */
function framedOn(request: Request) {
  const page = URL.parse(request.headers.get('Referer') ?? '')?.pathname
  const id = /^\/dashboard\/applications\/([^/]+)$/.exec(page ?? '')?.[1]
  return id && isUuid(id) ? page : undefined
}

export function signedOutPage(request: Request) {
  const { pathname, searchParams } = new URL(request.url)
  const opened = request.headers.get('Sec-Fetch-Dest') === 'document'
  // Browsers do not send that header over plain http. The frame always asks for
  // `?inline`, "Download" never does.
  const application =
    !opened && searchParams.has('inline') ? framedOn(request) : undefined
  // Otherwise to the address that shows the file, not to the one that downloads
  // it: Sign in waits for a page to open.
  const next = application ?? `${pathname}?inline`
  const signIn = `/sign-in?redirect=${encodeURIComponent(next)}`
  return filePage(
    401,
    'You are signed out. Sign in to see this file.',
    `<a href="${signIn}" target="_top" ${button}>Sign in</a>`,
    // Not a redirect: after a click on "Download", browsers would save the page
    // to sign in. Not in a frame, where that page refuses to open.
    opened ? { Refresh: `0; url=${signIn}` } : undefined,
  )
}
