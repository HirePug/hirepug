import { createFileRoute } from '@tanstack/react-router'
import { isUuid } from '#/lib/schemas.ts'
import { domainCompany } from '#/server/careers-url.ts'
import { findPhotoKey } from '#/server/db/page-sections.ts'
import { getStorageDriver } from '#/server/drivers/storage/index.ts'

/** The photos of page sections are public, like the pages. */
export const Route = createFileRoute('/api/section-image/$fileId')({
  server: {
    handlers: {
      GET: async ({ params: { fileId } }) => {
        const key = isUuid(fileId)
          ? await findPhotoKey(fileId, domainCompany.getStore()?.id)
          : undefined
        const body = key ? await getStorageDriver().get(key) : null
        if (!body) return new Response('Not found', { status: 404 })
        return new Response(body, {
          headers: {
            'Content-Type': 'image/webp',
            // A new photo gets a new id.
            'Cache-Control': 'public, max-age=31536000, immutable',
          },
        })
      },
    },
  },
})
