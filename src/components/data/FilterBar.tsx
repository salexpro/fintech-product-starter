'use client'

import { Search, X } from 'lucide-react'
import { useId, useRef, useState, type FormEvent } from 'react'

import {
  Button,
  cn,
  Field,
  IconButton,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useFocusAfter,
} from '@acme/ui'
import type { UrlShape, UrlState, UrlValues } from '~lib/url-state'

/** The fields of a shape whose value is text. */
type TextKey<Shape extends UrlShape> = {
  [Key in keyof Shape]: UrlValues<Shape>[Key] extends string ? Key : never
}[keyof Shape] &
  string

/** A change of one field. Its value was checked by the field's schema. */
function changeOf<Shape extends UrlShape>(
  key: keyof Shape,
  value: unknown
): Partial<UrlValues<Shape>> {
  return { [key]: value } as Partial<UrlValues<Shape>>
}

export interface FilterOption<Value extends string = string> {
  value: Value
  label: string
}

/** A filter chosen from a fixed list, such as a state. */
export interface SelectFilter<Shape extends UrlShape> {
  key: TextKey<Shape>
  label: string
  /** Every value the field takes, its default among them. */
  options: readonly FilterOption[]
}

/** The one field for an exact id or reference. */
export interface TextFilter<Shape extends UrlShape> {
  key: TextKey<Shape>
  /** What it finds by. It stands in the field while nothing is typed. */
  label: string
  /** More of it, for a screen reader: "A transfer id, in full." */
  hint?: string
  /** What to say when the schema refuses what was typed. */
  invalidMessage?: string
}

export interface FilterBarProps<Shape extends UrlShape> {
  /** The screen's URL state, from useUrlState. */
  state: UrlState<Shape>
  /** What the bar filters, for screen readers: "Filter transfers". */
  label: string
  selects?: readonly SelectFilter<Shape>[]
  search?: TextFilter<Shape>
}

/** Whether a choice says by itself what it is about: "Any kind", "Anyone". */
const saysItself = (choice: string) => /^any/i.test(choice)

/**
 * The filters of a list on one line, kept in the URL through useUrlState.
 *
 * - What a filter is about stands inside it, before the choice, so no line
 *   of labels stands above the bar.
 * - A select changes the list at once.
 * - The text field is for an exact id or reference. It changes the list
 *   when it is sent, with Enter or the search button, not on every key,
 *   and the schema checks it first.
 * - Clear filters puts every filter back to its default, and focus
 *   on the first filter, since the button goes with them.
 *
 * Every change goes back to the first page. Back and Forward step
 * through the filters, and the field follows them.
 */
export function FilterBar<Shape extends UrlShape>({
  state,
  label,
  selects = [],
  search,
}: FilterBarProps<Shape>) {
  const form = useRef<HTMLFormElement>(null)
  const focusAfter = useFocusAfter()

  return (
    <form
      ref={form}
      role="search"
      aria-label={label}
      className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-start sm:gap-3"
      onSubmit={(event) => event.preventDefault()}
    >
      {selects.map((filter, index) => {
        const value = String(state.values[filter.key])
        const chosen = filter.options.find((option) => option.value === value)
        return (
          <Select
            key={filter.key}
            value={value}
            onValueChange={(next) =>
              state.set(changeOf<Shape>(filter.key, next))
            }
          >
            <SelectTrigger
              aria-label={filter.label}
              className={cn(
                'sm:w-auto sm:max-w-48 sm:min-w-32 sm:flex-1',
                // The last of an odd number has the line of a phone for itself
                index === selects.length - 1 && index % 2 === 0 && 'col-span-2'
              )}
            >
              <span className="flex min-w-0 items-baseline gap-1.5">
                {!saysItself(chosen?.label ?? '') && (
                  <span className="shrink-0 text-fg-subtle">
                    {filter.label}
                  </span>
                )}
                <span className="truncate">
                  <SelectValue />
                </span>
              </span>
            </SelectTrigger>
            {/* Its choices can be longer than what the line has room for */}
            <SelectContent className="w-auto min-w-(--radix-select-trigger-width)">
              {filter.options.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )
      })}
      {state.filtered && (
        <Button
          variant="ghost"
          className="col-span-2 justify-self-start px-3 text-fg-muted"
          onClick={() => {
            state.reset()
            // The button goes with the filters: focus goes to the first
            focusAfter(() =>
              form.current?.querySelector<HTMLElement>(
                '[role="combobox"], input'
              )
            )
          }}
        >
          <X aria-hidden />
          Clear filters
        </Button>
      )}
      {search && <SearchField state={state} filter={search} />}
    </form>
  )
}

/**
 * The text field. It keeps what is typed until it is sent, and takes
 * the URL's value again when the URL changes under it, after Back for
 * instance.
 */
function SearchField<Shape extends UrlShape>({
  state,
  filter,
}: {
  state: UrlState<Shape>
  filter: TextFilter<Shape>
}) {
  const shown = String(state.values[filter.key])
  const [text, setText] = useState(shown)
  const [lastShown, setLastShown] = useState(shown)
  const [error, setError] = useState<string | undefined>()
  const input = useRef<HTMLInputElement>(null)
  const hintId = useId()

  // The URL moved: show its value, not what was typed before
  if (shown !== lastShown) {
    setLastShown(shown)
    setText(shown)
    setError(undefined)
  }

  const send = (value: string) => {
    const parsed = state.definition.shape[filter.key].safeParse(value)
    if (!parsed.success) {
      setError(
        filter.invalidMessage ?? 'That does not look like an id or a reference.'
      )
      return
    }
    setError(undefined)
    state.set(changeOf<Shape>(filter.key, parsed.data))
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    send(text)
  }

  return (
    <Field
      error={error}
      className="col-span-2 sm:ml-auto sm:max-w-72 sm:min-w-52 sm:flex-1"
    >
      {filter.hint && (
        <span id={hintId} className="sr-only">
          {filter.hint}
        </span>
      )}
      <Input
        ref={input}
        aria-label={filter.label}
        aria-describedby={filter.hint ? hintId : undefined}
        // Text, not search: the browser's own clear button would be a
        // second one next to this field's
        type="text"
        inputMode="search"
        value={text}
        placeholder={filter.label}
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="search"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') onSubmit(event)
        }}
        trailing={
          <span className="-mr-2 flex items-center">
            {text !== '' && (
              <IconButton
                aria-label={`Clear ${filter.label.toLowerCase()}`}
                variant="ghost"
                size="sm"
                onClick={() => {
                  setText('')
                  if (shown !== '') send('')
                  // This button goes with the text: back to the field
                  input.current?.focus()
                }}
              >
                <X />
              </IconButton>
            )}
            <IconButton
              aria-label={`Find by ${filter.label.toLowerCase()}`}
              variant="ghost"
              size="sm"
              onClick={() => send(text)}
            >
              <Search />
            </IconButton>
          </span>
        }
      />
    </Field>
  )
}
