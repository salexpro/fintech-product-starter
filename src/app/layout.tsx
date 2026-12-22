import type { Metadata, Viewport } from 'next'
import { Geist, Geist_Mono } from 'next/font/google'
import type { ReactNode } from 'react'

import { SkipLink } from '~components/app/SkipLink'
import { DemoBanner } from '~components/demo/DemoBanner'
import { getMeta } from '~lib/metadata'
import { siteConfig } from '~lib/site'

import '~styles/globals.css'

const geistSans = Geist({
  subsets: ['latin'],
  variable: '--font-geist-sans',
})

const geistMono = Geist_Mono({
  subsets: ['latin'],
  variable: '--font-geist-mono',
})

export const metadata: Metadata = {
  ...getMeta(),
  metadataBase: new URL(siteConfig.url),
  title: {
    template: `%s | ${siteConfig.name}`,
    default: siteConfig.name,
  },
  applicationName: siteConfig.name,
}

export const viewport: Viewport = {
  // Matches the canvas token in each theme
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f9fafc' },
    { media: '(prefers-color-scheme: dark)', color: '#080b12' },
  ],
  initialScale: 1,
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable}`}
      // Links within a page glide (globals.css), and a new page still opens at its top at once
      data-scroll-behavior="smooth"
    >
      <body className="min-h-dvh">
        <SkipLink />
        <DemoBanner />
        {children}
      </body>
    </html>
  )
}
