import { fileExtension, resumeTypes } from '#/lib/application.ts'

type ResumeType = keyof typeof resumeTypes

/** Recognises a document by its content. */
function detectType(data: Buffer): ResumeType | undefined {
  // Some programs write a few bytes in front of the PDF header.
  if (data.subarray(0, 1024).includes('%PDF-')) return 'pdf'
  // Old Office files share one signature, and so do all ZIP files. Both list
  // the names of their parts uncompressed.
  if (data.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1') {
    return data.includes('WordDocument', 0, 'utf16le') ? 'doc' : undefined
  }
  if (data.subarray(0, 4).toString('latin1') === 'PK\x03\x04') {
    return data.includes('word/') ? 'docx' : undefined
  }
  return undefined
}

/**
 * The type of an uploaded resume. Undefined if the content is not a document,
 * or does not match the file's name or the type that the browser sent.
 */
export function checkResume(
  file: { name: string; type: string },
  data: Buffer,
) {
  const extension = detectType(data)
  if (!extension || extension !== fileExtension(file.name)) return undefined
  const mimeType = resumeTypes[extension]
  // Browsers send one of the first two on computers without Word.
  const accepted = ['', 'application/octet-stream', mimeType]
  return accepted.includes(file.type) ? { extension, mimeType } : undefined
}
