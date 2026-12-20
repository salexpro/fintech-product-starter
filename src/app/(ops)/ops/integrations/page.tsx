import { Card, Typography } from '@acme/ui'
import { DEMO_API_KEY_NAMES, DEMO_WEBHOOK_URL } from '~domain/demo/limits'
import { AreaNotice } from '~components/app/AreaNotice'
import {
  ApiKeysList,
  WebhookEndpointsList,
} from '~components/ops/integrations/IntegrationLists'
import { NewApiKeyForm } from '~components/ops/integrations/NewApiKeyForm'
import { NewWebhookEndpointForm } from '~components/ops/integrations/NewWebhookEndpointForm'
import { getMeta } from '~lib/metadata'
import { demoMode } from '~server/demo/mode'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Integrations',
  path: '/ops/integrations',
  noIndex: true,
})

export default async function IntegrationsPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes('ops:integrations:read')) {
    return <AreaNotice kind="no_permission" />
  }
  const canManage = access.permissions.includes('ops:integrations:manage')
  const demo = demoMode()

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Integrations
        </Typography>
        <Typography tone="muted">
          {canManage
            ? 'Other systems of the business: the keys they read the partner API with, and the endpoints told when a transfer settles, fails or is returned. Making a key or an endpoint, and a new secret for either, asks for your authenticator code. A secret is shown once.'
            : 'Other systems of the business: the keys they read the partner API with, and the endpoints told when a transfer ends. Your role can read this and cannot change it.'}
        </Typography>
      </div>

      <section aria-labelledby="api-keys" className="flex flex-col gap-4">
        <Typography variant="h3" as="h2" id="api-keys">
          API keys
        </Typography>
        <Card padding="none" className="overflow-hidden">
          <ApiKeysList />
        </Card>
        {canManage && (
          <Card className="flex flex-col gap-4">
            <Typography variant="h4" as="h3">
              New key
            </Typography>
            <NewApiKeyForm nameChoices={demo ? DEMO_API_KEY_NAMES : null} />
          </Card>
        )}
      </section>

      <section aria-labelledby="webhooks" className="flex flex-col gap-4">
        <Typography variant="h3" as="h2" id="webhooks">
          Webhook endpoints
        </Typography>
        <Card padding="none" className="overflow-hidden">
          <WebhookEndpointsList />
        </Card>
        {canManage && (
          <Card className="flex flex-col gap-4">
            <Typography variant="h4" as="h3">
              New endpoint
            </Typography>
            <NewWebhookEndpointForm fixedUrl={demo ? DEMO_WEBHOOK_URL : null} />
          </Card>
        )}
      </section>
    </div>
  )
}
