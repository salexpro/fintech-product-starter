import { Card, Typography } from '@acme/ui'
import { GET as readKeys } from '~app/api/ops/v1/api-keys/route'
import { GET as readEndpoints } from '~app/api/ops/v1/webhooks/route'
import { OpsData } from '~components/ops/OpsData'
import { DEMO_API_KEY_NAMES, DEMO_WEBHOOK_URL } from '~domain/demo/limits'
import { AreaNotice } from '~components/app/AreaNotice'
import {
  ApiKeysList,
  WebhookEndpointsList,
} from '~components/ops/integrations/IntegrationLists'
import { NewApiKeyForm } from '~components/ops/integrations/NewApiKeyForm'
import { NewWebhookEndpointForm } from '~components/ops/integrations/NewWebhookEndpointForm'
import { PageHeader } from '~components/ops/PageHeader'
import { getMeta } from '~lib/metadata'
import { demoMode } from '~server/demo/mode'
import { getPageAccess } from '~server/pages/access'
import { asks } from '~server/pages/ask'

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
      <PageHeader title="Integrations">
        {canManage
          ? 'Other systems of the business: the keys they read the partner API with, and the endpoints told when a transfer settles, fails or is returned. A secret is shown once.'
          : 'Other systems of the business: the keys they read the partner API with, and the endpoints told when a transfer ends. Your role can read this and cannot change it.'}
      </PageHeader>

      <OpsData
        seeds={[
          asks(readKeys, '/api/ops/v1/api-keys', { params: { query: {} } }),
          asks(readEndpoints, '/api/ops/v1/webhooks', {
            params: { query: {} },
          }),
        ]}
      >
        <div className="flex flex-col gap-8">
          <section aria-labelledby="api-keys" className="flex flex-col gap-3">
            <Typography variant="h4" as="h2" id="api-keys">
              API keys
            </Typography>
            <Card padding="none" className="overflow-hidden">
              <ApiKeysList />
            </Card>
            {canManage && (
              <Card padding="none" className="gap-4 p-4">
                <Typography variant="label" as="h3">
                  New key
                </Typography>
                <NewApiKeyForm nameChoices={demo ? DEMO_API_KEY_NAMES : null} />
              </Card>
            )}
          </section>

          <section aria-labelledby="webhooks" className="flex flex-col gap-3">
            <Typography variant="h4" as="h2" id="webhooks">
              Webhook endpoints
            </Typography>
            <Card padding="none" className="overflow-hidden">
              <WebhookEndpointsList />
            </Card>
            {canManage && (
              <Card padding="none" className="gap-4 p-4">
                <Typography variant="label" as="h3">
                  New endpoint
                </Typography>
                <NewWebhookEndpointForm
                  fixedUrl={demo ? DEMO_WEBHOOK_URL : null}
                />
              </Card>
            )}
          </section>
        </div>
      </OpsData>
    </div>
  )
}
