/**
 * The pictures of the product on the landing page. `pnpm demo:screens` takes
 * them and Screens.tsx shows them, so both read their sizes and names here.
 */
export type SideName = 'customer' | 'staff'

/** In pixels of the file: about twice what the page shows. */
export const SCREEN_SIZES = {
  wide: { width: 1440, height: 960 },
  narrow: { width: 780, height: 1040 },
} as const

export type ScreenSize = keyof typeof SCREEN_SIZES
export type ScreenTheme = 'light' | 'dark'

/** The path of a picture on the site. The file is under `public`. */
export const screenPath = (
  side: SideName,
  size: ScreenSize,
  theme: ScreenTheme
) => `/screens/${side}-${size}-${theme}.webp`
