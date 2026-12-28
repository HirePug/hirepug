import { buttonVariants } from '#/components/ui/button.tsx'
import appCss from '#/styles.css?url'

/** What stands in the place of a file that is not sent, in the frame on the
 * application page or on its own. Goes out as it is: `text` and `link` are HTML. */
function filePage(
  status: number,
  text: string,
  link = '',
  headers?: Record<string, string>,
) {
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>File · HirePug</title>
<link rel="stylesheet" href="${appCss}">
<link rel="icon" type="image/svg+xml" href="/icon.svg">
</head>
<body>
<main class="flex min-h-svh flex-col items-center justify-center gap-4 bg-tint p-6 text-center">
<h1 class="max-w-[440px] text-lg leading-normal font-semibold text-balance">${text}</h1>
${link}
</main>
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

export function signedOutPage(request: Request) {
  // Back to the address that shows the file: Sign in waits for a page to open.
  const file = `${new URL(request.url).pathname}?inline`
  const signIn = `/sign-in?redirect=${encodeURIComponent(file)}`
  return filePage(
    401,
    'You are signed out. Sign in to see this file.',
    `<a href="${signIn}" target="_top" ${button}>Sign in</a>`,
    // Not a redirect: after a click on "Download", browsers would save the page
    // to sign in. Not in a frame, where that page refuses to open.
    request.headers.get('Sec-Fetch-Dest') === 'document'
      ? { Refresh: `0; url=${signIn}` }
      : undefined,
  )
}
