import { ImageResponse } from 'next/og'

import { siteConfig } from '~lib/site'

// The share image of the landing page. The build draws it once, and
// Next.js names it in the page's og:image and twitter:image tags. It
// takes no input, so nobody can make the site draw their text.
//
// It sits next to page.tsx on purpose. getMeta sets openGraph for every
// page, and a page that sets openGraph replaces the share image of the
// folders above it. So an image file only reaches the pages in its own
// folder, and a marketing page in a new folder needs one of its own.

export const alt = siteConfig.name
export const size = { width: 1200, height: 630 }
export const contentType = 'image/png'

// The share image cannot read CSS variables, so it repeats a few token
// values from @acme/design-tokens (neutral-100, neutral-10, neutral-40 and
// primary-60).
const colors = {
  canvas: '#080b12',
  fg: '#f9fafc',
  muted: '#b8bec8',
  brand: '#00764b',
}

type FontWeight = 400 | 600

/** Fetches a Google font, subset to the text it has to draw. */
async function loadGoogleFont(
  family: string,
  weight: FontWeight,
  text: string
) {
  const url = `https://fonts.googleapis.com/css2?family=${family}:wght@${weight}&text=${encodeURIComponent(text)}`
  const css = await (await fetch(url)).text()
  const source = css.match(/src: url\((.+?)\) format\('(opentype|truetype)'\)/)
  if (!source) throw new Error(`No font file in the CSS for ${family}`)
  const response = await fetch(source[1])
  if (!response.ok) throw new Error(`Font download failed: ${response.status}`)
  return response.arrayBuffer()
}

/**
 * Geist for the text on the image. A production build fails when the
 * fonts cannot be fetched, as next/font in the root layout already does.
 * The image is drawn once per deployment, so a fallback would ship the
 * wrong font until the next one. In development and tests the image
 * falls back to the built-in font instead.
 */
async function loadFonts(text: string) {
  try {
    const [regular, semibold] = await Promise.all([
      loadGoogleFont('Geist', 400, text),
      loadGoogleFont('Geist', 600, text),
    ])
    return [
      {
        name: 'Geist',
        data: regular,
        weight: 400 as const,
        style: 'normal' as const,
      },
      {
        name: 'Geist',
        data: semibold,
        weight: 600 as const,
        style: 'normal' as const,
      },
    ]
  } catch (error) {
    if (process.env.NODE_ENV === 'production') throw error
    return undefined
  }
}

export default async function Image() {
  const title = siteConfig.name
  const subtitle = siteConfig.description
  const fonts = await loadFonts(`${siteConfig.name}${title}${subtitle}`)

  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: 80,
        background: colors.canvas,
        color: colors.fg,
        fontFamily: 'Geist',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
        <svg width="56" height="56" viewBox="0 0 32 32">
          <path
            fill={colors.brand}
            fillRule="evenodd"
            d="M8 0h16a8 8 0 0 1 8 8v16a8 8 0 0 1-8 8H8a8 8 0 0 1-8-8V8a8 8 0 0 1 8-8Zm8 7L7 25h4.6l1.5-3.2h5.8l1.5 3.2H25L16 7Zm0 7.4 1.9 4.1h-3.8L16 14.4Z"
          />
        </svg>
        <div style={{ fontSize: 30, fontWeight: 600, color: colors.muted }}>
          {siteConfig.name}
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
        <div
          style={{
            fontSize: title.length > 40 ? 64 : 80,
            fontWeight: 600,
            lineHeight: 1.1,
            letterSpacing: '-0.02em',
          }}
        >
          {title}
        </div>
        <div style={{ fontSize: 32, lineHeight: 1.35, color: colors.muted }}>
          {subtitle}
        </div>
      </div>
    </div>,
    { ...size, fonts }
  )
}
