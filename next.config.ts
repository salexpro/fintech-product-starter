import type { NextConfig } from 'next'

const isDev = process.env.NODE_ENV !== 'production'

const securityHeaders = [
  // HTTPS only for two years, subdomains included. Add preload once the
  // domain is ready for the browser preload lists.
  {
    key: 'Strict-Transport-Security',
    value: 'max-age=63072000; includeSubDomains',
  },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
]

// Report-only for now: violations are logged by /api/csp-report and
// nothing is blocked. Marketing pages are static, so they cannot carry a
// per-request nonce, and inline scripts are allowed.
// TODO: /app and /ops get an enforced, nonce-based policy from
// src/proxy.ts. They exist now and load no third-party scripts, and the
// policy is the next step.
const marketingCsp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''} https://va.vercel-scripts.com`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  'report-uri /api/csp-report',
  'report-to csp',
].join('; ')

// A file that ends in .demo.tsx is in the demo's build alone. A page is a
// route there and nowhere else, and a module takes the place of the one
// without the ending. So a product built from this starter carries nothing
// of the demo's tour, which scripts/check-build.mjs holds it to.
const demoEnding = process.env.DEMO_MODE === 'on' ? ['demo.tsx'] : []

const nextConfig: NextConfig = {
  // next dev would otherwise write an AGENTS.md into the repo
  agentRules: false,
  pageExtensions: [...demoEnding, 'tsx', 'ts'],
  trailingSlash: false,
  poweredByHeader: false,
  // Workspace packages ship TypeScript source
  transpilePackages: ['@acme/ui'],
  // It finds its native file by a path next to its own code, which a
  // bundle would break. Loaded only when the ledger is in TigerBeetle
  // (src/server/ledger/tigerbeetle/client.ts).
  serverExternalPackages: ['tigerbeetle-node'],
  experimental: {
    // A page of the app that was read ahead, or seen a moment ago, opens at
    // once for this many seconds. Its queries go on asking by themselves, and
    // a link opens none from before a write of the tab (src/lib/after-write.ts).
    staleTimes: { dynamic: 30, static: 30 },
  },
  images: {
    formats: ['image/avif', 'image/webp'],
  },
  turbopack: {
    // Next.js's own list, with the demo's ending ahead of it
    resolveExtensions: [
      ...demoEnding.map((ending) => `.${ending}`),
      '.tsx',
      '.ts',
      '.jsx',
      '.js',
      '.mjs',
      '.json',
      '.node',
    ],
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
      { source: '/:path*', headers: securityHeaders },
      // The product, the ops console, the demo picker, the API and
      // sign-in stay out of search results. robots.txt asks crawlers
      // not to fetch them (src/app/robots.ts), and this covers the ones
      // that find a link anyway.
      {
        source: '/:area(app|ops|demo|api|sign-in)/:path*',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }],
      },
      // Marketing pages: everything except the product, the ops console,
      // the API and build assets.
      {
        source: '/((?!app(?:/|$)|ops(?:/|$)|api/|_next/).*)',
        headers: [
          { key: 'Content-Security-Policy-Report-Only', value: marketingCsp },
          { key: 'Reporting-Endpoints', value: 'csp="/api/csp-report"' },
        ],
      },
    ]
  },
}

export default nextConfig
