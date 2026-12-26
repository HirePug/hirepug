import { createFileRoute } from '@tanstack/react-router'
import { resumeTypes } from '#/lib/application.ts'
import { isUuid } from '#/lib/schemas.ts'
import { getAuth } from '#/server/auth.ts'
import { findFileForUser } from '#/server/db/applications.ts'
import { getStorageDriver } from '#/server/drivers/storage/index.ts'

const notFound = () => new Response('Not found', { status: 404 })

/** Resumes are private: only team members who can see the candidate get them. */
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
        const headers = {
          contentType: file.mimeType,
          contentDisposition: `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.originalName).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)}`,
        }
        const storage = getStorageDriver()
        if (storage.signedUrl) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: storage.signedUrl(file.storageKey, headers),
              'Cache-Control': 'no-store',
            },
          })
        }
        const body = await storage.get(file.storageKey)
        if (!body) return notFound()
        return new Response(body, {
          headers: {
            'Content-Type': headers.contentType,
            'Content-Disposition': headers.contentDisposition,
            'Cache-Control': 'private, no-store',
          },
        })
      },
    },
  },
})
