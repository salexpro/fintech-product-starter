import React from 'react'
import type { Metadata, Viewport } from 'next'
import { Geist, Geist_Mono } from 'next/font/google'
import { Analytics } from '@vercel/analytics/react'

import '~styles/globals.css'

const geistSans = Geist({
  subsets: ['latin'],
  variable: '--font-geist-sans',
})

const geistMono = Geist_Mono({
  subsets: ['latin'],
  variable: '--font-geist-mono',
})

const title = 'Fintech Product Starter'

export const metadata: Metadata = {
  title: {
    template: `%s | ${title}`,
    default: title,
  },
  description:
    'A Next.js starter with TypeScript, linting and CI set up from the first commit',
  keywords: 'Next.js, React, TypeScript, starter',
  openGraph: {
    locale: 'en-US',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
  },
}

export const viewport: Viewport = {
  // Matches the canvas token in each theme
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f9fafc' },
    { media: '(prefers-color-scheme: dark)', color: '#080b12' },
  ],
  initialScale: 1,
}

const RootLayout = ({ children }: { children: React.ReactNode }) => {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable}`}>
      <body>
        <main>{children}</main>
        <Analytics />
      </body>
    </html>
  )
}

export default RootLayout
