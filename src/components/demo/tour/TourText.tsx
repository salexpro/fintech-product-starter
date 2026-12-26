import { partsOf } from './words'

/** Words of the tour, with the names on the screen in bold. */
export function TourText({
  words,
  nameClass,
}: {
  words: string
  /** The look of a name, where bold alone is not enough. */
  nameClass?: string
}) {
  return partsOf(words).map((part, index) =>
    index % 2 === 1 ? (
      <strong key={index} className={`font-semibold ${nameClass ?? ''}`}>
        {part}
      </strong>
    ) : (
      part
    )
  )
}
