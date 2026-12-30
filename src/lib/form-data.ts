// JSON cannot have files, so data with files travels as a form.

/** Puts data into a form: as JSON, with its files beside it. */
export function toForm(data: object) {
  const form = new FormData()
  const json = JSON.stringify(data, (_, value: unknown) => {
    if (!(value instanceof File)) return value
    form.append('files', value)
    return form.getAll('files').length - 1
  })
  form.set('data', json)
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
