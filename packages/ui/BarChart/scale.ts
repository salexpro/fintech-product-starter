/**
 * Where things stand in a bar chart. Numbers for pixels and for the marks
 * of the axis, and for nothing a person reads as an amount.
 */

export interface BarScale {
  /** The marks of the axis, the highest first. Zero is one of them. */
  ticks: number[]
  /** How far down a value stands, as a part of the height: 0 is the top. */
  at: (value: number) => number
}

/** The next of 1, 2, 2.5 and 5 times a power of ten: easy to read off. */
function roundStep(atLeast: number): number {
  const power = 10 ** Math.floor(Math.log10(atLeast))
  const step = [1, 2, 2.5, 5].find((one) => one * power >= atLeast) ?? 10
  return step * power
}

/** About this many steps between the ends of the axis. */
const STEPS = 3

/**
 * One scale for both sides of the line, so a bar up and a bar down of one
 * height are the same amount. It ends at the first mark past the highest
 * bar on each side, and has no room for a side without bars.
 */
export function barScale(
  bars: readonly { up: number; down: number }[]
): BarScale {
  const highest = Math.max(0, ...bars.map((bar) => bar.up))
  const lowest = Math.max(0, ...bars.map((bar) => bar.down))
  // Nothing moved: only the line, in the middle
  if (highest + lowest === 0) return { ticks: [0], at: () => 0.5 }

  const step = roundStep((highest + lowest) / STEPS)
  const above = Math.ceil(highest / step)
  const below = Math.ceil(lowest / step)
  return {
    ticks: Array.from(
      { length: above + below + 1 },
      (_, index) => (above - index) * step
    ),
    at: (value) => (above - value / step) / (above + below),
  }
}
