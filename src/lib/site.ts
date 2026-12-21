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
    byline:
      'a product engineer in Lisbon. 15 years of taking products from idea to production, lately in fintech.',
    about: [
      'I am a product engineer in Lisbon with 15 years of taking products from idea to production, lately in fintech.',
      'This starter is how I begin a fintech product. I can build yours on it, bring these patterns into a product you already run, lead a small team, or review your architecture and code.',
    ],
    /** Work of theirs that anyone can look up, with the page that shows it. */
    proof: {
      text: "In 2022 I built the front end of Ukraine's official crypto donation site in six days. The fund behind it has spent $64M on aid.",
      link: 'See the site',
      url: 'https://aid-for-ukraine.io',
    },
    helps: [
      'Launching an MVP you can keep building on',
      'Bringing a slow or fragile platform back under control',
      'Owning onboarding, payments and security, with the compliance flows: identity checks and transaction screening',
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
