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
   * Who built it. The landing page and the demo page name them in demo
   * mode only. Change it to yourself when you clone, or a demo of yours
   * names the wrong person.
   */
  author: {
    name: 'Alex',
    /** Follows "Built by Alex," under the landing page's first buttons. */
    byline:
      'a product engineer in Lisbon. 15 years of taking products from idea to production, lately in fintech.',
    pitch: 'Want this built into your product?',
    about: [
      'I am a product engineer based in Lisbon, working with teams around the globe. For 15 years I have taken products from idea to production, lately in fintech: recent projects span traditional finance and digital assets, from stock trading to stablecoins.',
      'This starter is how I begin a fintech product. I can build yours on it, bring these patterns into a product you already run, lead a small team, or review your architecture and code.',
    ],
    helps: [
      'Launching an MVP that will not need a rewrite',
      'Bringing a slow or fragile platform back under control',
      'Owning onboarding, payments and security, with the compliance flows: identity checks, transaction screening and the Travel Rule',
    ],
    stack:
      'Mostly TypeScript: React, Vue and Nuxt, React Native, Node.js, PostgreSQL, AWS.',
    callUrl: 'https://calendly.com/salexpro',
    email: 'dev@salex.pro',
    linkedinUrl: 'https://www.linkedin.com/in/salexpro/',
    url: 'https://salex.pro',
  },
  /** The published Storybook of the UI kit (packages/ui). */
  storybookUrl: 'https://ui.fintech-starter.salex.pro',
  url: publicEnv.NEXT_PUBLIC_SITE_URL,
} as const
