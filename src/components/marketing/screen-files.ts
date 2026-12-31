/**
 * The pictures of the product on the landing page. `pnpm demo:screens` takes
 * them and Screens.tsx shows them, so both read their sizes and names here.
 */
export type SideName = 'customer' | 'staff'

/**
 * In pixels of the file: enough for each to be sharp where it is shown, on a
 * computer with two pixels for one and on a phone with three.
 */
export const SCREEN_SIZES = {
  wide: { width: 2400, height: 1600 },
  narrow: { width: 1170, height: 1560 },
} as const

export type ScreenSize = keyof typeof SCREEN_SIZES
export type ScreenTheme = 'light' | 'dark'

/** The path of a picture on the site. The file is under `public`. */
export const screenPath = (
  side: SideName,
  size: ScreenSize,
  theme: ScreenTheme
) => `/screens/${side}-${size}-${theme}.webp`
