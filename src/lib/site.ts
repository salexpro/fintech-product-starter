export const siteConfig = {
  name: 'Fintech Product Starter',
  /** The placeholder brand of the demo product. Rename it when you clone. */
  brand: 'Acme',
  description:
    'A Next.js starter for fintech products, with money movement, compliance and security worked out from the first commit.',
  repoUrl: 'https://github.com/salexpro/fintech-product-starter',
  url: process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000',
} as const
