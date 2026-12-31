import type { ReactNode } from 'react'

import { Fact, Facts, InWords, Section } from '~components/ops/record/parts'
import {
  providerMatchLabel,
  watchListLabel,
} from '~domain/compliance/hold-details'
import { houseRuleLabel } from '~domain/compliance/rules'

import { declaredWords } from './hold-words'
import type { Hold } from './holds-query'

/** The facts of a match, which need no "Provider" in front. */
const MATCH_LABELS: Record<string, string | undefined> = {
  matched: 'Matched',
  list: 'List',
  listedAs: 'On the list as',
}

/** A key of the details in words: `errorCode` as "error code". */
const words = (key: string) =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase()

const capitalised = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

type DetailRow = { label: string; text: string }

/** One value as text: null as None, a known rule or match in words. */
function textOf(key: string, value: unknown): string {
  if (value === null) return 'None'
  if (key === 'rule' && typeof value === 'string') {
    return houseRuleLabel(value) ?? value
  }
  if (key === 'matched' && typeof value === 'string') {
    return providerMatchLabel(value) ?? value
  }
  if (key === 'list') return watchListLabel(value) ?? String(value)
  return String(value)
}

/** The rows of one value, under the label given. */
function rowsOf(label: string, key: string, value: unknown): DetailRow[] {
  if (isRecord(value)) return detailRows(value, label)
  if (Array.isArray(value)) {
    // A list of plain values reads well on one row. A list that holds
    // objects or lists becomes a group of rows per item, numbered
    if (!value.some((item) => typeof item === 'object' && item !== null)) {
      return [
        { label, text: value.map((item) => textOf(key, item)).join(', ') },
      ]
    }
    return value.flatMap((item, index) =>
      rowsOf(`${label} ${index + 1}`, key, item)
    )
  }
  return [{ label, text: textOf(key, value) }]
}

/** The label of a value: its own name, after the name of what it is in. */
const labelOf = (key: string, prefix: string) =>
  (prefix === 'Provider' ? MATCH_LABELS[key] : undefined) ??
  (prefix ? `${prefix} ${words(key)}` : capitalised(words(key)))

/**
 * The details of a hold as labelled rows. A nested object becomes one
 * row per value, with its name in front of the label (`Provider error`).
 * A list of objects becomes a group of rows per item, numbered
 * (`Provider hits 1 list`). A house rule is named in words, and any
 * other value that is not text is written as it reads.
 */
export function detailRows(
  details: Record<string, unknown>,
  prefix = ''
): DetailRow[] {
  return Object.entries(details).flatMap(([key, value]) =>
    rowsOf(labelOf(key, prefix), key, value)
  )
}

/**
 * Why a payment was held, on the page of the hold and on the one of the
 * request for a second person. On a watch list hit, who is on the list stands
 * next to whose wallet it is, as the customer said: the two sides that whoever
 * decides has to compare.
 */
export function CheckFound({
  finding,
  customerName,
  children,
}: {
  finding: Pick<Hold, 'reason' | 'reasonLabel' | 'details' | 'declared'>
  customerName: string | null
  /** More facts, after the reason. */
  children?: ReactNode
}) {
  const { reason, reasonLabel, details, declared } = finding
  return (
    <Section title="What the check found">
      <Facts>
        <Fact label="Reason">
          <InWords words={reasonLabel} code={reason} />
        </Fact>
        {children}
        {detailRows(details).map(({ label, text }) => (
          <Fact key={label} label={label}>
            {text}
          </Fact>
        ))}
        {declared && reason === 'SCREENING_COUNTERPARTY_WATCHED' && (
          <Fact label="Declared as">
            {declaredWords(declared, customerName)}
          </Fact>
        )}
      </Facts>
    </Section>
  )
}
