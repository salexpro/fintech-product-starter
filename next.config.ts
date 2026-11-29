import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  // next dev would otherwise write an AGENTS.md into the repo
  agentRules: false,
  trailingSlash: false,
  // Workspace packages ship TypeScript source
  transpilePackages: ['@acme/ui'],
  images: {
    formats: ['image/avif', 'image/webp'],
  },
  turbopack: {
    rules: {
      // Import SVGs as React components. Imports ending in ?url skip this
      // rule and resolve to the static file like any other image.
      '*.svg': {
        condition: { not: { query: /\?url/ } },
        loaders: [
          {
            loader: '@svgr/webpack',
            options: {
              icon: true,
              svgProps: {
                fill: 'currentColor',
              },
            },
          },
        ],
        as: '*.js',
      },
    },
  },

  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          {
            key: 'Referrer-Policy',
            value: 'no-referrer-when-downgrade',
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          {
            key: 'X-XSS-Protection',
            value: '1; mode=block',
          },
        ],
      },
    ]
  },
}

export default nextConfig
