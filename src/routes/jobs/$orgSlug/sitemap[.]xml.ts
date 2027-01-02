import { createFileRoute } from '@tanstack/react-router'
import { careersUrl, domainCompany } from '#/server/careers-url.ts'
import { listOpenJobs } from '#/server/db/jobs.ts'
import { findOrganizationBySlug } from '#/server/db/organizations.ts'

export const Route = createFileRoute('/jobs/$orgSlug/sitemap.xml')({
  server: {
    handlers: {
      GET: async ({ params }) => {
        // Its addresses are not on a company's own domain.
        if (domainCompany.getStore()) {
          return new Response('Not found', { status: 404 })
        }
        const organization = await findOrganizationBySlug(params.orgSlug)
        if (!organization) return new Response('Not found', { status: 404 })
        const jobs = await listOpenJobs(organization.id)
        // Addresses contain no characters that XML needs escaped.
        const urls = [
          `<url><loc>${careersUrl(organization.slug)}</loc></url>`,
          ...jobs.map(
            (job) =>
              `<url><loc>${careersUrl(organization.slug, job.slug)}</loc><lastmod>${job.updatedAt.toISOString()}</lastmod></url>`,
          ),
        ]
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`,
          { headers: { 'Content-Type': 'application/xml; charset=utf-8' } },
        )
      },
    },
  },
})
