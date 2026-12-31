import { createHash } from 'node:crypto'
import { inArray } from 'drizzle-orm'
import {
  MAX_ATTACHMENTS,
  attachmentProblem,
  isWrongContent,
  tooManyAttachments,
} from '#/lib/application.ts'
import type { AttachmentInput } from '#/lib/application.ts'
import { getDb } from '#/server/db/client.ts'
import { deleteUnusedFiles } from '#/server/db/files.ts'
import type { Attached } from '#/server/db/files.ts'
import { cleanFileName } from '#/server/db/inbound.ts'
import { file } from '#/server/db/schema.ts'
import { getStorageDriver } from '#/server/drivers/storage/index.ts'
import { deleteFiles } from '#/server/jobs/files.ts'
import { logError } from '#/server/log-error.ts'
import { checkResume } from '#/server/resume-type.ts'

/**
 * Checks and stores the files that someone uploads with an email or a template,
 * then runs `save` with the ids of all its files, in the same order. If that
 * fails, nothing of them is left.
 */
export async function withUploads<T>(
  { orgId, userId }: { orgId: string; userId: string },
  attached: AttachmentInput[],
  save: (files: Attached[]) => Promise<T>,
): Promise<T> {
  if (attached.length > MAX_ATTACHMENTS) throw new Error(tooManyAttachments)
  const uploads: { row: typeof file.$inferInsert; content: Buffer }[] = []
  const files: Attached[] = []
  const names = attached.map(({ name }) => cleanFileName(name))
  const problem = attachmentProblem(
    attached.flatMap((item, index) =>
      'file' in item ? { name: names[index]!, size: item.file.size } : [],
    ),
  )
  if (problem) throw new Error(problem)
  for (const [index, item] of attached.entries()) {
    const name = names[index]!
    if (!('file' in item)) {
      files.push({ id: item.id, name })
      continue
    }
    const content = Buffer.from(await item.file.arrayBuffer())
    const type = checkResume({ name, type: item.file.type }, content)
    if (!type) throw new Error(isWrongContent(name))
    const id = crypto.randomUUID()
    const hash = createHash('sha256').update(content).digest('hex')
    files.push({ id, name, isNew: true, hash })
    uploads.push({
      row: {
        id,
        organizationId: orgId,
        uploadedBy: userId,
        storageKey: `${orgId}/attachments/${id}.${type.extension}`,
        originalName: name,
        mimeType: type.mimeType,
        sizeBytes: content.byteLength,
      },
      content,
    })
  }
  if (uploads.length === 0) return save(files)
  // First, so that `deleteLeftoverFiles` finds them if HirePug stops halfway.
  await getDb()
    .insert(file)
    .values(uploads.map(({ row }) => row))
  try {
    for (const { row, content } of uploads)
      await getStorageDriver().put(row.storageKey, content)
    return await save(files)
  } catch (error) {
    // Not those that were saved after all, when only the answer was lost.
    await getDb()
      .transaction(async (tx) => {
        const ids = files.flatMap(({ id, isNew }) => (isNew ? id : []))
        await deleteUnusedFiles(tx, ids)
        const kept = await tx
          .select({ id: file.id })
          .from(file)
          .where(inArray(file.id, ids))
        // Also when the row is gone: the company was deleted meanwhile.
        await deleteFiles(
          tx,
          uploads.flatMap(({ row }) =>
            kept.some(({ id }) => id === row.id) ? [] : row.storageKey,
          ),
        )
      })
      .catch((reason: unknown) =>
        logError('[storage] could not delete files:', reason),
      )
    throw error
  }
}
