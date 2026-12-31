import { publicEnv } from './public-env'

export const siteConfig = {
  name: 'Fintech Product Starter',
  /** The release this code belongs to. A test keeps it equal to package.json. */
  version: '1.4.2',
  /** The placeholder brand of the demo product. Rename it when you clone. */
  brand: 'Acme',
  description:
    'An open source money app to build on: a ledger, bank payments, identity checks and a staff console. Vendors are simulated until you connect yours.',
  repoUrl: 'https://github.com/salexpro/fintech-product-starter',
  /**
   * Who built it. The landing page and the demo page name them in demo
   * mode only. Change it to yourself when you clone, or a demo of yours
   * names the wrong person.
   */
  author: {
    name: 'Alex',
    /** Follows "Built by Alex," under the landing page's first buttons. */
    byline: 'a full-stack product engineer in Lisbon who works on contract.',
    about: [
      '15 years of shipping products, lately in fintech: stock trading, stablecoins and tokenized assets. I cover onboarding, payments, compliance and the tools staff use.',
      'This starter shows how I work. I can build your product on it, or put the same safeguards into one you already run.',
    ],
    helps: [
      'Launching an MVP you can keep building on',
      'Bringing a slow or fragile platform back under control',
      'Owning onboarding, payments and security, including compliance checks',
    ],
    stack:
      'Mostly TypeScript: Node.js, PostgreSQL and AWS, with Next.js, React, Vue and React Native.',
    terms:
      'On contract, remotely, with hours that overlap Europe and the US East Coast.',
    callUrl: 'https://cal.com/salexpro',
    email: 'dev@salex.pro',
    linkedinUrl: 'https://www.linkedin.com/in/salexpro/',
    url: 'https://salex.pro',
  },
  /** The published Storybook of the UI kit (packages/ui). */
  storybookUrl: 'https://ui.fintech-starter.salex.pro',
  url: publicEnv.NEXT_PUBLIC_SITE_URL,
} as const
