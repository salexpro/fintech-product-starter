import { publicEnv } from './public-env'

export const siteConfig = {
  name: 'Fintech Product Starter',
  /** The release this code belongs to. A test keeps it equal to package.json. */
  version: '1.2.0',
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
    byline: 'a full-stack product engineer in Lisbon.',
    about: [
      '15 years of shipping products, lately in fintech: a stock trading platform and a stablecoin platform. I cover onboarding, payments, compliance and the tools staff use.',
      'This starter shows how I work. I can build your product on it, or put the same safeguards into one you already run.',
    ],
    helps: [
      'Launching an MVP you can keep building on',
      'Bringing a slow or fragile platform back under control',
      'Owning onboarding, payments and security, compliance checks included',
    ],
    stack:
      'Mostly TypeScript: Node.js, PostgreSQL and AWS, with Next.js, React, Vue and React Native.',
    callUrl: 'https://calendly.com/salexpro',
    email: 'dev@salex.pro',
    linkedinUrl: 'https://www.linkedin.com/in/salexpro/',
    url: 'https://salex.pro',
  },
  /** The published Storybook of the UI kit (packages/ui). */
  storybookUrl: 'https://ui.fintech-starter.salex.pro',
  url: publicEnv.NEXT_PUBLIC_SITE_URL,
} as const
