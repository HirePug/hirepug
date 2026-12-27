import { createFileRoute } from '@tanstack/react-router'
import { resumeTypes } from '#/lib/application.ts'
import { isUuid } from '#/lib/schemas.ts'
import { getAuth } from '#/server/auth.ts'
import { findFileForUser } from '#/server/db/applications.ts'
import { getStorageDriver } from '#/server/drivers/storage/index.ts'

const notFound = () => new Response('Not found', { status: 404 })

/** Resumes and the files of emails are private: `findFileForUser` says who gets
 * them. */
export const Route = createFileRoute('/api/files/$fileId')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const session = await getAuth().api.getSession({
          headers: request.headers,
        })
        if (!session) return new Response('Sign in first', { status: 401 })
        const file = isUuid(params.fileId)
          ? await findFileForUser(session.user.id, params.fileId)
          : undefined
        if (!file) return notFound()

        // The application page shows PDFs. Anything else could run scripts.
        const inline =
          new URL(request.url).searchParams.has('inline') &&
          file.mimeType === resumeTypes.pdf
        const body = await getStorageDriver().get(file.storageKey)
        if (!body) return notFound()
        return new Response(body, {
          headers: {
            'Content-Type': file.mimeType,
            'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.originalName).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)}`,
            'Cache-Control': 'private, no-store',
          },
        })
      },
    },
  },
})
