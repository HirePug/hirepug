import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { UseQueryOptions } from '@tanstack/react-query'
import { useId, useRef, useState } from 'react'
import type { ReactNode, Ref } from 'react'
import {
  FieldShell,
  errorMessage,
  useManagedChoice,
} from '#/components/form.tsx'
import type { ManagedItem } from '#/components/managed-list.tsx'
import { SearchSelect } from '#/components/search-select.tsx'
import { whyNotLoaded } from '#/lib/page-organization.ts'

export type ManagedListQuery = Pick<
  UseQueryOptions<ManagedItem[], Error, ManagedItem[], string[]>,
  'queryKey' | 'queryFn' | 'retry'
>

/**
 * What a job has from a managed list, such as its department. One that is not
 * in the list yet can be added.
 */
export function ManagedChoiceField({
  ref,
  label,
  name: fieldName,
  noun,
  query,
  addItem,
  saved,
  error,
  note,
  onError,
  onChange,
  onAdding,
}: {
  ref: Ref<HTMLInputElement>
  label: string
  name: string
  /** What one of them is called, such as "department". */
  noun: string
  /** The list. */
  query: ManagedListQuery
  /** Adds to the end of the list. Returns the id. */
  addItem: (item: { data: { name: string } }) => Promise<string>
  /** The one the job has, which can be archived. */
  saved?: { id: string; name: string }
  error?: string
  /** Advice about the choice, under the field. Gets undefined for none, and is
   * not asked about one that the list does not have, or not yet. */
  note?: (item?: ManagedItem) => ReactNode
  /** Gets why a name was refused, or nothing once that no longer matters. */
  onError: (message?: string) => void
  /** After another choice. */
  onChange: () => void
  onAdding: (adding: boolean) => void
}) {
  const queryClient = useQueryClient()
  const { data, error: loadError } = useQuery(query)
  const items = data?.filter((item) => !item.archived)
  const [adding, setAdding] = useState<string>()
  // What screen readers hear about adding.
  const [news, setNews] = useState('')
  // Counts the choices: one made while another is added wins.
  const choices = useRef(0)
  const { chosen, gone, missing, choose, ...messages } = useManagedChoice({
    items,
    saved,
    noun,
    failed: whyNotLoaded(
      loadError,
      `The ${noun}s could not be loaded. You can still save the job.`,
    ),
    error,
    hint: adding && `Adding "${adding}"…`,
  })
  const noteId = useId()
  const item = data?.find(({ id }) => id === chosen?.id)
  const advice =
    adding === undefined && !gone && (!chosen || item) && note?.(item)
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
      const id = await addItem({ data: { name } })
      const added = { id, name, archived: false, system: false, inUse: 0 }
      const next = [
        ...(queryClient.getQueryData<ManagedItem[]>(query.queryKey) ?? []),
        added,
      ]
      queryClient.setQueryData(query.queryKey, next)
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
      void queryClient.invalidateQueries({ queryKey: query.queryKey })
    }
  }

  return (
    <>
      <FieldShell label={label} name={fieldName} {...messages}>
        {(props) => (
          <SearchSelect
            {...props}
            aria-describedby={
              [props['aria-describedby'], advice && noteId]
                .filter(Boolean)
                .join(' ') || undefined
            }
            ref={ref}
            items={items}
            missing={missing}
            noun={noun}
            none={`No ${noun}`}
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
      {advice && (
        <p
          id={noteId}
          className="mt-1.5 text-[15px] leading-[1.45] text-muted-foreground"
        >
          {advice}
        </p>
      )}
      <span role="status" className="sr-only">
        {news}
      </span>
    </>
  )
}
