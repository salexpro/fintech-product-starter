/**
 * How the picked choice stands out of its track, in Tabs and in the
 * segmented control. In the dark theme it is lighter than the track. A
 * shadow there would only darken the gap under it, which then looks
 * thinner than the one above.
 *
 * Where the system sets the colours, both of these are gone. The outline,
 * which nobody sees otherwise, is drawn there.
 */
export const raised =
  'bg-surface shadow-card outline-2 -outline-offset-2 outline-transparent dark:bg-surface-hover dark:shadow-none'
