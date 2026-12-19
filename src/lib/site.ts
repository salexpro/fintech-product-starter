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
   * Who built it. The landing page names them on the public demo only.
   * Yours when you clone.
   */
  author: {
    name: 'Alex',
    about:
      'A product engineer who takes fintech products from idea to production. Contacts and a link to book a call are on the site.',
    url: 'https://salex.pro',
  },
  /** The published Storybook of the UI kit (packages/ui). */
  storybookUrl: 'https://ui.fintech-starter.salex.pro',
  url: publicEnv.NEXT_PUBLIC_SITE_URL,
} as const
