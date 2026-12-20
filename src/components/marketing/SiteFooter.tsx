import { siteConfig } from '~lib/site'
import { demoMode } from '~server/demo/mode'

const link =
  'rounded-sm text-brand-fg underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring'

export function SiteFooter() {
  const { author } = siteConfig
  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-8 text-body-sm text-fg-muted sm:flex-row sm:justify-between sm:px-6">
        <p>
          {siteConfig.name}. MIT licensed.{' '}
          <a href={siteConfig.repoUrl} className={link}>
            Source on GitHub
          </a>
          .{/* On the public demo only, as the author's card on the page */}
          {demoMode() && (
            <>
              {' '}
              Built by{' '}
              <a href={author.url} className={link}>
                {author.name}
              </a>
              .
            </>
          )}
        </p>
        <p>
          {siteConfig.brand} is a placeholder brand. Rename it when you clone
          the starter.
        </p>
      </div>
    </footer>
  )
}
