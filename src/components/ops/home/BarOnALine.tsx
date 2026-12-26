import { cn, Skeleton } from '@acme/ui'

/**
 * A bar where a line of text will be, as high as that line at any width: it
 * has the text's own classes. So nothing moves when the text comes.
 */
export function BarOnALine({
  line,
  className,
}: {
  /** The classes that size the text. */
  line: string
  /** The size of the bar. */
  className: string
}) {
  return (
    <span className={cn('flex h-[1lh] items-center', line)}>
      <Skeleton shape="text" className={className} />
    </span>
  )
}
