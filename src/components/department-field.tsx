import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import type { Ref } from 'react'
import {
  FieldShell,
  errorMessage,
  useManagedChoice,
} from '#/components/form.tsx'
import { SearchSelect } from '#/components/search-select.tsx'
import {
  addDepartmentForJob,
  departmentsQuery,
} from '#/lib/functions/departments.ts'

/** The department of a job. One that is not in the list yet can be added. */
export function DepartmentField({
  ref,
  saved,
  error,
  onError,
  onChange,
  onAdding,
}: {
  ref: Ref<HTMLInputElement>
  /** The one the job has, which can be archived. */
  saved?: { id: string; name: string }
  error?: string
  /** Gets why a name was refused, or nothing once that no longer matters. */
  onError: (message?: string) => void
  /** After another choice. */
  onChange: () => void
  onAdding: (adding: boolean) => void
}) {
  const queryClient = useQueryClient()
  const { data, isError } = useQuery(departmentsQuery)
  const items = data?.filter((department) => !department.archived)
  const [adding, setAdding] = useState<string>()
  // What screen readers hear about adding.
  const [news, setNews] = useState('')
  // Counts the choices: one made while a department is added wins.
  const choices = useRef(0)
  const { chosen, choose, ...messages } = useManagedChoice({
    items,
    saved,
    noun: 'department',
    failed:
      isError &&
      'The departments could not be loaded. You can still save the job.',
    error,
    hint: adding && `Adding "${adding}"…`,
  })
  const start = (name?: string) => {
    setAdding(name)
    onAdding(name !== undefined)
    setNews('')
    onError()
    return ++choices.current
  }

  async function add(name: string) {
    const choice = start(name)
    try {
      const id = await addDepartmentForJob({ data: { name } })
      const added = { id, name, archived: false, system: false, inUse: 0 }
      const next = [
        ...(queryClient.getQueryData(departmentsQuery.queryKey) ?? []),
        added,
      ]
      queryClient.setQueryData(departmentsQuery.queryKey, next)
      if (choice !== choices.current) return
      start()
      choose(id, next)
      setNews(`${name} added.`)
      onChange()
    } catch (problem) {
      if (choice !== choices.current) return
      start()
      setNews(errorMessage(problem))
      onError(errorMessage(problem))
    } finally {
      // Also when the name is taken, so that it can be chosen. Only this list:
      // the job on the screen has unsaved changes.
      void queryClient.invalidateQueries(departmentsQuery)
    }
  }

  return (
    <>
      <FieldShell label="Department" name="departmentId" {...messages}>
        {(props) => (
          <SearchSelect
            {...props}
            ref={ref}
            items={items ?? []}
            noun="department"
            none="No department"
            chosen={chosen}
            onChoose={(id) => {
              start()
              choose(id)
              onChange()
            }}
            onAdd={items && add}
          />
        )}
      </FieldShell>
      <span role="status" className="sr-only">
        {news}
      </span>
    </>
  )
}
