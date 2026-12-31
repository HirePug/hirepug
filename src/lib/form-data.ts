import { isChanged } from '#/lib/application.ts'

// JSON cannot have files, so data with files travels as a form.

/** Puts data into a form: as JSON, with its files beside it. Fails with the name
 * of a file that was changed or moved after it was chosen: the browser cannot
 * read it any more, and would say that the server could not be reached. */
export async function toForm(data: object) {
  const files: File[] = []
  const json = JSON.stringify(data, (_, value: unknown) =>
    value instanceof File ? files.push(value) - 1 : value,
  )
  const form = new FormData()
  form.set('data', json)
  for (const file of files) {
    await file
      .slice(0, 1)
      .arrayBuffer()
      .catch(() => {
        throw new Error(isChanged(file.name))
      })
    form.append('files', file)
  }
  return form
}

/** Gets the data out of such a form again, with each `file` in its place. For a
 * schema to check. */
export function readForm(form: unknown): unknown {
  if (!(form instanceof FormData)) throw new Error('Expected a form.')
  const files = form.getAll('files')
  return JSON.parse(String(form.get('data')), (key, value: unknown) =>
    key === 'file' && typeof value === 'number' ? files[value] : value,
  )
}

/** For `fetch` of a server function whose lost answer matters. When a proxy
 * answers instead of HirePug, or the answer is cut off, it fails as if HirePug
 * could not be reached: nobody knows whether the change was saved. */
export async function fetchWholeAnswer(
  url: string | URL | Request,
  init?: RequestInit,
) {
  const response = await fetch(url, init)
  try {
    if ([502, 504].includes(response.status)) throw new Error()
    if (response.headers.get('content-type')?.includes('application/json'))
      await response.clone().json()
    return response
  } catch {
    // What `isUnreachable` looks for.
    throw new TypeError('Failed to fetch')
  }
}
