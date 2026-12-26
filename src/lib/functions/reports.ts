import { keepPreviousData, queryOptions } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { requireMember } from '#/lib/middleware.ts'
import { reportFilterSchema, reportRange } from '#/lib/reports.ts'
import type { ReportFilter } from '#/lib/reports.ts'
import * as reports from '#/server/db/reports.ts'

export const getReport = createServerFn()
  .middleware([requireMember])
  .validator(reportFilterSchema)
  .handler(async ({ data, context }) => {
    const range = reportRange(data)
    return {
      range,
      // The page leaves today out of the chart until the day is over.
      today: new Date().toISOString().slice(0, 10),
      ...(await reports.getReport(
        context.membership,
        range,
        data.job || undefined,
      )),
    }
  })

export const reportQuery = (filter: ReportFilter) =>
  queryOptions({
    queryKey: [...jobsKey, 'report', filter],
    queryFn: () => getReport({ data: filter }),
    placeholderData: keepPreviousData,
  })
