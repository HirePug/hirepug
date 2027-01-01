import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNull,
  lt,
  notExists,
  or,
  sql,
} from 'drizzle-orm'
import { attachmentProblem, isGone } from '#/lib/application.ts'
import { getDb } from '#/server/db/client.ts'
import type { Tx } from '#/server/db/client.ts'
import {
  applicationTable,
  emailAttachment,
  emailTemplateFile,
  file,
  pageSection,
} from '#/server/db/schema.ts'
import type { EmailFile } from '#/server/drivers/email/index.ts'
import { getStorageDriver } from '#/server/drivers/storage/index.ts'
import { deleteFiles } from '#/server/jobs/files.ts'

// The files of emails, templates and page sections. Several of them can have the
// same file, so it is deleted with the last one. As everywhere, `orgId` never comes from
// client input.

const BATCH = 500

/** A file for an email or a template, by its id. */
export type Attached = {
  id: string
  name: string
  /** The person who sends it has just uploaded it: see `withUploads`. */
  isNew?: true
  /** Of the content, only when it is new. */
  hash?: string
}

/** Without a limit on how many there are, unlike `inArray`. */
const isOneOf = (ids: string[]) =>
  sql`${file.id} = any(${sql.param(ids)}::uuid[])`

const isOfTemplate = () =>
  getDb()
    .select({ id: emailTemplateFile.id })
    .from(emailTemplateFile)
    .where(eq(emailTemplateFile.fileId, file.id))

/** For queries with `file`: whether a template has it, or had it until a day
 * ago. Everyone in the company can then download it, and send it. */
export const isTemplateFile = () => exists(isOfTemplate())

const isUnused = () =>
  and(
    notExists(isOfTemplate()),
    notExists(
      getDb()
        .select({ id: emailAttachment.id })
        .from(emailAttachment)
        .where(eq(emailAttachment.fileId, file.id)),
    ),
    notExists(
      getDb()
        .select({ id: applicationTable.id })
        .from(applicationTable)
        .where(eq(applicationTable.resumeFileId, file.id)),
    ),
    notExists(
      getDb()
        .select({ id: pageSection.id })
        .from(pageSection)
        .where(
          and(
            eq(pageSection.organizationId, file.organizationId),
            sql`${pageSection.content} @> jsonb_build_array(jsonb_build_object('photo', ${file.id}))`,
          ),
        ),
    ),
  )

/**
 * Finds files that the browser names, in that order. Takes only those of
 * templates, and with `emailId` only those of that email. Fails with the name of
 * one that is not there, and when they are too many or too large together. They
 * then stay until the transaction ends. Lock the application first, as those who
 * delete files do.
 */
export async function findAttached(
  tx: Tx,
  orgId: string,
  attached: Attached[],
  emailId?: string,
) {
  if (attached.length === 0) return []
  const rows = await tx
    .select({ id: file.id, name: file.originalName, size: file.sizeBytes })
    .from(file)
    .where(
      and(
        eq(file.organizationId, orgId),
        isOneOf(attached.map(({ id }) => id)),
        or(
          isOneOf(attached.flatMap(({ id, isNew }) => (isNew ? id : []))),
          emailId
            ? exists(
                getDb()
                  .select({ id: emailAttachment.id })
                  .from(emailAttachment)
                  .where(
                    and(
                      eq(emailAttachment.fileId, file.id),
                      eq(emailAttachment.emailMessageId, emailId),
                    ),
                  ),
              )
            : isTemplateFile(),
        ),
      ),
    )
    .orderBy(asc(file.id))
    .for('key share')
  const found = attached.map(({ id, name }) => {
    const row = rows.find((other) => other.id === id)
    if (!row) throw new Error(isGone(name))
    return row
  })
  const problem = attachmentProblem(found)
  if (problem) throw new Error(problem)
  return found
}

/** Deletes those of these files that nothing has any more, also from the
 * storage. Call it after deleting what had them. */
export async function deleteUnusedFiles(tx: Tx, ids: string[]) {
  const condition = and(isOneOf(ids), isUnused())
  // Waits for an email or a template that is getting one of them right now. The
  // next query then sees that.
  await tx
    .select({ id: file.id })
    .from(file)
    .where(condition)
    .orderBy(asc(file.id))
    .for('update')
  const files = await tx
    .delete(file)
    .where(condition)
    .returning({ key: file.storageKey })
  await deleteFiles(
    tx,
    files.map(({ key }) => key),
  )
}

/** Runs every night. Deletes what was taken out of a template, photos that were
 * never saved, and files of emails that were never sent. After a day, so that someone who is writing can
 * still send them, and "Undo" can bring back a template with its files. */
export async function deleteLeftoverFiles(): Promise<void> {
  const aDayAgo = sql`now() - interval '1 day'`
  await getDb()
    .delete(emailTemplateFile)
    .where(
      and(
        isNull(emailTemplateFile.templateId),
        lt(emailTemplateFile.updatedAt, aDayAgo),
      ),
    )
  let count
  do {
    count = await getDb().transaction(async (tx) => {
      const rows = await tx
        .select({ id: file.id })
        .from(file)
        .where(and(lt(file.createdAt, aDayAgo), isUnused()))
        .limit(BATCH)
      await deleteUnusedFiles(
        tx,
        rows.map(({ id }) => id),
      )
      return rows.length
    })
  } while (count === BATCH)
}

/** Gets files for an email that is being sent. Fails if one is missing, because
 * an email never goes without one of its files. */
export async function loadFiles(ids: string[]): Promise<EmailFile[]> {
  const rows = await getDb().select().from(file).where(inArray(file.id, ids))
  const files: EmailFile[] = []
  for (const id of ids) {
    const row = rows.find((other) => other.id === id)
    const content = row && (await getStorageDriver().get(row.storageKey))
    // Not its name, which would be in the log.
    if (!content) throw new Error('A file of this email is missing.')
    files.push({
      name: row.originalName,
      type: row.mimeType,
      content: Buffer.from(content),
    })
  }
  return files
}
