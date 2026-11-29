import React from 'react'
import type { Metadata, Viewport } from 'next'
import { Analytics } from '@vercel/analytics/react'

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
  themeColor: 'black',
  initialScale: 1,
  maximumScale: 1,
}

const RootLayout = ({ children }: { children: React.ReactNode }) => {
  return (
    <html lang="en">
      <body>
        <main>{children}</main>
        <Analytics />
      </body>
    </html>
  )
}

export default RootLayout
