import { publicEnv } from './public-env'

export const siteConfig = {
  name: 'Fintech Product Starter',
  /** The release this code belongs to. A test keeps it equal to package.json. */
  version: '1.1.0',
  /** The placeholder brand of the demo product. Rename it when you clone. */
  brand: 'Acme',
  description:
    'A Next.js starter for fintech products, with money movement, compliance and security worked out from the first commit.',
  repoUrl: 'https://github.com/salexpro/fintech-product-starter',
  /**
   * Who built it. The landing page names them in demo mode only.
   * Change it to yourself when you clone, or a demo of yours names
   * the wrong person.
   */
  author: {
    name: 'Alex',
    pitch: 'Want this built into your product?',
    about:
      'I am a product engineer, and this starter is how I begin a fintech product. I can build yours on it, lead a small team, or review your architecture and code.',
    helps: [
      'Launching an MVP that will not need a rewrite',
      'Bringing a slow or fragile platform back under control',
      'Owning onboarding, payments and security, compliance included',
    ],
    callUrl: 'https://calendly.com/salexpro',
    url: 'https://salex.pro',
  },
  /** The published Storybook of the UI kit (packages/ui). */
  storybookUrl: 'https://ui.fintech-starter.salex.pro',
  url: publicEnv.NEXT_PUBLIC_SITE_URL,
} as const
