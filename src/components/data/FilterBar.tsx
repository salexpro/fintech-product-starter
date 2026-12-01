'use client'

import { Search, X } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'

import {
  Button,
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
  label: string
  /** What can be typed, such as "A transfer id or a bank reference". */
  hint?: string
  placeholder?: string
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

/**
 * The filters of a list, kept in the URL through useUrlState.
 *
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
      className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end"
      onSubmit={(event) => event.preventDefault()}
    >
      {selects.map((filter) => (
        <Field key={filter.key} label={filter.label} className="sm:w-48">
          <Select
            value={String(state.values[filter.key])}
            onValueChange={(value) =>
              state.set(changeOf<Shape>(filter.key, value))
            }
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {filter.options.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      ))}
      {search && <SearchField state={state} filter={search} />}
      {state.filtered && (
        <Button
          variant="ghost"
          className="self-start sm:self-auto"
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
          Clear filters
        </Button>
      )}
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
      label={filter.label}
      hint={filter.hint}
      error={error}
      className="sm:w-80"
    >
      <Input
        ref={input}
        // Text, not search: the browser's own clear button would be a
        // second one next to this field's
        type="text"
        inputMode="search"
        value={text}
        placeholder={filter.placeholder}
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
